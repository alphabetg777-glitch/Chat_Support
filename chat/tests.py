import io
import os
import tempfile
import time
import uuid
import zipfile
from datetime import timedelta
from unittest.mock import AsyncMock, patch

from django.conf import settings
from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import transaction
from django.utils import timezone
from PIL import Image

from .auth import MAX_LOGIN_FAILURES, start_session
from .consumers import VIEWING, ChatConsumer
from .models import Call, CallSettings, Conversation, EmailOTP
from .views import send_otp
from asgiref.sync import async_to_sync, sync_to_async
from channels.layers import get_channel_layer
from channels.testing import WebsocketCommunicator
from django.test import Client, TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from .models import PushSubscription

SUB = {"endpoint": "https://fcm.googleapis.com/fcm/send/abc",
       "keys": {"p256dh": "k1", "auth": "k2"}}


class PushApiTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user("cust", password="pw")
        self.client = APIClient()
        self.client.credentials(
            HTTP_AUTHORIZATION=f"Token {start_session(self.user)}")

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
        staff = User.objects.create_user("staff", password="pw", is_staff=True)
        message = Message.objects.create(conversation=chat, sender=staff, text="old")
        self.client.force_authenticate(staff)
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

    def test_opening_a_chat_is_three_queries(self):
        with self.assertNumQueries(3): # chat, messages, reactions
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
        token = start_session(user)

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


class ImageUploadTests(TestCase):
    def setUp(self):
        from .models import Conversation
        media = tempfile.TemporaryDirectory()
        self.addCleanup(media.cleanup)
        settings_override = override_settings(MEDIA_ROOT=media.name)
        settings_override.enable()
        self.addCleanup(settings_override.disable)
        patcher = patch("chat.views.run_in_background")
        patcher.start()
        self.addCleanup(patcher.stop)
        customer = User.objects.create_user("customer", password="pw")
        self.chat = Conversation.objects.create(customer=customer)
        self.client = APIClient()
        self.client.force_authenticate(customer)

    def upload(self, data, name, content_type):
        return self.client.post(f"/api/conversations/{self.chat.pk}/messages/",
                                {"image": SimpleUploadedFile(name, data, content_type)}, format="multipart")

    def picture(self, fmt, **options):
        out = io.BytesIO()
        Image.new("RGB", (20, 20), "red").save(out, fmt, **options)
        return out.getvalue()

    def test_real_images_are_stored_unchanged_under_a_safe_name(self):
        second = Image.new("RGB", (20, 20), "blue")
        cases = {"JPEG": ("jpg", {}), "PNG": ("png", {}), "GIF": ("gif", {}), "WEBP": ("webp", {}),
                 "MPO": ("jpg", {"save_all": True, "append_images": [second]})}
        for fmt, (extension, options) in cases.items():
            with self.subTest(fmt):
                data = self.picture(fmt, **options)
                response = self.upload(data, "my photo.html", "image/png")
                self.assertEqual(response.status_code, 201)
                self.assertRegex(response.data["image"], rf"^/api/files/\d+/[\w-]+/chat_images/[0-9a-f]{{32}}\.{extension}$")
                with self.chat.messages.last().image.open() as stored:
                    self.assertEqual(stored.read(), data)

    def test_disguised_files_are_rejected(self):
        bmp = self.picture("BMP")
        svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
        for data in (b"<h1>not an image</h1>", svg, bmp, b"\x89PNG\r\n\x1a\n<script>", b"GIF89a"):
            with self.subTest(data[:12]):
                self.assertEqual(self.upload(data, "photo.png", "image/png").status_code, 400)
        self.assertEqual(self.chat.messages.count(), 0)


# These try many passwords; real hashing is slow on purpose.
@override_settings(PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"])
class AccountSecurityTests(TestCase):
    def setUp(self):
        from django.core.cache import cache
        patcher = patch("chat.views.run_in_background")
        patcher.start()
        self.addCleanup(patcher.stop)
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user("customer", password="right-password")
        self.client = APIClient()

    def login(self, password="right-password", username="customer", **headers):
        return self.client.post("/api/login/", {"username": username, "password": password}, format="json", **headers)

    def test_ip_limit_ignores_made_up_addresses(self):
        codes = [self.login("x", f"nobody{i}", HTTP_X_FORWARDED_FOR=f"10.0.0.{i}, 203.0.113.9").status_code
                 for i in range(21)]
        self.assertEqual(codes[-1], 429)
        self.assertEqual(self.login("x", HTTP_X_FORWARDED_FOR="203.0.113.10").status_code, 400)

    def test_ip_limit_applies_when_signed_in(self):
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {start_session(self.user)}")
        self.assertEqual([self.login("x", f"nobody{i}").status_code for i in range(21)][-1], 429)

    def test_account_limit_covers_every_ip_and_django_admin(self):
        for i in range(MAX_LOGIN_FAILURES):
            self.login("wrong", username="Customer " if i % 2 else "customer", HTTP_X_FORWARDED_FOR=f"203.0.113.{i}")
        self.assertEqual(self.login(HTTP_X_FORWARDED_FOR="198.51.100.1").status_code, 429)
        self.assertFalse(self.client.login(username="customer", password="right-password"))

    def test_successful_login_resets_the_count(self):
        for i in range(MAX_LOGIN_FAILURES - 1):
            self.login("wrong", HTTP_X_FORWARDED_FOR=f"203.0.113.{i}")
        for _ in range(2):
            self.assertEqual(self.login(HTTP_X_FORWARDED_FOR="198.51.100.1").status_code, 200)

    def use(self, token):
        self.client.credentials(HTTP_AUTHORIZATION=f"Token {token}")
        return self.client.get("/api/push/").status_code

    def test_logout_ends_only_that_session(self):
        phone, laptop = start_session(self.user), start_session(self.user)
        self.assertEqual(self.use(phone), 200)
        self.assertEqual(self.client.post("/api/logout/").status_code, 204)
        self.assertEqual(self.use(phone), 401)
        self.assertEqual(self.use(laptop), 200)

    def test_sessions_end_on_expiry_password_change_and_deactivation(self):
        token = start_session(self.user)
        self.assertNotIn(token, self.user.login_sessions.values_list("token_hash", flat=True))
        self.user.login_sessions.update(created=timezone.now() - timedelta(days=31))
        self.assertEqual(self.use(token), 401)
        token = start_session(self.user)
        self.assertEqual(self.user.login_sessions.count(), 1) # the expired one is cleared
        self.user.set_password("new-password")
        self.user.save()
        self.assertEqual(self.use(token), 401)
        token = start_session(self.user)
        self.user.is_active = False
        self.user.save()
        self.assertEqual(self.use(token), 401)

    def send(self, user, count, **data):
        from .models import Conversation
        chat, _ = Conversation.objects.get_or_create(customer=self.user)
        self.client.force_authenticate(user)
        with patch("chat.views.broadcast"):
            return [self.client.post(f"/api/conversations/{chat.pk}/messages/",
                                     data or {"text": "hi"}).status_code for _ in range(count)]

    def test_customers_are_limited_and_staff_are_not(self):
        self.assertEqual(self.send(self.user, 41), [201] * 40 + [429])
        self.assertEqual(self.client.get("/api/conversations/").status_code, 200)
        staff = User.objects.create_user("staff", password="pw", is_staff=True)
        self.assertEqual(set(self.send(staff, 60)), {201})

    def test_image_uploads_have_a_lower_limit(self):
        codes = []
        for _ in range(11):
            codes += self.send(self.user, 1, image=SimpleUploadedFile("a.png", b"not a picture", "image/png"))
        self.assertEqual(codes, [400] * 10 + [429])
        self.assertEqual(self.send(self.user, 1), [201])

    def test_push_endpoints_must_be_real_push_services(self):
        from .views import is_push_service
        for good in ("https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x",
                     "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x"):
            self.assertTrue(is_push_service(good), good)
        for bad in ("https://127.0.0.1/x", "https://localhost/x", "http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8000/x",
                    "https://fcm.googleapis.com@127.0.0.1/x", "https://fcm.googleapis.com.evil.com/x", "https://evilpush.apple.com/x",
                    "https://127.0.0.1\\@fcm.googleapis.com/x", "https://[bad", ""):
            self.assertFalse(is_push_service(bad), bad)


@override_settings(CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}})
class LogoutSocketTests(TransactionTestCase):
    def test_logout_closes_that_sessions_socket(self):
        user = User.objects.create_user("c", password="pw")
        token = start_session(user)
        session_id = user.login_sessions.get().pk

        async def run():
            ws = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
            await ws.connect()
            await ws.send_json_to({"token": token})
            await ws.receive_json_from()
            await get_channel_layer().group_send(f"session_{session_id}", {"type": "session.end"})
            return await ws.receive_output()
        self.assertEqual(async_to_sync(run)()["code"], 4001)


