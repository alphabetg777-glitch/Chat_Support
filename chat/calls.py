"""Audio calls between one agent and one customer.

Only the connection messages pass through here; the sound goes through the relay
(TURN) server. Calls in progress are kept in memory, like presence, so there must
be one server process. The database keeps a record for the admin.
"""
import asyncio
import base64
import hashlib
import hmac
import logging
import re
import secrets
import time
import uuid

from asgiref.sync import async_to_sync
from channels.db import database_sync_to_async
from channels.layers import get_channel_layer
from django.conf import settings
from django.db import DatabaseError, transaction
from django.utils import timezone

from .models import Call, CallSettings, Message
from .receipts import customer_of, valid_id

logger = logging.getLogger(__name__)

RING_SECONDS = 45
RETURN_SECONDS = 15        # to come back after losing the connection
MAX_CALL_SECONDS = 60 * 60
CREDENTIAL_SECONDS = MAX_CALL_SECONDS + 10 * 60 # the relay checks them during the call too
MAX_SDP = 20_000
MAX_CANDIDATE = 1_000

CALLS = {} # call id -> LiveCall


class LiveCall:
    def __init__(self, conversation, customer, agent, agent_channel):
        self.id = str(uuid.uuid4())
        self.conversation, self.customer, self.agent = conversation, customer, agent
        self.active = False
        # Side -> its browser connection, and a secret only that browser knows,
        # so another tab of the same person can't take over the call.
        self.channels = {"agent": agent_channel, "customer": None}
        self.keys = {"agent": secrets.token_urlsafe(16), "customer": secrets.token_urlsafe(16)}
        self.timers = {}

    def side_of(self, channel):
        return next((side for side, c in self.channels.items() if c == channel), None)

    def other(self, side):
        return self.channels["customer" if side == "agent" else "agent"]

    def after(self, name, seconds, status):
        """Finish the call with this status unless cancelled first."""
        self.cancel(name)

        async def wait():
            await asyncio.sleep(seconds)
            self.timers.pop(name, None) # so finish() doesn't cancel this very task
            await finish(self, status)
        self.timers[name] = asyncio.create_task(wait())

    def cancel(self, name):
        if timer := self.timers.pop(name, None):
            timer.cancel()


# ---- settings and relay access ----

def calls_enabled():
    """Switched on in the Django admin, and a relay is set up."""
    return bool(settings.TURN_SECRET and settings.TURN_URLS) and CallSettings.current().enabled


def setting_changed():
    """Tells open support pages. Turning calls off also ends the ones in progress."""
    try:
        async_to_sync(get_channel_layer().group_send)("admins", {"type": "call.setting", "enabled": calls_enabled()})
    except Exception:
        logger.exception("Could not announce the call setting")


def relay_access(call, side):
    """A relay password that stops working by itself (coturn's use-auth-secret)."""
    username = f"{int(time.time()) + CREDENTIAL_SECONDS}:{call.id[:8]}{side[0]}"
    digest = hmac.new(settings.TURN_SECRET.encode(), username.encode(), hashlib.sha1).digest()
    return [{"urls": settings.TURN_URLS, "username": username, "credential": base64.b64encode(digest).decode()}]


# ---- database record ----

def _start_info(conversation):
    return calls_enabled(), CallSettings.current().max_calls, customer_of(conversation)


def _record_start(call):
    if not CALLS.keys() - {call.id}: # anything unfinished was cut off by a restart
        Call.objects.filter(status__in=(Call.RINGING, Call.ACTIVE)).update(status=Call.FAILED, ended_at=timezone.now())
    Call.objects.create(pk=call.id, conversation_id=call.conversation, started_by_id=call.agent)


def _update(call_id, **changes):
    try:
        Call.objects.filter(pk=call_id).update(**changes)
    except DatabaseError: # never let the record get in the way of the call
        logger.exception("Could not update call %s", call_id)


