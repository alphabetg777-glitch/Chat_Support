"""Reactions, pinned messages and saved messages."""
import asyncio
import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.decorators import api_view, throttle_classes
from rest_framework.response import Response

from .auth import ActionThrottle
from .models import Conversation, Message, Reaction, SavedMessage
from .views import broadcast_data, for_viewer, message_data, reactions_data, visible_messages

logger = logging.getLogger(__name__)

EMOJIS = ("👍", "❤️", "😂", "🔥", "😮", "😢", "🙏") # keep in step with MessageActions.jsx
MAX_PINNED = 3
SAVED_PAGE_SIZE = 50


@api_view(["PUT", "DELETE"])
@throttle_classes([ActionThrottle])
def reaction(request, pk):
    message = get_object_or_404(visible_messages(request.user).select_related("conversation"), pk=pk)
    if request.method == "PUT":
        emoji = request.data.get("emoji")
        if emoji not in EMOJIS:
            return Response({"error": "That reaction isn't available."}, status=400)
        Reaction.objects.update_or_create(message=message, user=request.user, defaults={"emoji": emoji})
    else:
        Reaction.objects.filter(message=message, user=request.user).delete()

    # Read once, then word it for each side: customers don't get agents' ids.
    message = Message.objects.select_related("conversation").prefetch_related("reactions").filter(pk=pk).first()
    if not message: # deleted meanwhile
        return Response(status=404)
    events = {staff: {"conversation": message.conversation_id, "message": message.pk,
                      "reactions": reactions_data(message, staff)} for staff in (True, False)}
    groups = {"admins": events[True], f"user_{message.conversation.customer_id}": events[False]}

    async def send():
        layer = get_channel_layer()
        await asyncio.gather(*(layer.group_send(group, {"type": "chat.update", "data": {"reaction": event}})
                               for group, event in groups.items()))
    try:
        async_to_sync(send)()
    except Exception:
        logger.exception("Failed to broadcast a reaction to message %s", pk)
    return Response(events[request.user.is_staff])


@api_view(["PUT", "DELETE"])
@throttle_classes([ActionThrottle])
def pin(request, pk):
    """Pins are shared: either side can add or remove any of them."""
    message = get_object_or_404(visible_messages(request.user).select_related("conversation"), pk=pk)
    chat = message.conversation
    on = request.method == "PUT"
    with transaction.atomic():
        # One pin change at a time per conversation, so two people can't pass the limit.
        Conversation.objects.select_for_update().get(pk=chat.pk)
        already = Message.objects.filter(pk=pk, pinned_at__isnull=False).exists()
        if on and not already and chat.messages.filter(pinned_at__isnull=False).count() >= MAX_PINNED:
            return Response({"error": f"Only {MAX_PINNED} messages can be pinned. Unpin one first."}, status=400)
        if on != already:
            Message.objects.filter(pk=pk).update(pinned_at=timezone.now() if on else None)
    event = {"conversation": chat.pk, "message": message.pk, "pinned": on}
    if on != already:
        try:
            broadcast_data(chat, {"pin": event})
        except Exception:
            logger.exception("Failed to broadcast a pin change for message %s", pk)
    return Response(event)


@api_view(["GET"])
@throttle_classes([ActionThrottle])
def pinned(request, pk):
    """Newest pin first."""
    chats = Conversation.objects.all() if request.user.is_staff else Conversation.objects.filter(customer=request.user)
    chat = get_object_or_404(chats, pk=pk)
    found = visible_messages(request.user).filter(conversation=chat, pinned_at__isnull=False)
    return Response([message_data(m, request.user) for m in for_viewer(found, request.user).order_by("-pinned_at")])


@api_view(["PUT", "DELETE"])
@throttle_classes([ActionThrottle])
def save(request, pk):
    """Private: nobody else is told."""
    message = get_object_or_404(visible_messages(request.user), pk=pk)
    if request.method == "PUT":
        SavedMessage.objects.get_or_create(user=request.user, message=message)
    else:
        SavedMessage.objects.filter(user=request.user, message=message).delete()
    return Response({"conversation": message.conversation_id, "message": message.pk, "saved": request.method == "PUT"})


@api_view(["GET"])
@throttle_classes([ActionThrottle])
def saved(request):
    """Most recently saved first; ?before=<saved_id> for the next page."""
    saves = SavedMessage.objects.filter(user=request.user, message__in=visible_messages(request.user))
    before = request.query_params.get("before", "")
    if before:
        if not (before.isascii() and before.isdigit() and len(before) < 19):
            return Response({"error": "before must be a number."}, status=400)
        saves = saves.filter(pk__lt=int(before))
    page = list(saves.order_by("-id")[:SAVED_PAGE_SIZE])
    messages = {m.pk: m for m in for_viewer(Message.objects.filter(pk__in=[s.message_id for s in page]), request.user)
                .select_related("conversation__customer")}
    return Response([{"saved_id": s.pk, "customer": messages[s.message_id].conversation.customer.username,
                      "message": message_data(messages[s.message_id], request.user)}
                     for s in page if s.message_id in messages])
