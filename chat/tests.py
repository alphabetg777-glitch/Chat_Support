from django.contrib.auth.models import User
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