class ReplyTests(TestCase):
    def setUp(self):
        from .models import AwaySettings
        AwaySettings(enabled=False).save() # these tests look at the last message
        from .models import Conversation, Message
        for target in ("chat.views.run_in_background", "chat.views.broadcast_data"):
            patcher = patch(target)
            self.sent = patcher.start()
            self.addCleanup(patcher.stop)
        self.customer = User.objects.create_user("customer")
        self.staff = User.objects.create_user("staff", is_staff=True)
        self.root = User.objects.create_superuser("root")
        self.chat = Conversation.objects.create(customer=self.customer)
        self.original = Message.objects.create(conversation=self.chat, sender=self.customer, text="x" * 500)
        other = Conversation.objects.create(customer=User.objects.create_user("other"))
        self.foreign = Message.objects.create(conversation=other, sender=other.customer, text="private")
        self.url = f"/api/conversations/{self.chat.pk}/messages/"
        self.client = APIClient()

    def reply(self, user, reply_to, **extra):
        self.client.force_authenticate(user)
        return self.client.post(self.url, {"text": "answer", "reply_to": reply_to, **extra}, format="json")

    def last(self, user):
        self.client.force_authenticate(user)
        return self.client.get(self.url).data[-1]

    def test_reply_shows_a_short_quote_and_broadcasts_only_its_id(self):
        response = self.reply(self.staff, self.original.pk)
        self.assertEqual(response.status_code, 201)
        quote = {"id": self.original.pk, "text": "x" * 120, "has_image": False, "kind": None, "from_admin": False}
        self.assertEqual(response.data["reply"], quote)
        self.assertEqual(self.last(self.customer)["reply"], quote)
        self.assertEqual(self.sent.call_args.args[1]["message"]["reply"], {"id": self.original.pk})

    def test_replies_do_not_add_queries(self):
        for _ in range(5):
            self.reply(self.staff, self.original.pk)
        with self.assertNumQueries(3):
            self.client.get(self.url)

    def test_cannot_quote_other_chats_or_nonsense(self):
        for bad in (self.foreign.pk, 999999, "abc", "-1", "9" * 40, "²", {"a": 1}):
            with self.subTest(bad):
                self.assertEqual(self.reply(self.customer, bad).status_code, 400)

    def test_deleted_original_is_marked(self):
        self.reply(self.staff, self.original.pk)
        self.client.force_authenticate(self.root)
        self.client.delete(f"/api/messages/{self.original.pk}/")
        self.assertEqual(self.last(self.customer)["reply"], {"id": None})

    def test_original_removed_by_an_agent_is_not_quoted_to_them(self):
        self.reply(self.customer, self.original.pk)
        self.client.force_authenticate(self.staff)
        self.client.delete(f"/api/messages/{self.original.pk}/")
        self.assertEqual(self.last(self.staff)["reply"], {"id": None})
        self.assertEqual(self.last(self.root)["reply"]["id"], self.original.pk)
        self.assertEqual(self.reply(self.staff, self.original.pk).status_code, 400)
        reply = self.chat.messages.last()
        self.client.force_authenticate(self.staff)
        reply.sender = self.staff # support can only edit its own side's messages
        reply.save()
        edited = self.client.patch(f"/api/messages/{reply.pk}/", {"text": "edited"}, format="json")
        self.assertEqual(edited.data["reply"], {"id": None})

    def test_retry_creates_one_reply(self):
        body = {"client_id": str(uuid.uuid4())}
        first, again = (self.reply(self.customer, self.original.pk, **body) for _ in range(2))
        self.assertEqual((first.status_code, again.status_code), (201, 200))
        self.assertEqual(first.data, again.data)
        self.assertEqual(self.original.replies.count(), 1)

    def test_customers_are_never_sent_receipts(self):
        from .models import Message
        Message.objects.create(conversation=self.chat, sender=self.staff, text="hi",
                               delivered_at=timezone.now(), seen_at=timezone.now())
        self.assertIsNotNone(self.last(self.staff)["seen_at"])
        for message in (self.last(self.customer), self.reply(self.customer, self.original.pk).data,
                        self.sent.call_args.args[1]["message"]):
            self.assertNotIn("seen_at", message)
            self.assertNotIn("delivered_at", message)


