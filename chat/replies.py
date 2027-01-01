"""Saved answers for support, and the automatic reply to customers who are waiting."""
import logging
from datetime import timedelta

from django.contrib.auth.models import User
from django.db import transaction
from django.utils import timezone
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAdminUser
from rest_framework.response import Response

from .models import AwaySettings, Conversation, Message, QuickReply

logger = logging.getLogger(__name__)

AWAY_REPEAT = timedelta(hours=6) # at most one automatic reply per conversation in this time


@api_view(["GET"])
@permission_classes([IsAdminUser])
def quick_replies(request):
    return Response(list(QuickReply.objects.values("id", "title", "text")))


def send_away_reply(chat):
    """After a customer's message. Never lets a problem here fail that message."""
    from .consumers import ONLINE_ADMINS
    from .views import broadcast_safely
    try:
        recent = timezone.now() - AWAY_REPEAT
        if ONLINE_ADMINS and chat.messages.filter(sender__is_staff=True, automatic=False, created__gt=recent).exists():
            return # support is already talking to this customer
        away = AwaySettings.current()
        # Messages need a sender. Customers never see which account it is.
        sender = User.objects.filter(is_superuser=True, is_staff=True, is_active=True).order_by("pk").first()
        if not away.enabled or not away.text.strip() or not sender:
            return
        with transaction.atomic():
            Conversation.objects.select_for_update().get(pk=chat.pk) # two messages at once get one reply
            if chat.messages.filter(automatic=True, created__gt=recent).exists():
                return
            text = away.text.strip().replace("{name}", chat.customer.username)
            message = Message.objects.create(conversation=chat, sender=sender, text=text, automatic=True)
        broadcast_safely(chat, message)
    except Exception:
        logger.exception("Could not send the away reply to conversation %s", chat.pk)
