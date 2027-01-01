import uuid

from django.db import models
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.utils import timezone

from .files import ChatFileStorage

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
    image = models.ImageField(upload_to="chat_images/", storage=ChatFileStorage(), blank=True)
    # A document, or a voice note if audio_seconds is set. A message has at most
    # one attachment, image included.
    file = models.FileField(upload_to="chat_files/", storage=ChatFileStorage(), blank=True)
    file_name = models.CharField(max_length=120, blank=True) # as the sender named it, for show only
    file_size = models.PositiveIntegerField(default=0)
    audio_seconds = models.PositiveSmallIntegerField(null=True, blank=True)
    edited = models.BooleanField(default=False)
    hidden_for = models.ManyToManyField(settings.AUTH_USER_MODEL, blank=True,
                                        related_name="hidden_messages")
    created = models.DateTimeField(auto_now_add=True, db_index=True)
    # Chosen by the sending client, so a retried send never creates a duplicate.
    client_id = models.UUIDField(null=True, blank=True, editable=False)
    # When the customer got and saw a message from support. Never set on customers'
    # messages: customers must not learn whether support has read them.
    delivered_at = models.DateTimeField(null=True, blank=True, editable=False)
    seen_at = models.DateTimeField(null=True, blank=True, editable=False)
    reply_to = models.ForeignKey("self", on_delete=models.SET_NULL, null=True, blank=True, related_name="replies")
    is_reply = models.BooleanField(default=False) # still true after the original is deleted
    pinned_at = models.DateTimeField(null=True, blank=True, editable=False)
    automatic = models.BooleanField(default=False, editable=False) # the away reply
    # Set on the entry a finished call leaves in the chat; `text` then describes it.
    call = models.OneToOneField("Call", on_delete=models.CASCADE, null=True, blank=True, editable=False)

    class Meta:
        ordering = ["id"]
        indexes = [models.Index(fields=["conversation", "-id"], name="message_conv_latest")]
        constraints = [models.UniqueConstraint(fields=["sender", "client_id"],
                                               name="unique_message_client_id")]


class Reaction(models.Model):
    message = models.ForeignKey(Message, on_delete=models.CASCADE, related_name="reactions")
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    emoji = models.CharField(max_length=8)
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        constraints = [models.UniqueConstraint(fields=["message", "user"], name="one_reaction_per_user")]


class SavedMessage(models.Model):
    """A private bookmark. Goes away with the message, like everything after 30 days."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="saved_messages")
    message = models.ForeignKey(Message, on_delete=models.CASCADE, related_name="saves")
    created = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "message"], name="saved_once_per_user")]


class CustomerPresence(models.Model):
    """When a customer was last online, for support. Support's own times are
    not recorded."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="presence")
    last_seen = models.DateTimeField()


class UserPreference(models.Model):
    """Choices must match preferences.js. New ones may be added there and here."""
    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="preference")
    wallpaper = models.CharField(max_length=10, default="plain",
                                 choices=[(v, v) for v in ("plain", "dots", "lines", "glow")])
    accent = models.CharField(max_length=10, default="gold",
                              choices=[(v, v) for v in ("gold", "emerald", "sky", "rose")])
    sound = models.CharField(max_length=10, default="off", choices=[(v, v) for v in ("off", "soft", "ding")])


class CallSettings(models.Model):
    """Singleton row: the on/off switch for audio calls, in the Django admin."""
    enabled = models.BooleanField("audio calls on", default=False,
        help_text="Lets support call customers. Turning this off also ends calls in progress.")
    max_calls = models.PositiveSmallIntegerField("calls at the same time", default=2,
        validators=[MinValueValidator(1), MaxValueValidator(5)],
        help_text="Calls share the chat server, so keep this low.")

    @classmethod
    def current(cls):
        return cls.objects.first() or cls()

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)

    def __str__(self):
        return "Audio calls"

    class Meta:
        verbose_name_plural = "Audio call settings"


class Call(models.Model):
    """A record of each call. The live state is in calls.py."""
    RINGING, ACTIVE, ENDED, MISSED = "ringing", "active", "ended", "missed"
    REJECTED, CANCELLED, FAILED, DROPPED = "rejected", "cancelled", "failed", "dropped"
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    conversation = models.ForeignKey(Conversation, on_delete=models.CASCADE, related_name="calls")
    started_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, related_name="+")
    status = models.CharField(max_length=10, default=RINGING, choices=[(s, s.capitalize()) for s in (
        RINGING, ACTIVE, ENDED, MISSED, REJECTED, CANCELLED, FAILED, DROPPED)])
    created = models.DateTimeField(auto_now_add=True, db_index=True)
    answered_at = models.DateTimeField(null=True)
    connected_at = models.DateTimeField(null=True) # sound first got through
    ended_at = models.DateTimeField(null=True)

    class Meta:
        ordering = ["-created"]

    @property
    def seconds(self):
        """How long they could talk; None if they never could."""
        if self.connected_at and self.ended_at:
            return max(0, int((self.ended_at - self.connected_at).total_seconds()))

    def __str__(self):
        if self.seconds is not None:
            return f"Audio call ({self.seconds // 60}:{self.seconds % 60:02})"
        if self.status in (self.MISSED, self.CANCELLED):
            return "Missed audio call"
        if self.status == self.REJECTED:
            return "Declined audio call"
        return "Audio call didn't connect"