def _finish_record(call_id, status):
    """Closes the record and leaves an entry in the chat."""
    from . import views
    _update(call_id, status=status, ended_at=timezone.now())
    try:
        call = Call.objects.select_related("conversation__customer", "started_by").filter(pk=call_id).first()
        if not call or not call.started_by: # deleted meanwhile
            return
        chat = call.conversation
        with transaction.atomic():
            message = Message.objects.create(conversation=chat, sender=call.started_by, text=str(call), call=call)
            chat.updated = message.created
            chat.save(update_fields=["updated"])
    except DatabaseError:
        logger.exception("Could not add call %s to the chat", call_id)
        return
    views.broadcast_safely(chat, message, is_new=True)
    if status in (Call.MISSED, Call.CANCELLED):
        push_call(chat.customer_id, chat.pk, call_id, missed=True)


def push_call(customer, conversation, call_id, missed=False):
    """For a customer who may not have the site open. The missed call
    notification takes the place of the ringing one."""
    from . import views
    from .consumers import VIEWING
    if settings.VAPID_PRIVATE_KEY and VIEWING.get(customer) != conversation:
        views.run_in_background(views.push_to, customer, {
            "title": "Missed call from Support" if missed else "Support is calling you",
            "body": "Tap to open your chat." if missed else "Tap to open your chat and answer.",
            "url": f"/?conv={conversation}", "tag": f"call-{call_id}",
        })


# ---- sending ----

async def _to(channel, **data):
    if channel:
        await get_channel_layer().send(channel, {"type": "chat.update", "data": {"call": data}})


async def _to_customer(call, **data):
    """Every open tab of the customer."""
    await get_channel_layer().group_send(f"user_{call.customer}", {"type": "chat.update", "data": {"call": data}})


async def finish(call, status):
    if CALLS.pop(call.id, None) is None:
        return # the other side was first
    for name in list(call.timers):
        call.cancel(name)
    await _to(call.channels["agent"], type="ended", id=call.id, reason=status)
    await _to_customer(call, type="ended", id=call.id, reason=status)
    await database_sync_to_async(_finish_record)(call.id, status)


# ---- connection messages: cleaned, so neither side learns the other's address ----

def _clean_candidate(line):
    if " typ relay" not in line:
        return None
    return re.sub(r" raddr \S+ rport \d+", " raddr 0.0.0.0 rport 9", line)


def clean_signal(data):
    """The parts of a connection message we pass on, or None to ignore it."""
    if not isinstance(data, dict):
        return None
    if data.get("restart") is True:
        return {"restart": True}
    sdp, attempt = data.get("sdp"), data.get("attempt")
    if data.get("type") in ("offer", "answer") and valid_id(attempt) and isinstance(sdp, str) and len(sdp) <= MAX_SDP:
        lines = [_clean_candidate(line) if line.startswith("a=candidate:") else line for line in sdp.split("\r\n")]
        return {"type": data["type"], "attempt": attempt, "sdp": "\r\n".join(line for line in lines if line is not None)}
    candidate, mid, index = data.get("candidate"), data.get("sdpMid"), data.get("sdpMLineIndex")
    if (isinstance(candidate, str) and len(candidate) <= MAX_CANDIDATE and (candidate := _clean_candidate(candidate))
            and (mid is None or isinstance(mid, str) and len(mid) <= 32)
            and (index is None or isinstance(index, int) and 0 <= index < 16)):
        return {"candidate": candidate, "sdpMid": mid, "sdpMLineIndex": index}
    return None


# ---- what a browser can ask for ----

async def handle(consumer, data):
    if not isinstance(data, dict) or not consumer.call_limit.allow():
        return
    kind, user, channel = data.get("type"), consumer.user, consumer.channel_name
    if kind == "start":
        return await _start(user, channel, data.get("conversation"))

    call = CALLS.get(data.get("id")) if isinstance(data.get("id"), str) else None
    if not call or user.id not in (call.agent, call.customer):
        if kind in ("answer", "resume"):
            await _to(channel, type="ended", id=data.get("id"), reason="gone")
        return
    if kind == "answer":
        return await _answer(call, user, channel)
    if kind == "decline":
        if user.id == call.customer and not call.active:
            await finish(call, Call.REJECTED)
        return
    if kind == "resume":
        return await _resume(call, user, channel, data.get("key"))

    side = call.side_of(channel)
    if not side:
        return # another tab of someone in the call
    if kind == "end":
        failed = data.get("failed") is True and call.active
        await finish(call, Call.FAILED if failed else Call.ENDED if call.active else Call.CANCELLED)
    elif kind == "connected" and call.active:
        await database_sync_to_async(_mark_connected)(call.id)
    elif kind == "signal" and call.active and (signal := clean_signal(data.get("signal"))):
        await _to(call.other(side), type="signal", id=call.id, signal=signal)


