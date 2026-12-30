import uuid
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth.models import User
from django.utils import timezone

from .consumers import VIEWING, ChatConsumer
from .models import EmailOTP
from .views import send_otp
from asgiref.sync import async_to_sync
from channels.testing import WebsocketCommunicator
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.authtoken.models import Token
from rest_framework.test import APIClient

from .models import PushSubscription

SUB = {"endpoint": "https://push.example.com/sub/abc",
       "keys": {"p256dh": "k1", "auth": "k2"}}


class PushApiTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("cust", password="pw")
        self.client = APIClient()
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Token {Token.objects.create(user=self.user).key}")

    def test_endpoints_require_auth(self):
        self.client.credentials()
        self.assertIn(self.client.get("/api/push/").status_code, (401, 403))
        self.assertIn(self.client.post("/api/push/subscribe/", SUB, format="json").status_code, (401, 403))

    def test_subscribe_upserts_and_unsubscribe_deletes(self):
        self.assertEqual(self.client.post("/api/push/subscribe/", SUB, format="json").status_code, 201)
        self.assertEqual(PushSubscription.objects.get().user, self.user)
        # same endpoint again → update, not duplicate
        self.client.post("/api/push/subscribe/", SUB, format="json")
        self.assertEqual(PushSubscription.objects.count(), 1)
        self.assertEqual(self.client.post("/api/push/unsubscribe/",
                                          {"endpoint": SUB["endpoint"]}, format="json").status_code, 204)
        self.assertEqual(PushSubscription.objects.count(), 0)

    def test_invalid_subscription_rejected(self):
        bad = {"endpoint": "http://insecure.example.com/sub",
               "keys": {"p256dh": "x", "auth": "y"}}
        self.assertEqual(self.client.post("/api/push/subscribe/", bad, format="json").status_code, 400)
        self.assertEqual(PushSubscription.objects.count(), 0)

    def test_cannot_delete_other_users_subscription(self):
        other = User.objects.create_user("other", password="pw")
        PushSubscription.objects.create(user=other, endpoint=SUB["endpoint"], p256dh="k1", auth="k2")
        self.client.post("/api/push/unsubscribe/", {"endpoint": SUB["endpoint"]}, format="json")
        self.assertEqual(PushSubscription.objects.count(), 1)


class VerificationTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("customer", email="customer@example.com",
                                             password="test-password", is_active=False)
        self.client = APIClient()
        self.body = {"username": "customer", "password": "test-password"}

    @patch("chat.views.send_mail")
    def test_email_template_and_sender(self, send_mail):
        send_otp(self.user)
        args, kwargs = send_mail.call_args
        self.assertTrue(args[2].startswith("Alphabet-777 <"))
        self.assertIn("10 minutes", args[1])
        self.assertIn("1 minute", args[1])
        self.assertIn("Verify your email", kwargs["html_message"])
        self.assertEqual(EmailOTP.objects.get(user=self.user).attempts, 0)

    @patch("chat.views.send_mail")
    def test_resend_requires_one_minute(self, send_mail):
        send_otp(self.user)
        response = self.client.post("/api/resend-verification/", self.body, format="json")
        self.assertEqual(response.status_code, 429)
        self.assertGreater(response.data["retry_after"], 0)
        self.assertEqual(send_mail.call_count, 1)
        EmailOTP.objects.filter(user=self.user).update(created=timezone.now() - timedelta(seconds=61))
        response = self.client.post("/api/resend-verification/", self.body, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(send_mail.call_count, 2)

    @patch("chat.views.send_mail")
    def test_code_expires_after_ten_minutes(self, send_mail):
        send_otp(self.user)
        EmailOTP.objects.filter(user=self.user).update(created=timezone.now() - timedelta(minutes=11))
        response = self.client.post("/api/verify/", {"username": "customer", "code": "123456"}, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertTrue(response.data["expired"])


class MessageApiTests(TestCase):
    def setUp(self):
        self.customer = User.objects.create_user("customer", password="pw")
        self.client = APIClient()
        self.client.force_authenticate(self.customer)

    @patch("chat.views.broadcast", side_effect=RuntimeError("Redis unavailable"))
    def test_message_still_saves_when_broadcast_unavailable(self, broadcast):
        from .models import Conversation, Message
        chat = Conversation.objects.create(customer=self.customer)
        response = self.client.post(f"/api/conversations/{chat.pk}/messages/", {"text": "hello"}, format="json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(Message.objects.get().text, "hello")
        broadcast.assert_called_once()

    @patch("chat.views.broadcast", side_effect=RuntimeError("Redis unavailable"))
    def test_edit_and_close_survive_unavailable_broadcast(self, broadcast):
        from .models import Conversation, Message
        chat = Conversation.objects.create(customer=self.customer)
        message = Message.objects.create(conversation=chat, sender=self.customer, text="old")
        self.client.force_authenticate(User.objects.create_user("staff", password="pw", is_staff=True))
        self.assertEqual(self.client.patch(f"/api/messages/{message.pk}/", {"text": "new"}, format="json").status_code, 200)
        self.assertEqual(self.client.patch(f"/api/conversations/{chat.pk}/", {"is_open": False}, format="json").status_code, 200)

    def test_only_superuser_can_delete_message(self):
        from .models import Conversation, Message
        chat = Conversation.objects.create(customer=self.customer)
        message = Message.objects.create(conversation=chat, sender=self.customer, text="remove me")
        root = User.objects.create_superuser("root", password="pw", email="root@example.com")

        self.assertEqual(self.client.delete(f"/api/messages/{message.pk}/").status_code, 403)
        self.client.force_authenticate(root)
        self.assertEqual(self.client.delete(f"/api/messages/{message.pk}/").status_code, 204)
        self.assertFalse(Message.objects.filter(pk=message.pk).exists())

    def test_staff_delete_hides_message_for_them_only(self):
        from .models import Conversation, Message
        chat = Conversation.objects.create(customer=self.customer)
        message = Message.objects.create(conversation=chat, sender=self.customer, text="hide me")
        staff = User.objects.create_user("staff", password="pw", is_staff=True)
        other_staff = User.objects.create_user("staff2", password="pw", is_staff=True)

        self.client.force_authenticate(staff)
        self.assertEqual(self.client.delete(f"/api/messages/{message.pk}/").status_code, 204)
        self.assertTrue(Message.objects.filter(pk=message.pk).exists())

        response = self.client.get(f"/api/conversations/{chat.pk}/messages/")
        self.assertNotIn("hide me", response.content.decode())

        self.client.force_authenticate(other_staff)
        response = self.client.get(f"/api/conversations/{chat.pk}/messages/")
        self.assertIn("hide me", response.content.decode())

        self.client.force_authenticate(self.customer)
        response = self.client.get(f"/api/conversations/{chat.pk}/messages/")
        self.assertIn("hide me", response.content.decode())

    def test_login_marks_superuser(self):
        root = User.objects.create_superuser("root", password="pw", email="root@example.com")
        response = APIClient().post("/api/login/", {"username": "root", "password": "pw"}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.data["is_superuser"])



class FavoritePrivacyTests(TestCase):
    def setUp(self):
        self.customer = User.objects.create_user("customer", email="customer@example.com")
        self.staff = User.objects.create_user("staff", email="private@example.com", is_staff=True)
        self.other = User.objects.create_user("other", email="other-private@example.com", is_staff=True)
        self.root = User.objects.create_superuser("root", email="root@example.com", password="test")
        self.client = APIClient()
        self.url = f"/api/users/{self.customer.pk}/favorite/"

    def test_requires_staff(self):
        for user in (None, self.customer):
            self.client.force_authenticate(user=user)
            self.assertIn(self.client.get("/api/favorites/").status_code, (401, 403))
            self.assertIn(self.client.put(self.url).status_code, (401, 403))
            self.assertIn(self.client.delete(self.url).status_code, (401, 403))

    def test_shared_idempotent_favorites(self):
        from .models import FavoriteCustomer
        self.client.force_authenticate(user=self.staff)
        with patch("chat.views.get_channel_layer") as layer, self.captureOnCommitCallbacks(execute=True):
            from unittest.mock import AsyncMock
            layer.return_value.group_send = AsyncMock()
            self.assertEqual(self.client.put(self.url).status_code, 200)
        self.assertEqual(layer.return_value.group_send.call_args.args[0], "admins")
        self.client.put(self.url)
        self.assertEqual(FavoriteCustomer.objects.count(), 1)
        self.client.force_authenticate(user=self.other)
        self.assertEqual(self.client.get("/api/favorites/").data, [self.customer.pk])
        self.client.delete(self.url)
        self.client.delete(self.url)
        self.assertEqual(FavoriteCustomer.objects.count(), 0)
        self.client.put(self.url)
        self.customer.delete()
        self.assertEqual(FavoriteCustomer.objects.count(), 0)

    def test_staff_cannot_be_favorited(self):
        self.client.force_authenticate(user=self.staff)
        self.assertEqual(self.client.put(f"/api/users/{self.other.pk}/favorite/").status_code, 404)

    def test_staff_email_not_in_directory(self):
        self.client.force_authenticate(user=self.staff)
        response = self.client.get("/api/users/")
        self.assertNotIn(self.other.email, response.content.decode())
        self.assertNotIn(self.root.email, response.content.decode())
        self.assertIn(self.customer.email, response.content.decode())

    def test_admin_privacy_even_with_model_permissions(self):
        from django.contrib.auth.models import Permission
        self.staff.user_permissions.add(*Permission.objects.filter(content_type__app_label="auth", content_type__model="user"))
        self.client.force_login(self.staff)
        self.assertEqual(self.client.get("/admin/auth/user/").status_code, 403)
        self.assertEqual(self.client.get(f"/admin/auth/user/{self.other.pk}/change/").status_code, 403)
        self.assertEqual(self.client.get("/admin/auth/user/add/").status_code, 403)
        self.client.force_login(self.root)
        response = self.client.get("/admin/auth/user/")
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, self.other.email)


class ChatSpeedTests(TestCase):
    """Query counts must not grow with data; retries and paging must be exact."""

    def setUp(self):
        from .models import Conversation, Message
        # Background jobs run on other threads, outside the test transaction.
        patcher = patch("chat.views.run_in_background")
        self.background = patcher.start()
        self.addCleanup(patcher.stop)
        self.staff = User.objects.create_user("staff", password="pw", is_staff=True)
        self.chats = []
        for i in range(5):
            customer = User.objects.create_user(f"cust{i}", password="pw")
            chat = Conversation.objects.create(customer=customer)
            Message.objects.bulk_create([
                Message(conversation=chat, sender=self.staff if n % 2 else customer, text=f"m{n}")
                for n in range(30)])
            self.chats.append(chat)
        self.chat = self.chats[0]
        self.url = f"/api/conversations/{self.chat.pk}/messages/"
        self.client = APIClient()
        self.client.force_authenticate(self.staff)

    def test_conversation_list_is_one_query(self):
        with self.assertNumQueries(1):
            data = self.client.get("/api/conversations/").data
        self.assertEqual(len(data), 5)
        self.assertEqual(data[0]["last"], "m29")
        self.assertTrue(data[0]["last_from_admin"])
        self.assertIsNotNone(data[0]["last_id"])

    def test_opening_a_chat_is_two_queries(self):
        with self.assertNumQueries(2):
            data = self.client.get(self.url).data
        self.assertEqual([m["text"] for m in data], [f"m{n}" for n in range(30)])

    def test_sending_is_a_few_queries(self):
        with self.assertNumQueries(6): # chat, retry check, savepoint, insert, update, release
            self.client.post(self.url, {"text": "hi", "client_id": str(uuid.uuid4())}, format="json")

    def test_paging_walks_back_in_order(self):
        newest = self.client.get(self.url + "?limit=20").data
        older = self.client.get(self.url + f"?limit=20&before={newest[0]['id']}").data
        self.assertEqual([m["text"] for m in older + newest], [f"m{n}" for n in range(30)])
        self.assertEqual(self.client.get(self.url + "?limit=x").status_code, 400)

    def test_paging_respects_hidden_and_ownership(self):
        hidden = self.chat.messages.last()
        hidden.hidden_for.add(self.staff)
        page = self.client.get(self.url + "?limit=5").data
        self.assertEqual([m["text"] for m in page], ["m24", "m25", "m26", "m27", "m28"])
        self.client.force_authenticate(self.chats[1].customer)
        self.assertEqual(self.client.get(self.url + "?limit=5").status_code, 404)

    @patch("chat.views.broadcast")
    def test_retry_creates_and_broadcasts_once(self, broadcast):
        body = {"text": "once", "client_id": str(uuid.uuid4())}
        first = self.client.post(self.url, body, format="json")
        again = self.client.post(self.url, body, format="json")
        self.assertEqual((first.status_code, again.status_code), (201, 200))
        self.assertEqual(first.data, again.data)
        self.assertEqual(first.data["client_id"], body["client_id"])
        self.assertEqual(self.chat.messages.filter(text="once").count(), 1)
        broadcast.assert_called_once()

    @patch("chat.views.broadcast")
    def test_simultaneous_duplicate_returns_the_winner(self, broadcast):
        from . import views
        body = {"text": "race", "client_id": str(uuid.uuid4())}
        self.client.post(self.url, body, format="json")
        real, calls = views.already_sent, []

        def misses_first(*args):
            calls.append(args)
            return None if len(calls) == 1 else real(*args)
        with patch("chat.views.already_sent", side_effect=misses_first):
            response = self.client.post(self.url, body, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.chat.messages.filter(text="race").count(), 1)
        broadcast.assert_called_once()

    def test_client_id_is_validated_and_scoped(self):
        self.assertEqual(self.client.post(self.url, {"text": "x", "client_id": "nope"}, format="json").status_code, 400)
        body = {"text": "x", "client_id": str(uuid.uuid4())}
        self.client.post(self.url, body, format="json")
        other = f"/api/conversations/{self.chats[1].pk}/messages/"
        self.assertEqual(self.client.post(other, body, format="json").status_code, 409)
        # another user may use the same id
        self.client.force_authenticate(self.chat.customer)
        self.assertEqual(self.client.post(self.url, body, format="json").status_code, 201)

    def test_cleanup_is_scheduled_once_a_day(self):
        from django.core.cache import cache
        from .views import cleanup_old_messages
        cache.clear()
        self.client.get("/api/conversations/")
        self.client.get("/api/conversations/")
        self.background.assert_called_once_with(cleanup_old_messages)


@override_settings(CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}})
class SocketTests(TransactionTestCase):
    def test_bad_token_is_rejected(self):
        async def run():
            ws = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
            await ws.connect()
            await ws.send_json_to({"token": "wrong"})
            return await ws.receive_output()
        self.assertEqual(async_to_sync(run)()["code"], 4001)

    def test_ping_answers_without_touching_viewing(self):
        user = User.objects.create_user("c", password="pw")
        token = Token.objects.create(user=user).key

        async def run():
            ws = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
            await ws.connect()
            await ws.send_json_to({"token": token})
            self.assertTrue((await ws.receive_json_from())["ready"])
            await ws.send_json_to({"viewing": 7})
            await ws.send_json_to({"ping": 1})
            self.assertEqual(await ws.receive_json_from(), {"pong": 1})
            self.assertEqual(VIEWING.get(user.pk), 7)
            await ws.disconnect()
        async_to_sync(run)()
