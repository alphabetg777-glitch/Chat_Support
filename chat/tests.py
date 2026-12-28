from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth.models import User
from django.utils import timezone

from .models import EmailOTP
from .views import send_otp
from django.test import TestCase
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
        self.assertTrue(args[2].startswith("Chat Support <"))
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


class FavoriteGameTests(TestCase):
    def setUp(self):
        self.customer = User.objects.create_user("customer", password="pw")
        self.other_customer = User.objects.create_user("other-customer", password="pw")
        self.staff = User.objects.create_user("staff", password="pw", is_staff=True)
        self.client = APIClient()
        self.url = "/api/favorite-games/juwa/"

    def test_endpoints_require_auth(self):
        self.assertIn(self.client.get("/api/favorite-games/").status_code, (401, 403))
        self.assertIn(self.client.put(self.url).status_code, (401, 403))
        self.assertIn(self.client.delete(self.url).status_code, (401, 403))

    def test_favorites_are_per_customer_and_idempotent(self):
        from .models import FavoriteGame
        self.client.force_authenticate(self.customer)
        self.assertEqual(self.client.get("/api/favorite-games/").data, [])
        self.assertEqual(self.client.put(self.url).data, {"game_key": "juwa", "is_favorite": True})
        self.client.put(self.url)
        self.assertEqual(FavoriteGame.objects.filter(user=self.customer).count(), 1)

        self.client.force_authenticate(self.other_customer)
        self.assertEqual(self.client.get("/api/favorite-games/").data, [])
        self.client.put(self.url)
        self.assertEqual(FavoriteGame.objects.count(), 2)

        self.client.force_authenticate(self.customer)
        self.assertEqual(self.client.delete(self.url).data, {"game_key": "juwa", "is_favorite": False})
        self.client.delete(self.url)
        self.assertEqual(FavoriteGame.objects.filter(user=self.customer).count(), 0)
        self.assertEqual(FavoriteGame.objects.filter(user=self.other_customer).count(), 1)

    def test_unknown_game_and_staff_rejected(self):
        self.client.force_authenticate(self.customer)
        self.assertEqual(self.client.put("/api/favorite-games/not-a-game/").status_code, 404)
        self.client.force_authenticate(self.staff)
        self.assertEqual(self.client.get("/api/favorite-games/").status_code, 403)
        self.assertEqual(self.client.put(self.url).status_code, 403)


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