@override_settings(CHANNEL_LAYERS={"default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}})
class LiveEventTests(TransactionTestCase):
    def setUp(self):
        from .models import Conversation, Message
        self.customer, self.other = User.objects.create_user("customer"), User.objects.create_user("other")
        self.staff = User.objects.create_user("staff", is_staff=True)
        self.chat = Conversation.objects.create(customer=self.customer)
        self.other_chat = Conversation.objects.create(customer=self.other)
        self.mine = Message.objects.create(conversation=self.chat, sender=self.customer, text="q")
        self.first = Message.objects.create(conversation=self.chat, sender=self.staff, text="a1")
        self.second = Message.objects.create(conversation=self.chat, sender=self.staff, text="a2")
        self.tokens = {u: start_session(u) for u in (self.customer, self.other, self.staff)}

    def live(self, scenario):
        """Run scenario(connections) with everyone signed in."""
        async def run():
            sockets = {}
            for user, token in self.tokens.items():
                ws = sockets[user] = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
                await ws.connect()
                await ws.send_json_to({"token": token})
            for ws in sockets.values():
                while not (await ws.receive_json_from()).get("ready"):
                    pass
            for ws in sockets.values(): # leftover presence updates
                while not await ws.receive_nothing(0.05):
                    await ws.receive_json_from()
            await scenario(sockets)
            for ws in sockets.values():
                await ws.disconnect()
        async_to_sync(run)()

    def states(self):
        return [(bool(m.delivered_at), bool(m.seen_at)) for m in self.chat.messages.all()]

    def test_customer_receipts_reach_only_support(self):
        async def scenario(ws):
            await ws[self.customer].send_json_to({"delivered": {"conversation": self.chat.pk, "up_to": self.first.pk}})
            event = (await ws[self.staff].receive_json_from())["receipt"]
            self.assertEqual((event["kind"], event["up_to"]), ("delivered", self.first.pk))
            self.assertEqual(await sync_to_async(self.states)(), [(False, False), (True, False), (False, False)])
            seen = {"seen": {"conversation": self.chat.pk, "up_to": self.second.pk}}
            await ws[self.customer].send_json_to(seen)
            self.assertEqual((await ws[self.staff].receive_json_from())["receipt"]["kind"], "seen")
            await ws[self.customer].send_json_to(seen) # nothing new: no second broadcast
            for socket in ws.values():
                self.assertTrue(await socket.receive_nothing(0.2))
        self.live(scenario)
        self.assertEqual(self.states(), [(False, False), (True, True), (True, True)])

    def test_nobody_else_can_mark_and_bad_events_are_ignored(self):
        async def scenario(ws):
            event = {"conversation": self.chat.pk, "up_to": self.second.pk}
            for user in (self.staff, self.other):
                await ws[user].send_json_to({"seen": event})
                await ws[user].send_json_to({"delivered": event})
            for bad in (None, [], 5, {}, {"conversation": True, "up_to": True}, {"conversation": self.chat.pk, "up_to": 2 ** 70},
                        {"conversation": self.chat.pk, "up_to": "9"}, {"conversation": {}, "up_to": -1}):
                await ws[self.customer].send_json_to({"seen": bad, "delivered": bad})
            for bad in (None, [], 5, {}, {"conversation": True}, {"conversation": 2 ** 70}, {"conversation": 999999, "on": True}):
                await ws[self.customer].send_json_to({"typing": bad})
            await ws[self.customer].send_json_to({"ping": 1}) # still alive
            self.assertEqual(await ws[self.customer].receive_json_from(), {"pong": 1})
            for socket in ws.values():
                self.assertTrue(await socket.receive_nothing(0.2))
        self.live(scenario)
        self.assertEqual(self.states(), [(False, False)] * 3)

    def test_typing_goes_only_to_the_other_side(self):
        async def scenario(ws):
            typing = {"typing": {"conversation": self.chat.pk, "on": True}}
            await ws[self.customer].send_json_to(typing)
            self.assertEqual(await ws[self.staff].receive_json_from(), typing)
            await ws[self.staff].send_json_to(typing)
            self.assertEqual(await ws[self.customer].receive_json_from(), typing) # no agent name
            recording = {"typing": {"conversation": self.chat.pk, "on": True, "recording": True}}
            await ws[self.staff].send_json_to(recording)
            self.assertEqual(await ws[self.customer].receive_json_from(), recording)
            await ws[self.other].send_json_to(typing)
            for socket in ws.values():
                self.assertTrue(await socket.receive_nothing(0.2))
        self.live(scenario)

    def test_typing_floods_are_cut_off(self):
        async def scenario(ws):
            for _ in range(50):
                await ws[self.customer].send_json_to({"typing": {"conversation": self.chat.pk, "on": True}})
            received = 0
            while not await ws[self.staff].receive_nothing(0.2):
                await ws[self.staff].receive_json_from()
                received += 1
            self.assertEqual(received, 20)
        self.live(scenario)


class MessageActionTests(TestCase):
    def setUp(self):
        from .models import Conversation, Message
        self.addCleanup(patch.stopall)
        patch("chat.views.run_in_background").start()
        self.pin_broadcast = patch("chat.message_actions.broadcast_data").start()
        self.layer_send = AsyncMock()
        patch("chat.message_actions.get_channel_layer").start().return_value.group_send = self.layer_send
        self.customer, self.other = User.objects.create_user("customer"), User.objects.create_user("other")
        self.staff, self.staff2 = (User.objects.create_user(n, is_staff=True) for n in ("staff", "staff2"))
        self.chat = Conversation.objects.create(customer=self.customer)
        Conversation.objects.create(customer=self.other)
        self.messages = [Message.objects.create(conversation=self.chat, sender=self.customer, text=f"m{i}") for i in range(10)]
        self.message = self.messages[0]
        self.client = APIClient()

    def call(self, user, method, path, **data):
        self.client.force_authenticate(user)
        return getattr(self.client, method)(f"/api/{path}", data or None, format=None if method == "get" else "json")

    def act(self, user, method, action, message=None, **data):
        return self.call(user, method, f"messages/{(message or self.message).pk}/{action}/", **data)

    def test_one_reaction_each_which_can_change_or_go(self):
        self.act(self.customer, "put", "reaction", emoji="👍")
        self.act(self.staff, "put", "reaction", emoji="👍")
        shown = self.act(self.staff, "put", "reaction", emoji="❤️").data["reactions"]
        self.assertEqual([(r["emoji"], r["count"]) for r in shown], [("👍", 1), ("❤️", 1)])
        shown = self.act(self.customer, "delete", "reaction").data["reactions"]
        self.assertEqual([r["emoji"] for r in shown], ["❤️"])
        self.assertEqual(self.act(self.customer, "put", "reaction", emoji="💣").status_code, 400)
        self.assertEqual(self.act(self.customer, "put", "reaction", emoji=["👍"]).status_code, 400)

    def test_customers_are_not_sent_agent_ids(self):
        self.act(self.customer, "put", "reaction", emoji="👍")
        self.layer_send.reset_mock()
        self.act(self.staff, "put", "reaction", emoji="👍")
        sent = {c.args[0]: c.args[1]["data"]["reaction"]["reactions"] for c in self.layer_send.call_args_list}
        self.assertEqual(sent["admins"], [{"emoji": "👍", "count": 2, "user_ids": [self.customer.pk, self.staff.pk]}])
        hidden = [{"emoji": "👍", "count": 2, "user_ids": [self.customer.pk]}]
        self.assertEqual(sent[f"user_{self.customer.pk}"], hidden)
        self.assertEqual(self.call(self.customer, "get", f"conversations/{self.chat.pk}/messages/").data[0]["reactions"], hidden)

    def test_others_and_removed_messages_are_off_limits(self):
        self.message.hidden_for.add(self.staff)
        for user in (self.other, self.staff):
            for method in ("put", "delete"):
                for action in ("reaction", "pin", "saved"):
                    self.assertEqual(self.act(user, method, action, emoji="👍").status_code, 404)
        self.assertEqual(self.call(self.other, "get", f"conversations/{self.chat.pk}/pinned/").status_code, 404)

    def test_both_sides_pin_up_to_three(self):
        for i, user in enumerate((self.customer, self.staff, self.customer)):
            self.assertEqual(self.act(user, "put", "pin", self.messages[i]).status_code, 200)
        self.assertEqual(self.act(self.staff, "put", "pin", self.messages[3]).status_code, 400)
        self.assertEqual(self.act(self.staff, "put", "pin", self.messages[2]).status_code, 200) # already pinned
        self.assertEqual(self.pin_broadcast.call_count, 3)
        self.assertEqual(self.act(self.staff, "delete", "pin", self.messages[0]).status_code, 200)
        self.assertEqual(self.act(self.staff, "put", "pin", self.messages[3]).status_code, 200)
        path = f"conversations/{self.chat.pk}/pinned/"
        self.assertEqual([m["text"] for m in self.call(self.customer, "get", path).data], ["m3", "m2", "m1"])
        self.messages[2].hidden_for.add(self.staff)
        self.assertEqual([m["text"] for m in self.call(self.staff, "get", path).data], ["m3", "m1"])

    def test_saved_messages_are_private_and_skip_removed_ones(self):
        self.act(self.staff, "put", "saved", self.messages[1])
        self.act(self.staff, "put", "saved", self.messages[2])
        self.act(self.staff, "put", "saved", self.messages[2])
        found = self.call(self.staff, "get", "saved/").data
        self.assertEqual([(s["customer"], s["message"]["text"]) for s in found], [("customer", "m2"), ("customer", "m1")])
        self.assertEqual([s["message"]["text"] for s in self.call(self.staff, "get", f"saved/?before={found[0]['saved_id']}").data], ["m1"])
        for user in (self.staff2, self.customer):
            self.assertEqual(self.call(user, "get", "saved/").data, [])
        flags = [m["saved"] for m in self.call(self.staff, "get", f"conversations/{self.chat.pk}/messages/").data]
        self.assertEqual(flags[:4], [False, True, True, False])
        self.messages[2].hidden_for.add(self.staff)
        self.assertEqual(len(self.call(self.staff, "get", "saved/").data), 1)
        self.messages[1].delete()
        self.assertEqual(self.call(self.staff, "get", "saved/").data, [])
        self.assertEqual(self.call(self.staff, "get", "saved/?before=x").status_code, 400)

    def test_lists_use_a_fixed_number_of_queries(self):
        for m in self.messages:
            self.act(self.staff, "put", "saved", m)
            self.act(self.staff, "put", "reaction", m, emoji="🔥")
        with self.assertNumQueries(3): # saves, messages, reactions
            self.call(self.staff, "get", "saved/")
        with self.assertNumQueries(3):
            self.call(self.staff, "get", f"conversations/{self.chat.pk}/messages/")

    def test_history_around_and_after_a_message(self):
        def texts(query, user=self.staff):
            response = self.call(user, "get", f"conversations/{self.chat.pk}/messages/?{query}")
            return [m["text"] for m in response.data] if response.status_code == 200 else response.status_code
        ids = [m.pk for m in self.messages]
        self.assertEqual(texts(f"around={ids[5]}&limit=4"), ["m3", "m4", "m5", "m6", "m7"])
        self.assertEqual(texts(f"around={ids[0]}&limit=4"), ["m0", "m1", "m2"])
        self.assertEqual(texts(f"after={ids[5]}&limit=2"), ["m6", "m7"])
        self.assertEqual(texts(f"after={ids[9]}&limit=2"), [])
        self.messages[5].hidden_for.add(self.staff)
        self.assertEqual(texts(f"around={ids[5]}&limit=4"), 404)
        self.assertEqual(texts(f"around={ids[4]}&limit=4"), ["m2", "m3", "m4", "m6", "m7"])
        self.assertEqual(texts(f"around={2 ** 70}"), 400)
        self.assertEqual(texts(f"around={ids[1]}", self.other), 404)


class ChatFileTests(TestCase):
    def setUp(self):
        from .models import Conversation
        media = tempfile.TemporaryDirectory()
        self.addCleanup(media.cleanup)
        settings_override = override_settings(MEDIA_ROOT=media.name)
        settings_override.enable()
        self.addCleanup(settings_override.disable)
        self.addCleanup(patch.stopall)
        patch("chat.views.run_in_background").start()
        patch("chat.views.broadcast_data").start()
        self.customer = User.objects.create_user("customer")
        self.boss = User.objects.create_superuser("boss")
        self.chat = Conversation.objects.create(customer=self.customer)

    def message(self, age=0, name="a.png", data=b"picture"):
        from .models import Message
        m = Message.objects.create(conversation=self.chat, sender=self.customer, image=SimpleUploadedFile(name, data))
        if age:
            Message.objects.filter(pk=m.pk).update(created=timezone.now() - timedelta(days=age))
        return m

    def stored(self, m):
        return m.image.storage.exists(m.image.name)

    def test_files_go_with_their_message_however_it_is_deleted(self):
        from .models import Message
        from .views import cleanup_old_messages
        def superuser_delete(m):
            client = APIClient()
            client.force_authenticate(self.boss)
            self.assertEqual(client.delete(f"/api/messages/{m.pk}/").status_code, 204)
        for age, remove in ((31, lambda m: cleanup_old_messages()), (0, superuser_delete),
                            (0, lambda m: Message.objects.filter(pk=m.pk).delete()), (0, lambda m: self.customer.delete())):
            m = self.message(age)
            with self.captureOnCommitCallbacks(execute=True):
                remove(m)
                self.assertTrue(self.stored(m)) # nothing is removed before the commit
            self.assertFalse(self.stored(m))
            self.assertFalse(Message.objects.filter(pk=m.pk).exists())

    def test_cleanup_works_through_batches_and_keeps_newer_messages(self):
        from .models import Message
        from .views import cleanup_old_messages
        old, new = [self.message(31) for _ in range(5)], self.message(29)
        with patch("chat.views.CLEANUP_BATCH", 2), self.captureOnCommitCallbacks(execute=True):
            cleanup_old_messages()
        self.assertEqual(list(Message.objects.all()), [new])
        self.assertEqual([self.stored(m) for m in [*old, new]], [False] * 5 + [True])

    def test_failed_deletion_keeps_the_file(self):
        m = self.message()
        with self.captureOnCommitCallbacks(execute=True):
            with self.assertRaises(RuntimeError), transaction.atomic():
                m.delete()
                raise RuntimeError
        self.assertTrue(self.stored(m))

    def test_a_file_that_cannot_be_removed_does_not_stop_the_deletion(self):
        m = self.message()
        with patch("chat.files.ChatFileStorage.delete", side_effect=PermissionError), \
                self.assertLogs("chat.files", "ERROR"), self.captureOnCommitCallbacks(execute=True):
            m.delete()

    def test_links_open_without_signing_in_and_expire(self):
        m = self.message()
        url = m.image.url
        self.assertEqual(url, m.image.url)
        response = Client().get(url)
        self.assertEqual((response.status_code, b"".join(response.streaming_content)), (200, b"picture"))
        self.assertEqual(response["Content-Type"], "image/png")
        self.assertIn("private", response["Cache-Control"])
        now = time.time()
        for days, status in ((0.9, 200), (2.1, 403)):
            with patch("chat.files.time.time", return_value=now + days * 86400):
                self.assertEqual(Client().get(url).status_code, status)

    def test_altered_links_are_refused(self):
        url = self.message().image.url
        other = self.message(name="b.png").image.name
        _, _, _, expires, signature, folder, name = url.split("/")
        for path in (f"{int(expires) + 86400}/{signature}/{folder}/{name}", f"{expires}/{signature}/{other}",
                     f"{expires}/x{signature[1:]}y/{folder}/{name}", f"{expires}/{signature}/branding/{name}",
                     f"{expires}/{signature}/{folder}/../../db.sqlite3", f"{expires}/{'é' * 5}/{folder}/{name}"):
            self.assertEqual(Client().get(f"/api/files/{path}").status_code, 403, path)

    def test_missing_files_and_unsafe_types(self):
        m, page = self.message(), self.message(name="old page.html", data=b"<script>")
        m.image.storage.delete(m.image.name)
        self.assertEqual(Client().get(m.image.url).status_code, 404)
        response = Client().get(page.image.url)
        self.assertEqual((response["Content-Type"], response["Content-Disposition"]), ("application/octet-stream", "attachment"))
        response.close()

    @override_settings(MEDIA_ACCEL_PREFIX="/protected-media/")
    def test_nginx_is_asked_to_send_the_file(self):
        m = self.message(name="my photo.png")
        response = Client().get(m.image.url)
        self.assertEqual(response["X-Accel-Redirect"], "/protected-media/chat_images/my_photo.png")
        self.assertEqual((response.content, response["Content-Type"]), (b"", "image/png"))
        self.assertNotIn("X-Accel-Redirect", Client().get(m.image.url.replace("/chat_images/", "/chat_images/x")))

    def test_orphan_check(self):
        from django.core.files.storage import default_storage
        from django.core.management import call_command
        used, fresh = self.message(), "chat_images/fresh.png"
        orphan, logo = "chat_images/orphan.png", "branding/logo.png"
        for name in (fresh, orphan, logo):
            default_storage.save(name, SimpleUploadedFile("x", b"x"))
        old = time.time() - 2 * 86400
        for name in (used.image.name, orphan, logo):
            os.utime(default_storage.path(name), (old, old))
        left = lambda: {n for n in (used.image.name, fresh, orphan, logo) if default_storage.exists(n)}
        from .files import check_orphan_files, orphan_files
        self.assertEqual(orphan_files(), [orphan])
        out = io.StringIO()
        call_command("orphan_files", stdout=out)
        self.assertIn("1 files found, none removed", out.getvalue())
        with self.assertLogs("chat.files", "WARNING"):
            check_orphan_files()
        self.assertEqual(len(left()), 4) # both only report
        with override_settings(REMOVE_ORPHAN_FILES=True), self.assertLogs("chat.files", "WARNING"):
            check_orphan_files()
        self.assertEqual(left(), {used.image.name, fresh, logo})

    def test_orphan_check_without_any_uploads(self):
        from .files import orphan_files
        self.assertEqual(orphan_files(), [])


def office_file(part="word/document.xml", extra=(), types=b"<Types/>"):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, content in (("[Content_Types].xml", types), (part, b"<x/>"), *extra):
            archive.writestr(name, content)
    return data.getvalue()


WEBM = b"\x1a\x45\xdf\xa3\x9f\x42\x82\x84webm" + b"\0" * 50
MP4 = b"\0\0\0\x1cftypiso5" + b"\0" * 50


class DocumentAndVoiceTests(TestCase):
    def setUp(self):
        from .models import Conversation
        cache.clear()
        media = tempfile.TemporaryDirectory()
        self.addCleanup(media.cleanup)
        settings_override = override_settings(MEDIA_ROOT=media.name)
        settings_override.enable()
        self.addCleanup(settings_override.disable)
        self.addCleanup(patch.stopall)
        patch("chat.views.run_in_background").start()
        patch("chat.views.broadcast_data").start()
        self.customer = User.objects.create_user("customer")
        self.staff = User.objects.create_user("staff", is_staff=True)
        self.chat = Conversation.objects.create(customer=self.customer)

    def send(self, user=None, **data):
        client = APIClient()
        client.force_authenticate(user or self.staff)
        return client.post(f"/api/conversations/{self.chat.pk}/messages/", data, format="multipart")

    def document(self, name, data, user=None, **extra):
        return self.send(user, file=SimpleUploadedFile(name, data), **extra)

    def voice(self, data=WEBM, seconds=7, user=None, **extra):
        return self.send(user, audio=SimpleUploadedFile("voice", data), audio_seconds=seconds, **extra)

    def test_documents_are_kept_and_only_ever_download(self):
        for name, data in (("Bill <b>.pdf", b"%PDF-1.7 x"), ("a.TXT", "héllo\n".encode()), ("b.csv", b"a,b\r\n1,\xe9"),
                           ("utf16.txt", "hi".encode("utf-16")), ("c.docx", office_file()), ("d.xlsx", office_file("xl/workbook.xml"))):
            with self.subTest(name):
                response = self.document(name, data)
                self.assertEqual(response.status_code, 201, response.data)
                extension = name.rsplit(".")[-1].lower()
                shown = name[:-len(extension)] + extension
                file = response.data["file"]
                self.assertEqual((file["name"], file["size"]), (shown, len(data)))
                self.assertRegex(file["url"], rf"/chat_files/[0-9a-f]{{32}}\.{extension}$")
                download = Client().get(file["url"])
                self.assertEqual(b"".join(download.streaming_content), data)
                self.assertEqual(download["Content-Type"], "application/octet-stream")
                self.assertEqual(download["Content-Disposition"], f'attachment; filename="{shown}"')

    def test_disguised_and_unwanted_documents_are_refused(self):
        many = office_file(extra=[(f"{i:0200}", b"") for i in range(6000)])
        good = office_file()
        end = good.rfind(b"PK\x05\x06")
        zip64 = good[:end] + b"PK\x06\x07" + b"\0" * 16 + good[end:]
        for name, data in (("a.pdf", b"<script>"), ("a.pdf", b"MZ%PDF-"), ("a.txt", b"MZ\0\1"), ("a.csv", b"\x89PNG\r\n\x1a\n\0"),
                           ("a.docx", b"PK\x03\x04junk"), ("a.docx", office_file("xl/workbook.xml")), ("a.docx", office_file("other.xml")),
                           ("a.docx", office_file(extra=[("word/vbaProject.bin", b"x")])),
                           ("a.xlsx", office_file("xl/workbook.xml", types=b"application/vnd.ms-excel.sheet.macroEnabled.main+xml")),
                           ("a.docx", many), ("a.docx", zip64), ("a.zip", good), ("a.doc", b"\xd0\xcf\x11\xe0"),
                           ("a.html", b"<p>"), ("a.svg", b"<svg/>"), ("a.exe", b"MZ"), ("noextension", b"%PDF-"), ("a.pdf", b"")):
            with self.subTest(name=name, start=data[:12]):
                self.assertEqual(self.document(name, data).status_code, 400)
        self.assertEqual(self.chat.messages.count(), 0)
        self.assertFalse(os.path.exists(os.path.join(settings.MEDIA_ROOT, "chat_files")))

    def test_names_cannot_mislead(self):
        from .uploads import display_name
        for name, shown in (("../../etc/passwd.pdf", "passwd.pdf"), ("invoice\u202efdp.exe.pdf", "invoicefdp.exe.pdf"),
                            ("a\r\nSet-Cookie: x.pdf", "aSet-Cookie: x.pdf"), ("\u200b.pdf", "document.pdf"), ("x" * 300 + ".pdf", "x" * 116 + ".pdf")):
            self.assertEqual(display_name(name, ".pdf"), shown)
        response = self.document("報告.pdf", b"%PDF-1")
        self.assertEqual(response.data["file"]["name"], "報告.pdf")
        header = Client().get(response.data["file"]["url"])["Content-Disposition"]
        self.assertTrue(header.startswith("attachment; filename*=utf-8''"), header)

    def test_voice_messages(self):
        for data, extension, kind in ((WEBM, "webm", "audio/webm"), (MP4, "m4a", "audio/mp4")):
            response = self.voice(data)
            self.assertEqual(response.status_code, 201, response.data)
            self.assertEqual(response.data["audio"]["seconds"], 7)
            self.assertIsNone(response.data["file"])
            self.assertTrue(response.data["audio"]["url"].endswith(extension))
            played = Client().get(response.data["audio"]["url"])
            self.assertEqual(played["Content-Type"], kind)
            self.assertNotIn("attachment", played["Content-Disposition"])
            played.close()
        for data, seconds in ((b"<script>", 5), (b"RIFF1234WAVE", 5), (WEBM, 0), (WEBM, 301), (WEBM, "x"), (WEBM, ""), (WEBM, "-3")):
            self.assertEqual(self.voice(data, seconds).status_code, 400)

    def test_size_limits_and_one_attachment(self):
        with patch("chat.views.MAX_DOCUMENT_SIZE", 10), patch("chat.views.MAX_VOICE_SIZE", 10):
            self.assertIn("20 MB", self.document("a.pdf", b"%PDF-1.7 long").data["error"])
            self.assertIn("10 MB", self.voice().data["error"])
        both = self.document("a.pdf", b"%PDF-1", audio=SimpleUploadedFile("v", WEBM), audio_seconds=3)
        self.assertEqual(both.status_code, 400)

    def test_retry_keeps_one_copy(self):
        client_id = str(uuid.uuid4())
        first, again = (self.document("a.pdf", b"%PDF-1", client_id=client_id) for _ in range(2))
        self.assertEqual((first.status_code, again.status_code), (201, 200))
        self.assertEqual(first.data["id"], again.data["id"])
        self.assertEqual(len(os.listdir(os.path.join(settings.MEDIA_ROOT, "chat_files"))), 1)

    def test_customer_limits(self):
        self.assertEqual([self.document("a.pdf", b"%PDF-1", self.customer).status_code for _ in range(6)], [201] * 5 + [429])
        self.assertEqual([self.voice(user=self.customer).status_code for _ in range(11)], [201] * 10 + [429])
        self.assertEqual(self.send(self.customer, text="still fine").status_code, 201)
        self.assertEqual({self.document("a.pdf", b"%PDF-1").status_code for _ in range(8)}, {201}) # support

    def test_previews_name_the_kind(self):
        from .views import conversation_data, with_last_message
        from .models import Conversation
        document = self.document("a.pdf", b"%PDF-1")
        reply = self.send(text="see", reply_to=document.data["id"])
        self.assertEqual(reply.data["reply"]["kind"], "document")
        self.voice()
        for chat in (with_last_message(Conversation.objects.all())[0], Conversation.objects.get()):
            self.assertEqual((conversation_data(chat)["last"], conversation_data(chat)["last_kind"]), ("", "voice"))

    def test_files_go_with_their_message_and_count_as_used(self):
        from .files import orphan_files
        from .models import Message
        self.document("a.pdf", b"%PDF-1")
        message = Message.objects.get()
        path, old = message.file.path, time.time() - 2 * 86400
        os.utime(path, (old, old))
        self.assertEqual(orphan_files(), [])
        with open(os.path.join(os.path.dirname(path), "lost.pdf"), "w") as lost:
            lost.write("x")
        os.utime(lost.name, (old, old))
        self.assertEqual(orphan_files(), ["chat_files/lost.pdf"])
        with self.captureOnCommitCallbacks(execute=True):
            message.delete()
        self.assertFalse(os.path.exists(path))


class SearchAndMediaTests(TestCase):
    def setUp(self):
        from .models import Conversation, Message
        cache.clear()
        self.addCleanup(patch.stopall)
        patch("chat.views.run_in_background").start()
        self.customer, self.other = User.objects.create_user("customer"), User.objects.create_user("other")
        self.staff = User.objects.create_user("staff", is_staff=True)
        self.chat, self.other_chat = (Conversation.objects.create(customer=u) for u in (self.customer, self.other))
        def add(chat, text="", **extra):
            return Message.objects.create(conversation=chat, sender=chat.customer, text=text, **extra)
        self.add = add
        self.mine = add(self.chat, "Where is my REFUND? 100% sure")
        self.theirs = add(self.other_chat, "refund please")

    def get(self, user, path):
        client = APIClient()
        client.force_authenticate(user)
        return client.get(f"/api/{path}")

    def found(self, user, query):
        return [r["message"]["id"] for r in self.get(user, f"search/?{query}").data]

    def test_search_stays_within_what_each_person_may_see(self):
        self.assertEqual(self.found(self.staff, "q=refund"), [self.theirs.pk, self.mine.pk])
        self.assertEqual(self.found(self.staff, f"q=refund&conversation={self.chat.pk}"), [self.mine.pk])
        self.assertEqual(self.found(self.customer, "q=refund"), [self.mine.pk])
        self.assertEqual(self.get(self.customer, f"search/?q=refund&conversation={self.other_chat.pk}").status_code, 404)
        self.mine.hidden_for.add(self.staff)
        self.assertEqual(self.found(self.staff, "q=refund"), [self.theirs.pk])
        self.assertEqual(self.found(self.customer, "q=refund"), [self.mine.pk])
        self.assertIn(APIClient().get("/api/search/?q=refund").status_code, (401, 403))

    def test_search_matches_plainly_and_covers_document_names(self):
        document = self.add(self.chat, file="chat_files/x.pdf", file_name="Invoice March.pdf")
        self.assertEqual(self.found(self.staff, "q=invoice"), [document.pk])
        self.assertEqual(self.found(self.staff, "q=100%25"), [self.mine.pk]) # % and _ are not wildcards
        self.assertEqual(self.found(self.staff, "q=r_fund"), [])
        self.assertEqual(self.found(self.staff, "q=%27%20OR%201=1"), [])
        for query in ("", "q=a", "q=%20a%20", "q=" + "a" * 101, "q=a%00b", "q=ab&before=x", "q=ab&conversation=-1", f"q=ab&before={2 ** 70}"):
            self.assertEqual(self.get(self.staff, f"search/?{query}").status_code, 400, query)

    def test_search_pages_and_query_count(self):
        from .search import PAGE_SIZE
        ids = [self.add(self.chat, "needle").pk for _ in range(PAGE_SIZE + 5)][::-1]
        with self.assertNumQueries(2): # messages, reactions
            self.assertEqual(self.found(self.staff, "q=needle"), ids[:PAGE_SIZE])
        self.assertEqual(self.found(self.staff, f"q=needle&before={ids[PAGE_SIZE - 1]}"), ids[PAGE_SIZE:])

    def test_search_is_rate_limited(self):
        codes = [self.get(self.customer, "search/?q=refund").status_code for _ in range(31)]
        self.assertEqual(codes, [200] * 30 + [429])

    def test_media_lists_each_kind(self):
        photo = self.add(self.chat, image="chat_images/a.png")
        document = self.add(self.chat, file="chat_files/x.pdf", file_name="x.pdf")
        self.add(self.chat, file="chat_files/v.webm", audio_seconds=5) # a voice note is none of these
        link = self.add(self.chat, "see https://a.example/x?y=1, or http://b.example. javascript:alert(1)")
        self.add(self.other_chat, "https://secret.example", image="chat_images/b.png")
        path = f"conversations/{self.chat.pk}/media/"
        for user in (self.staff, self.customer):
            for kind, message in (("photos", photo), ("files", document), ("links", link)):
                self.assertEqual([m["id"] for m in self.get(user, f"{path}?kind={kind}").data], [message.pk])
        self.assertEqual(self.get(self.staff, f"{path}?kind=links").data[0]["links"], ["https://a.example/x?y=1", "http://b.example"])
        self.assertEqual(self.get(self.other, f"{path}?kind=photos").status_code, 404)
        for query in ("", "?kind=all", "?kind=photos&before=x"):
            self.assertEqual(self.get(self.staff, path + query).status_code, 400)
        photo.hidden_for.add(self.staff)
        self.assertEqual(self.get(self.staff, f"{path}?kind=photos").data, [])

    def test_only_web_links_are_picked_out(self):
        from .search import links_in
        self.assertEqual(links_in("(https://a.example/b) HTTPS://A.example ftp://x.example data:text/html,x https:// http://[bad"),
                         ["https://a.example/b", "HTTPS://A.example"])

    def test_last_seen_is_for_support_only(self):
        from .receipts import record_last_seen
        seen = record_last_seen(self.customer.pk)
        chats = {c["customer"]: c for c in self.get(self.staff, "conversations/").data}
        self.assertEqual((chats["customer"]["last_seen"], chats["other"]["last_seen"]), (seen, None))
        self.assertNotIn("last_seen", self.get(self.customer, "conversations/").data[0])
        with self.assertNumQueries(1):
            self.get(self.staff, "conversations/")


class LastSeenSocketTests(TransactionTestCase):
    def test_disconnecting_tells_support_and_nobody_else(self):
        from .models import CustomerPresence
        customer, other = User.objects.create_user("customer"), User.objects.create_user("other")
        staff = User.objects.create_user("staff", is_staff=True)
        tokens = {u: start_session(u) for u in (staff, other, customer)}

        async def run():
            ws = {}
            for u, token in tokens.items():
                ws[u] = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
                await ws[u].connect()
                await ws[u].send_json_to({"token": token})
                while "ready" not in await ws[u].receive_json_from():
                    pass
            await ws[customer].disconnect()
            while (event := await ws[staff].receive_json_from()).get("presence", {}).get("online") is not False:
                pass
            self.assertTrue(await ws[other].receive_nothing())
            await ws[staff].disconnect()
            self.assertEqual(await ws[other].receive_json_from(), {"presence": {"support_online": False}})
            await ws[other].disconnect()
            return event["presence"]
        presence = async_to_sync(run)()
        self.assertEqual(presence["user_id"], customer.pk)
        saved = CustomerPresence.objects.get(user=customer).last_seen
        self.assertEqual(presence["last_seen"], saved.isoformat())
        self.assertFalse(CustomerPresence.objects.filter(user=staff).exists())

    def test_a_deleted_account_does_not_break_disconnecting(self):
        from .receipts import record_last_seen
        with self.assertLogs("chat.receipts", "WARNING"):
            record_last_seen(987654)


class StorageWarningTests(TransactionTestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.addCleanup(patch.stopall)
        self.disk = patch("chat.storage.shutil.disk_usage").start()
        self.push = patch("chat.views.push_to").start()
        self.staff = User.objects.create_user("staff", is_staff=True)
        self.customer = User.objects.create_user("customer")

    def free(self, gb):
        self.disk.return_value.free = int(gb * 1024 ** 3)

    def test_threshold(self):
        from .storage import storage_warning
        for gb, expected in ((5.01, None), (5, {"free_gb": 5.0}), (4.89, {"free_gb": 4.8}), (0, {"free_gb": 0.0})):
            self.free(gb)
            self.assertEqual(storage_warning(), expected)

    def test_support_is_told_live_and_customers_are_not(self):
        from .storage import check_storage
        tokens = {u: start_session(u) for u in (self.staff, self.customer)}
        check = sync_to_async(check_storage)

        async def run():
            self.free(20)
            ws = {}
            for u, token in tokens.items():
                ws[u] = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
                await ws[u].connect()
                await ws[u].send_json_to({"token": token})
                while "ready" not in (ready := await ws[u].receive_json_from()):
                    pass
                self.assertEqual("storage" in ready, u == self.staff)
            for u in (self.staff, self.customer): # both coming online
                self.assertEqual((await ws[self.staff].receive_json_from())["presence"]["user_id"], u.pk)
            await check()
            self.assertTrue(await ws[self.staff].receive_nothing()) # plenty of space
            for gb, expected in ((4, {"free_gb": 4.0}), (3, {"free_gb": 3.0}), (9, None)):
                self.free(gb)
                await check()
                self.assertEqual(await ws[self.staff].receive_json_from(), {"storage": expected})
            await check()
            self.assertTrue(await ws[self.staff].receive_nothing()) # said once that all is well
            self.assertTrue(await ws[self.customer].receive_nothing())
            for socket in ws.values():
                await socket.disconnect()
        with override_settings(VAPID_PRIVATE_KEY="key"):
            async_to_sync(run)()
        self.push.assert_called_once() # not again for the second low reading
        self.assertEqual(self.push.call_args.args[0], self.staff)

    def test_heartbeats_check_only_every_few_minutes(self):
        from .storage import check_due
        self.assertEqual([check_due() for _ in range(3)], [True, False, False])


class PreferenceTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user, self.other = User.objects.create_user("customer"), User.objects.create_user("staff", is_staff=True)
        self.client = APIClient()

    def call(self, user, method, data=None):
        self.client.force_authenticate(user)
        return getattr(self.client, method)("/api/preferences/", data, format="json" if method == "patch" else None)

    def test_defaults_changes_and_privacy(self):
        defaults = {"wallpaper": "plain", "accent": "gold", "sound": "off"}
        self.assertEqual(self.call(self.user, "get").data, defaults)
        self.assertEqual(self.call(self.user, "patch", {"accent": "sky"}).data, {**defaults, "accent": "sky"})
        self.assertEqual(self.call(self.user, "patch", {"sound": "ding", "wallpaper": "dots"}).data,
                         {"wallpaper": "dots", "accent": "sky", "sound": "ding"})
        self.assertEqual(self.call(self.user, "get").data["accent"], "sky")
        self.assertEqual(self.call(self.other, "get").data, defaults)
        self.assertIn(APIClient().get("/api/preferences/").status_code, (401, 403))

    def test_unknown_settings_are_refused(self):
        for data in ({}, [], "gold", {"accent": "red;}"}, {"accent": None}, {"accent": ["gold"]}, {"accent": True}, {"sound": "Off"},
                     {"user": self.other.pk}, {"user_id": self.other.pk}, {"id": 1}, {"accent": "sky", "extra": "x"}):
            self.assertEqual(self.call(self.user, "patch", data).status_code, 400, data)
        self.assertEqual(self.call(self.user, "get").data["accent"], "gold")


@override_settings(TURN_URLS=["turn:relay.test:3478"], TURN_SECRET="secret")
class CallTests(TransactionTestCase):
    def setUp(self):
        from . import calls
        cache.clear()
        calls.CALLS.clear()
        self.addCleanup(calls.CALLS.clear)
        self.addCleanup(cache.clear)
        self.calls = calls
        self.staff = User.objects.create_user("staff", is_staff=True)
        self.staff2 = User.objects.create_user("staff2", is_staff=True)
        self.ann, self.ben, self.cat = (User.objects.create_user(n) for n in ("ann", "ben", "cat"))
        self.chat = {u: Conversation.objects.create(customer=u) for u in (self.ann, self.ben, self.cat)}
        CallSettings.objects.create(enabled=True)
        background = patch("chat.views.run_in_background") # its thread would use another database connection
        self.background = background.start()
        self.addCleanup(background.stop)

    def scenario(self, run):
        """Runs `run(join)`, where `await join(user)` opens a signed-in page."""
        tokens = {u: start_session(u) for u in (self.staff, self.staff2, self.ann, self.ben, self.cat)}

        async def main():
            pages = []

            async def join(user):
                ws = WebsocketCommunicator(ChatConsumer.as_asgi(), "/ws/chat/")
                await ws.connect()
                await ws.send_json_to({"token": tokens[user]})
                while "ready" not in (ready := await ws.receive_json_from()):
                    pass
                ws.ready = ready
                pages.append(ws)
                return ws
            try:
                await run(join)
            finally:
                for ws in pages:
                    await ws.disconnect()
                for call in list(self.calls.CALLS.values()):
                    await self.calls.finish(call, "failed")
        async_to_sync(main)()

    async def send(self, ws, **call):
        await ws.send_json_to({"call": call})

    async def get(self, ws, kind):
        """The next call event, which must be of this kind."""
        while "call" not in (data := await ws.receive_json_from(timeout=3)):
            pass
        self.assertEqual(data["call"]["type"], kind, data)
        return data["call"]

    async def silent(self, ws):
        while not await ws.receive_nothing(0.15):
            self.assertNotIn("call", await ws.receive_json_from())

    async def connect_call(self, agent, customer, user=None):
        await self.send(agent, type="start", conversation=self.chat[user or self.ann].pk)
        ringing = await self.get(agent, "ringing")
        call = (await self.get(customer, "incoming"))["id"]
        await self.send(customer, type="answer", id=call)
        accepted = await self.get(customer, "accepted")
        await self.get(customer, "taken")
        await self.get(agent, "answered")
        return ringing, accepted

    def status(self):
        return sorted(Call.objects.values_list("status", flat=True))

    def test_call_from_start_to_end(self):
        async def run(join):
            agent, ann, ben, other = await join(self.staff), await join(self.ann), await join(self.ben), await join(self.staff2)
            self.assertTrue(agent.ready["calls_enabled"])
            self.assertNotIn("calls_enabled", ann.ready)
            ringing, accepted = await self.connect_call(agent, ann)
            self.assertNotEqual(ringing["key"], accepted["key"])
            for side in (ringing, accepted):
                expires, _, _ = side["ice"][0]["username"].partition(":")
                self.assertTrue(3600 < int(expires) - time.time() < 7200)
            offer = {"type": "offer", "attempt": 1, "sdp": "v=0\r\na=candidate:1 1 udp 9 192.168.1.5 5 typ host\r\n"
                                             "a=candidate:2 1 udp 9 9.9.9.9 5 typ relay raddr 81.2.69.1 rport 77\r\n"}
            await self.send(agent, type="signal", id=ringing["id"], signal=offer)
            signal = (await self.get(ann, "signal"))["signal"]
            sdp = signal["sdp"]
            self.assertEqual(signal["attempt"], 1)
            self.assertNotIn("192.168.1.5", sdp)
            self.assertNotIn("81.2.69.1", sdp)
            self.assertIn("9.9.9.9", sdp)
            for bad in ({"candidate": "candidate:1 1 udp 9 192.168.1.5 5 typ host", "sdpMid": "0"},
                        {"type": "offer", "attempt": 1, "sdp": "x" * 30_000}, {"type": "offer", "attempt": "1", "sdp": "x"}, {"type": "other", "sdp": "x"}, "text", None):
                await self.send(ann, type="signal", id=ringing["id"], signal=bad)
            await self.silent(agent)
            # Outsiders can neither listen in, take part nor end it.
            for page in (ben, other):
                for kind in ("answer", "end", "decline", "signal", "resume", "connected"):
                    await self.send(page, type=kind, id=ringing["id"], signal=offer, key=ringing["key"])
            await self.silent(agent)
            await self.silent(ann)
            await self.send(ann, type="connected", id=ringing["id"])
            await self.send(ann, type="end", id=ringing["id"])
            for page in (agent, ann):
                self.assertEqual((await self.get(page, "ended"))["reason"], "ended")
        self.scenario(run)
        call = Call.objects.get()
        self.assertEqual(call.status, "ended")
        self.assertTrue(call.created <= call.answered_at <= call.connected_at <= call.ended_at)

    def test_customers_cannot_start_calls(self):
        async def run(join):
            ann = await join(self.ann)
            agent = await join(self.staff)
            await self.send(ann, type="start", conversation=self.chat[self.ann].pk)
            await self.silent(ann)
            await self.silent(agent)
        self.scenario(run)
        self.assertEqual(self.status(), [])

    def test_answering_in_two_tabs_has_one_winner(self):
        async def run(join):
            agent, tab1, tab2 = await join(self.staff), await join(self.ann), await join(self.ann)
            await self.send(agent, type="start", conversation=self.chat[self.ann].pk)
            call = (await self.get(agent, "ringing"))["id"]
            for tab in (tab1, tab2):
                await self.get(tab, "incoming")
            for tab in (tab1, tab2):
                await self.send(tab, type="answer", id=call)
            kinds = []
            for tab in (tab1, tab2):
                for _ in range(2):
                    while "call" not in (data := await tab.receive_json_from()):
                        pass
                    kinds.append(data["call"]["type"])
            self.assertEqual(sorted(kinds), ["accepted", "ended", "taken", "taken"])
            await self.get(agent, "answered")
            await self.silent(agent)
            # The tab that lost can't end or take over the call.
            loser = tab2 if kinds[0] == "accepted" or kinds[1] == "accepted" else tab1
            await self.send(loser, type="end", id=call)
            await self.send(loser, type="resume", id=call, key="guess")
            await self.silent(agent)
        self.scenario(run)

    def test_refusals_and_limit(self):
        async def run(join):
            async def refused(page, user, text):
                await self.send(page, type="start", conversation=self.chat[user].pk)
                self.assertIn(text, (await self.get(page, "refused"))["message"])
            agent, agent2, ann = await join(self.staff), await join(self.staff2), await join(self.ann)
            ben = await join(self.ben)
            await self.connect_call(agent, ann)
            await refused(agent, self.ben, "already on a call")
            await refused(agent2, self.ann, "customer is already")
            await sync_to_async(CallSettings(enabled=True, max_calls=1).save)()
            await refused(agent2, self.ben, "lines are busy")
            await sync_to_async(CallSettings(enabled=True, max_calls=2).save)()
            await self.connect_call(agent2, ben, self.ben)
            await sync_to_async(CallSettings(enabled=False).save)()
            agent3 = await join(self.staff)
            self.assertFalse(agent3.ready["calls_enabled"])
            await self.send(agent3, type="start", conversation=self.chat[self.ann].pk)
            self.assertIn("turned off", (await self.get(agent3, "refused"))["message"])
        self.scenario(run)

    def test_switching_off_ends_calls_and_hides_the_button(self):
        async def run(join):
            agent, ann = await join(self.staff), await join(self.ann)
            await self.connect_call(agent, ann)
            await sync_to_async(CallSettings(enabled=False).save)()
            await sync_to_async(self.calls.setting_changed)()
            while "calls_enabled" not in (data := await agent.receive_json_from()):
                pass
            self.assertIs(data["calls_enabled"], False)
            await self.get(agent, "ended")
            await self.get(ann, "ended")
            self.assertEqual(self.calls.CALLS, {})
        self.scenario(run)
        self.assertEqual(self.status(), ["ended"])

    def test_no_relay_means_no_calls(self):
        with override_settings(TURN_SECRET=""):
            self.assertFalse(self.calls.calls_enabled())

    def test_no_answer_decline_and_cancel(self):
        async def run(join):
            agent, ann = await join(self.staff), await join(self.ann)
            for action, reason in ((None, "missed"), ("decline", "rejected"), ("end", "cancelled")):
                with patch.object(self.calls, "RING_SECONDS", 0.1 if action is None else 30):
                    await self.send(agent, type="start", conversation=self.chat[self.ann].pk)
                    call = (await self.get(agent, "ringing"))["id"]
                    await self.get(ann, "incoming")
                    if action:
                        await self.send(ann if action == "decline" else agent, type=action, id=call)
                    for page in (agent, ann):
                        self.assertEqual((await self.get(page, "ended"))["reason"], reason)
        self.scenario(run)
        self.assertEqual(self.status(), ["cancelled", "missed", "rejected"])

    @override_settings(VAPID_PRIVATE_KEY="key")
    def test_offline_customer_gets_a_missed_call(self):
        async def run(join):
            agent = await join(self.staff)
            with patch.object(self.calls, "RING_SECONDS", 0.1):
                await self.send(agent, type="start", conversation=self.chat[self.ann].pk)
                await self.get(agent, "ringing")
                self.assertEqual((await self.get(agent, "ended"))["reason"], "missed")
            while not (data := await agent.receive_json_from(timeout=3)).get("message"):
                pass
            self.assertEqual(data["message"]["call"], {"status": "missed", "seconds": None})
            self.assertEqual(data["conversation"]["last"], "Missed audio call")
        self.scenario(run)
        pushes = [c.args[2] for c in self.background.call_args_list if c.args[1] == self.ann.pk]
        self.assertEqual([p["title"] for p in pushes], ["Support is calling you", "Missed call from Support"])
        self.assertEqual(pushes[0]["tag"], pushes[1]["tag"])

    def test_offline_customer_can_open_the_site_and_answer(self):
        async def run(join):
            agent = await join(self.staff)
            await self.send(agent, type="start", conversation=self.chat[self.ann].pk)
            call = (await self.get(agent, "ringing"))["id"]
            ann = await join(self.ann)
            self.assertEqual(ann.ready["incoming_call"]["id"], call)
            await self.send(ann, type="answer", id=call)
            await self.get(ann, "accepted")
            await self.get(agent, "answered")
        self.scenario(run)

    def test_finished_calls_stay_in_the_chat(self):
        async def run(join):
            agent, ann = await join(self.staff), await join(self.ann)
            _, accepted = await self.connect_call(agent, ann)
            await self.send(ann, type="connected", id=accepted["id"])
            await self.send(ann, type="end", id=accepted["id"])
            await self.get(ann, "ended")
            await self.send(agent, type="start", conversation=self.chat[self.ann].pk)
            while "call" not in (data := await ann.receive_json_from()):
                pass
            await self.send(ann, type="decline", id=data["call"]["id"])
            await self.get(ann, "ended")
        self.scenario(run)
        client, messages = APIClient(), f"/api/conversations/{self.chat[self.ann].pk}/messages/?limit=50"
        client.force_authenticate(self.ann)
        talked, declined = client.get(messages).data
        self.assertEqual(talked["text"], "Audio call (0:00)")
        self.assertEqual((talked["call"]["status"], talked["call"]["seconds"]), ("ended", 0))
        self.assertEqual((declined["call"]["status"], declined["call"]["seconds"]), ("rejected", None))
        found = client.get(f"/api/conversations/{self.chat[self.ann].pk}/media/?kind=calls").data
        self.assertEqual([m["id"] for m in found], [declined["id"], talked["id"]])
        client.force_authenticate(self.staff)
        self.assertEqual(client.patch(f"/api/messages/{talked['id']}/", {"text": "x"}, format="json").status_code, 403)
        client.force_authenticate(self.ben)
        self.assertEqual(client.get(messages).status_code, 404)

    def test_page_opened_while_ringing_rings_too(self):
        async def run(join):
            agent, ann = await join(self.staff), await join(self.ann)
            await self.send(agent, type="start", conversation=self.chat[self.ann].pk)
            call = (await self.get(agent, "ringing"))["id"]
            await self.get(ann, "incoming")
            late = await join(self.ann)
            self.assertEqual(late.ready["incoming_call"]["id"], call)
        self.scenario(run)

    def test_dropped_connection_may_return_and_otherwise_ends_the_call(self):
        async def run(join):
            agent, ann = await join(self.staff), await join(self.ann)
            _, accepted = await self.connect_call(agent, ann)
            await ann.disconnect()
            back = await join(self.ann)
            await self.send(back, type="resume", id=accepted["id"], key="wrong")
            await self.silent(back)
            await self.send(back, type="resume", id=accepted["id"], key=accepted["key"])
            self.assertTrue((await self.get(back, "resumed"))["active"])
            call = self.calls.CALLS[accepted["id"]]
            self.assertEqual(list(call.timers), ["limit"])
            with patch.object(self.calls, "RETURN_SECONDS", 0.1):
                await agent.disconnect()
                self.assertEqual((await self.get(back, "ended"))["reason"], "dropped")
        self.scenario(run)
        self.assertEqual(self.status(), ["dropped"])

    def test_restart_leaves_no_call_unfinished(self):
        Call.objects.create(conversation=self.chat[self.ben], status="active")

        async def run(join):
            agent, ann = await join(self.staff), await join(self.ann)
            await self.connect_call(agent, ann)
        self.scenario(run)
        self.assertEqual(self.status().count("failed"), 2) # the old one, and ours cut off by the test
        self.assertFalse(Call.objects.filter(status="active").exists())

    def test_admin_switch(self):
        boss = User.objects.create_superuser("boss", password="pw-For-test1")
        self.client.force_login(boss)
        with patch("chat.admin.setting_changed") as changed:
            page = self.client.get("/admin/chat/callsettings/1/change/")
            self.assertContains(page, "Audio calls on")
            self.client.post("/admin/chat/callsettings/1/change/", {"max_calls": 2})
        changed.assert_called_once()
        self.assertFalse(CallSettings.current().enabled)
        self.assertEqual(self.client.post("/admin/chat/callsettings/1/change/", {"max_calls": 9}).status_code, 200) # refused
        self.assertEqual(CallSettings.current().max_calls, 2)
        Call.objects.create(conversation=self.chat[self.ann], status="ended")
        self.assertContains(self.client.get("/admin/chat/call/"), "ann")
        self.client.force_login(self.staff)
        self.assertEqual(self.client.get("/admin/chat/callsettings/").status_code, 403)


class EditTests(TestCase):
    def setUp(self):
        from .models import Message
        cache.clear()
        self.ann, self.ben = User.objects.create_user("ann"), User.objects.create_user("ben")
        self.staff = User.objects.create_user("staff", is_staff=True)
        chat = Conversation.objects.create(customer=self.ann)
        self.hers = Message.objects.create(conversation=chat, sender=self.ann, text="hers")
        self.support = Message.objects.create(conversation=chat, sender=self.staff, text="support")

    def edit(self, user, message):
        client = APIClient()
        client.force_authenticate(user)
        return client.patch(f"/api/messages/{message.pk}/", {"text": "changed"}, format="json").status_code

    def test_each_side_edits_only_its_own_messages(self):
        self.assertEqual(self.edit(self.ann, self.hers), 200)
        self.assertEqual(self.edit(self.staff, self.support), 200)
        self.assertEqual(self.edit(self.ann, self.support), 403)
        self.assertEqual(self.edit(self.staff, self.hers), 403)
        self.assertEqual(self.edit(self.ben, self.hers), 404)

    def test_customers_have_15_minutes(self):
        from .models import Message
        Message.objects.update(created=timezone.now() - timedelta(minutes=16))
        self.assertEqual(self.edit(self.ann, self.hers), 400)
        self.assertEqual(self.edit(self.staff, self.support), 200)


class CashoutTests(TestCase):
    def setUp(self):
        media = tempfile.TemporaryDirectory()
        self.addCleanup(media.cleanup)
        settings_ = override_settings(MEDIA_ROOT=media.name)
        settings_.enable()
        self.addCleanup(settings_.disable)
        self.media = media.name
        self.client.force_login(User.objects.create_superuser("boss", password="pw"))

    def photo(self):
        out, exif = io.BytesIO(), Image.Exif()
        exif[0x010E] = "secret place"
        Image.new("RGB", (30, 20), "red").save(out, "JPEG", exif=exif)
        return SimpleUploadedFile("../../me.jpg", out.getvalue())

    def save(self, url="add/", **data):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(f"/admin/chat/cashout/{url}", {
                "name": "Maria G.", "amount": "120", "paid_on": "2026-12-30", **data})

    def files(self):
        folder = os.path.join(self.media, "branding/cashouts")
        return os.listdir(folder) if os.path.isdir(folder) else []

    def test_only_confirmed_cashouts_are_public(self):
        self.assertEqual(APIClient().get("/api/cashouts/").data, [])
        self.save()
        self.save(name="Ben K.", confirmed="on")
        self.assertEqual([(c["name"], c["amount"]) for c in APIClient().get("/api/cashouts/").data], [("Ben K.", "120.00")])

    def test_photo_is_cleaned_replaced_and_removed(self):
        from .models import Cashout
        self.save(confirmed="on", photo=self.photo())
        name, = self.files()
        self.assertRegex(name, r"^[0-9a-f]{32}\.jpg$")
        with open(os.path.join(self.media, "branding/cashouts", name), "rb") as f:
            self.assertNotIn(b"secret place", f.read())
        url = f"{Cashout.objects.get().pk}/change/"
        self.save(url, confirmed="on")
        self.assertEqual(self.files(), [name]) # kept when nothing new is chosen
        self.save(url, confirmed="on", photo=self.photo())
        replaced, = self.files()
        self.assertNotEqual(replaced, name)
        with self.captureOnCommitCallbacks(execute=True):
            Cashout.objects.all().delete()
        self.assertEqual(self.files(), [])

    def test_bad_photo_is_refused(self):
        self.assertContains(self.save(photo=SimpleUploadedFile("a.jpg", b"<svg>")), "Upload a valid image")


@override_settings(VAPID_PRIVATE_KEY="")
class SupportToolTests(TestCase):
    def setUp(self):
        from .models import AwaySettings, Message
        cache.clear()
        self.Away, self.Message = AwaySettings, Message
        self.boss = User.objects.create_superuser("boss", password="pw")
        self.ann = User.objects.create_user("ann")
        self.chat = Conversation.objects.create(customer=self.ann)
        online = patch("chat.consumers.ONLINE_ADMINS", set())
        self.online = online.start()
        self.addCleanup(online.stop)

    def as_user(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def write(self, user=None):
        response = self.as_user(user or self.ann).post(f"/api/conversations/{self.chat.pk}/messages/", {"text": "hi"}, format="json")
        self.assertEqual(response.status_code, 201)

    def away(self):
        return self.Message.objects.filter(automatic=True).count()

    def test_one_away_reply_and_the_customer_still_counts_as_waiting(self):
        self.write()
        self.write()
        self.assertEqual(self.away(), 1)
        listed = self.as_user(self.boss).get("/api/conversations/").data[0]
        self.assertEqual((listed["last"], listed["last_from_admin"]), ("hi", False))
        shown = self.as_user(self.ann).get(f"/api/conversations/{self.chat.pk}/messages/").data
        self.assertEqual([(m["automatic"], m["from_admin"]) for m in shown], [(False, False), (True, True), (False, False)])
        self.Message.objects.update(created=timezone.now() - timedelta(hours=7))
        self.write()
        self.assertEqual(self.away(), 2)

    def test_no_away_reply_when_not_needed(self):
        self.write(self.boss)
        self.online.add(self.boss.pk)
        self.write()
        self.online.clear()
        self.Away(enabled=False).save()
        self.write()
        self.assertEqual(self.away(), 0)

    def test_automatic_reply_greets_by_name_while_support_is_online(self):
        self.online.add(self.boss.pk)
        self.write()
        self.assertTrue(self.Message.objects.get(automatic=True).text.startswith("Hi ann!"))
        self.Message.objects.update(created=timezone.now() - timedelta(hours=7))
        self.write(self.boss)
        self.write()
        self.assertEqual(self.away(), 1) # support is already in the conversation

    def test_a_failing_away_reply_does_not_lose_the_message(self):
        with patch("chat.replies.AwaySettings.current", side_effect=RuntimeError):
            self.write()
        self.assertEqual(self.Message.objects.count(), 1)

    def test_quick_replies_are_for_support(self):
        self.assertEqual(self.as_user(self.ann).get("/api/quick-replies/").status_code, 403)
        self.assertEqual(self.as_user(self.boss).get("/api/quick-replies/").data[0]["title"], "Greeting")

    def test_rules_are_public_and_edited_in_the_admin(self):
        from .models import PlatformRule
        rules = APIClient().get("/api/rules/").data
        self.assertEqual([r["title"] for r in rules][:2], ["Minimum Cashout Rule", "Maximum Cashout Rule"])
        self.assertEqual([r["summary"] for r in rules][:2],
                         ["Minimum cashout is 3x your deposit amount", "Maximum cashout is 10x your deposit amount"])
        self.client.force_login(self.boss)
        self.client.post(f"/admin/chat/platformrule/{rules[0]['id']}/change/",
                         {"title": "New", "summary": "5x", "position": 9, "shown": "on"})
        PlatformRule.objects.filter(pk=rules[1]["id"]).update(shown=False)
        self.assertEqual([r["title"] for r in APIClient().get("/api/rules/").data][-1], "New")
        self.assertEqual(len(APIClient().get("/api/rules/").data), 3)
        for page in ("quickreply", "awaysettings"):
            self.assertEqual(self.client.get(f"/admin/chat/{page}/add/").status_code, 200)
