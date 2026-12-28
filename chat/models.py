from django.db import models
from django.conf import settings
from django.utils import timezone

# Create your models here.
class Conversation(models.Model):
    customer = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    is_open = models.BooleanField(default=True)
    updated = models.DateTimeField(default=timezone.now)
    
    class Meta:
        ordering = ["-updated"]
    
class Message(models.Model):
    conversation = models.ForeignKey(Conversation, on_delete=models.CASCADE, related_name="messages")
    sender = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    text = models.TextField(max_length=2000, blank=True)
    image = models.ImageField(upload_to="chat_images/", blank=True)
    edited = models.BooleanField(default=False)
    created = models.DateTimeField(auto_now_add=True, db_index=True)
    
    class Meta:
        ordering = ["id"]


class CompanyConfig(models.Model):
    """Singleton row — company name shown across the UI, editable via the admin."""
    company_name = models.CharField(max_length=120, default="Chat Support")

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)

    def __str__(self):
        return "Company branding"


class FavoriteCustomer(models.Model):
    customer = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
                                    related_name="shared_favorite")


class FavoriteGame(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
                             related_name="favorite_games")
    game_key = models.CharField(max_length=50)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["user", "game_key"], name="unique_favorite_game"),
        ]
        ordering = ["game_key"]


class PushSubscription(models.Model):
    """Web Push subscription registered by a browser/device for a user."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="push_subscriptions")
    endpoint = models.TextField(unique=True)
    p256dh = models.CharField(max_length=255)
    auth = models.CharField(max_length=255)
    created = models.DateTimeField(auto_now_add=True)


class EmailOTP(models.Model):
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="email_otp")
    code_hash = models.CharField(max_length=64)
    created = models.DateTimeField(auto_now=True)
    attempts = models.PositiveSmallIntegerField(default=0)


class MailConfig(models.Model):
    """Singleton row — edit SMTP settings at runtime via the Django admin."""
    smtp_host = models.CharField(max_length=255, blank=True)
    smtp_port = models.PositiveIntegerField(default=587)
    smtp_user = models.CharField(max_length=255, blank=True)
    smtp_password = models.CharField(max_length=255, blank=True)
    use_tls = models.BooleanField(default=True)
    from_email = models.EmailField(blank=True)

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)

    def __str__(self):
        return "Mail configuration"

    class Meta:
        verbose_name_plural = "Mail configuration"