class Cashout(models.Model):
    """A real payout for the landing page, added in the Django admin."""
    name = models.CharField("customer name", max_length=60,
        help_text="Everyone can see this. Use a first name and initial, such as “Maria G.”")
    amount = models.DecimalField("amount in dollars", max_digits=9, decimal_places=2, validators=[MinValueValidator(1)])
    game = models.CharField(max_length=60, blank=True)
    method = models.CharField("paid by", max_length=40, blank=True, help_text="For example: Cash App")
    paid_on = models.DateField("date paid", default=timezone.localdate)
    # Under branding/, the one folder Nginx serves to the public.
    photo = models.ImageField(upload_to="branding/cashouts/", blank=True,
        help_text="Optional photo of the payment. Everyone can see it: hide account numbers, emails and phone numbers first.")
    confirmed = models.BooleanField("real payout, and the customer agreed to show it", default=False,
        help_text="Only ticked cashouts appear on the site.")

    class Meta:
        ordering = ["-paid_on", "-id"]

    def __str__(self):
        return f"{self.name}: ${self.amount}"


class PlatformRule(models.Model):
    """One card in the rules section of the landing page."""
    icon = models.CharField(max_length=8, blank=True, help_text="One emoji")
    title = models.CharField(max_length=80)
    summary = models.CharField(max_length=160, help_text="Always visible, under the title.")
    details = models.TextField(max_length=1000, blank=True, help_text="Shown when the card is opened. Keep the amounts the same as in the summary.")
    position = models.PositiveSmallIntegerField(default=0, help_text="Lower numbers come first.")
    shown = models.BooleanField("show on the site", default=True)

    class Meta:
        ordering = ["position", "id"]

    def __str__(self):
        return self.title


class QuickReply(models.Model):
    """A saved answer support can put in the message box."""
    title = models.CharField(max_length=60, help_text="Only support sees this.")
    text = models.TextField(max_length=2000)
    position = models.PositiveSmallIntegerField(default=0, help_text="Lower numbers come first.")

    class Meta:
        ordering = ["position", "id"]
        verbose_name_plural = "quick replies"

    def __str__(self):
        return self.title


class AwaySettings(models.Model):
    """Singleton row: the automatic reply to a customer support has not answered yet."""
    enabled = models.BooleanField("automatic reply on", default=True,
        help_text="Sent at once when a customer writes, at most every 6 hours per customer. Not sent while support is online and has written in that chat in the last 6 hours.")
    text = models.TextField("message", max_length=2000, help_text="{name} becomes the customer's username.",
        default="Hi {name}! 👋 Thanks for your message. Our support team will be with you soon. Feel free to share any details here in the meantime.")

    @classmethod
    def current(cls):
        return cls.objects.first() or cls()

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)

    def __str__(self):
        return "Automatic reply"

    class Meta:
        verbose_name_plural = "Automatic reply"


class CompanyConfig(models.Model):
    """Singleton row — company name and logo shown across the UI, editable via the admin."""
    company_name = models.CharField(max_length=120, default="Alphabet-777")
    logo = models.ImageField(upload_to="branding/", blank=True)

    def save(self, *args, **kwargs):
        self.pk = 1
        super().save(*args, **kwargs)

    def __str__(self):
        return "Company branding"


class FavoriteCustomer(models.Model):
    customer = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE,
                                    related_name="shared_favorite")



class PushSubscription(models.Model):
    """Web Push subscription registered by a browser/device for a user."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="push_subscriptions")
    endpoint = models.TextField(unique=True)
    p256dh = models.CharField(max_length=255)
    auth = models.CharField(max_length=255)
    created = models.DateTimeField(auto_now_add=True)


class LoginSession(models.Model):
    """One sign-in on one device. See chat/auth.py."""
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="login_sessions")
    token_hash = models.CharField(max_length=64, unique=True)
    password_tag = models.CharField(max_length=128)
    created = models.DateTimeField(default=timezone.now)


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