def _mark_connected(call_id):
    try:
        Call.objects.filter(pk=call_id, connected_at=None).update(connected_at=timezone.now())
    except DatabaseError:
        logger.exception("Could not update call %s", call_id)


async def _start(user, channel, conversation):
    if not user.is_staff or not valid_id(conversation):
        return
    enabled, max_calls, customer = await database_sync_to_async(_start_info)(conversation)
    # From here to CALLS[...] nothing awaits, so two requests can't both pass.
    message = None
    if not enabled:
        message = "Calls are turned off."
    elif customer is None:
        message = "Conversation not found."
    elif any(c.agent == user.id for c in CALLS.values()):
        message = "You are already on a call."
    elif any(c.customer == customer for c in CALLS.values()):
        message = "This customer is already on a call."
    elif len(CALLS) >= max_calls:
        message = "All call lines are busy. Please try again in a moment."
    if message:
        return await _to(channel, type="refused", message=message)
    call = LiveCall(conversation, customer, user.id, channel)
    CALLS[call.id] = call
    try:
        await database_sync_to_async(_record_start)(call)
    except Exception: # e.g. the conversation was just deleted
        CALLS.pop(call.id, None)
        logger.exception("Could not start a call")
        return await _to(channel, type="refused", message="The call couldn't be started.")
    if call.id not in CALLS:
        return # ended meanwhile
    call.after("ring", RING_SECONDS, Call.MISSED)
    await _to(channel, type="ringing", id=call.id, key=call.keys["agent"], ice=relay_access(call, "agent"))
    await _to_customer(call, **incoming(call))
    # Offline customers can still answer: opening the site within the ringing time rings there.
    push_call(customer, conversation, call.id)


def incoming(call):
    # Doesn't say which agent is calling.
    return {"type": "incoming", "id": call.id, "conversation": call.conversation}


def incoming_for(user_id):
    """The call now ringing for this customer, for a page that just connected."""
    return next((incoming(c) for c in CALLS.values() if c.customer == user_id and not c.active), None)


async def _answer(call, user, channel):
    if user.id != call.customer:
        return
    if call.active: # answered in another tab
        return await _to(channel, type="ended", id=call.id, reason="taken")
    call.active = True
    call.channels["customer"] = channel
    call.cancel("ring")
    call.after("limit", MAX_CALL_SECONDS, Call.ENDED)
    # The customer's page must be ready before the agent's starts connecting.
    await _to(channel, type="accepted", id=call.id, key=call.keys["customer"], ice=relay_access(call, "customer"))
    await _to_customer(call, type="taken", id=call.id)
    await _to(call.channels["agent"], type="answered", id=call.id)
    await database_sync_to_async(_update)(call.id, status=Call.ACTIVE, answered_at=timezone.now())


async def _resume(call, user, channel, key):
    side = "agent" if user.id == call.agent else "customer"
    if not isinstance(key, str) or not secrets.compare_digest(key.encode(), call.keys[side].encode()):
        return
    call.channels[side] = channel
    call.cancel(f"{side} gone")
    await _to(channel, type="resumed", id=call.id, active=call.active)


def left(channel):
    """A browser disconnected: give it a moment to come back."""
    for call in list(CALLS.values()):
        if side := call.side_of(channel):
            call.after(f"{side} gone", RETURN_SECONDS, Call.DROPPED if call.active else Call.CANCELLED)


async def end_calls_of(channel):
    for call in list(CALLS.values()):
        if call.side_of(channel):
            await finish(call, Call.ENDED if call.active else Call.CANCELLED)
