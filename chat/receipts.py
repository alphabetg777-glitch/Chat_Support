"""What the live connection tells us: receipts, typing and when customers were online."""
import logging
import time

from django.db import DatabaseError
from django.db.models.functions import Coalesce
from django.utils import timezone

from .models import Conversation, CustomerPresence, Message

logger = logging.getLogger(__name__)


def valid_id(value):
    return isinstance(value, int) and not isinstance(value, bool) and 0 < value < 2 ** 63


def mark_received(customer_id, conversation_id, up_to, seen):
    """Record that a customer got (or saw) support's messages up to an id, in
    their own conversation only. Returns the time if anything changed."""
    now = timezone.now()
    messages = Message.objects.filter(
        conversation_id=conversation_id, conversation__customer_id=customer_id,
        sender__is_staff=True, id__lte=up_to)
    if seen:
        changed = messages.filter(seen_at=None).update(seen_at=now, delivered_at=Coalesce("delivered_at", now))
    else:
        changed = messages.filter(delivered_at=None).update(delivered_at=now)
    return now if changed else None


def customer_of(conversation_id):
    return Conversation.objects.filter(pk=conversation_id).values_list("customer_id", flat=True).first()


def record_last_seen(customer_id):
    """Returns the time. Never raises: it must not get in the way of connecting
    or disconnecting, and the account may just have been deleted."""
    now = timezone.now()
    try:
        CustomerPresence.objects.update_or_create(user_id=customer_id, defaults={"last_seen": now})
    except DatabaseError:
        logger.warning("Could not record when customer %s was last online", customer_id)
    return now


class EventLimit:
    """Allows `count` events per `seconds`; the rest should be ignored."""

    def __init__(self, count, seconds):
        self.count, self.seconds = count, seconds
        self.started, self.used = 0, 0

    def allow(self):
        now = time.monotonic()
        if now - self.started >= self.seconds:
            self.started, self.used = now, 0
        self.used += 1
        return self.used <= self.count
