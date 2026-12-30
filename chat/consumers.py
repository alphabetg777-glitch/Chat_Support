from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer

from . import calls
from .auth import find_session
from .storage import check_due, check_storage, storage_warning
from .receipts import EventLimit, customer_of, mark_received, record_last_seen, valid_id

session_for = database_sync_to_async(find_session)

# In-memory presence — fine with the dev InMemoryChannelLayer (single process).
# For production with channels-redis, move this to Redis.
ONLINE = {}           # user_id -> open connection count
ONLINE_ADMINS = set() # staff user_ids currently online
VIEWING = {}          # user_id -> conversation_id currently open in their UI

class ChatConsumer(AsyncJsonWebsocketConsumer):
    group = None
    session_group = None
    user = None

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.receipt_limit = EventLimit(40, 10)
        self.typing_limit = EventLimit(20, 10)
        self.last_seen_limit = EventLimit(1, 60)
        self.call_limit = EventLimit(150, 10) # connecting sends a burst
        self.typing_target = (None, None) # last conversation typed in, and its customer

    async def connect(self):
        await self.accept() # sends nothing until a valid token arrives

    async def receive_json(self, content):
        if not isinstance(content, dict):
            return
        if self.group:
            # Post-auth messages: {"ping": 1} is a client heartbeat, and
            # {"viewing": <conv_id|null>} tells the push logic which
            # conversation this user is actively reading.
            if "ping" in content:
                await self.send_json({"pong": 1})
                if check_due():
                    from .views import run_in_background
                    run_in_background(check_storage)
                # In case the server stops before this customer disconnects
                if not self.user.is_staff and self.last_seen_limit.allow():
                    await database_sync_to_async(record_last_seen)(self.user.id)
            for kind in ("delivered", "seen"):
                if kind in content:
                    await self._receipt(kind, content[kind])
            if "typing" in content:
                await self._typing(content["typing"])
            if "call" in content:
                await calls.handle(self, content["call"])
            if "viewing" not in content:
                return
            viewing = content.get("viewing")
            if viewing is None:
                VIEWING.pop(self.user.id, None)
            else:
                try:
                    VIEWING[self.user.id] = int(viewing)
                except (TypeError, ValueError):
                    pass
            return
        session = await session_for(str(content.get("token", "")))

        if not session:
            await self.close(code=4001)
            return

        self.user = user = session.user
        self.session_group = f"session_{session.pk}"
        await self.channel_layer.group_add(self.session_group, self.channel_name)
        self.group = "admins" if user.is_staff else f"user_{user.id}"
        await self.channel_layer.group_add(self.group, self.channel_name)

        was_offline = user.id not in ONLINE
        ONLINE[user.id] = ONLINE.get(user.id, 0) + 1
        if user.is_staff:
            had_support = bool(ONLINE_ADMINS)
            ONLINE_ADMINS.add(user.id)
            if not had_support:
                await self._notify_customers_support(True)
        if was_offline:
            await self._broadcast_presence(user, True)

        ready = {
            "ready" : True,
            "online" : [uid for uid in ONLINE if uid not in ONLINE_ADMINS],
            "support_online" : bool(ONLINE_ADMINS),
        }
        if user.is_staff:
            ready["storage"] = storage_warning()
            ready["calls_enabled"] = await database_sync_to_async(calls.calls_enabled)()
        elif incoming := calls.incoming_for(user.id):
            ready["incoming_call"] = incoming
        await self.send_json(ready)

    async def disconnect(self, code):
        if not self.group:
            return
        calls.left(self.channel_name)
        await self.channel_layer.group_discard(self.group, self.channel_name)
        await self.channel_layer.group_discard(self.session_group, self.channel_name)

        remaining = ONLINE.get(self.user.id, 1) - 1
        if remaining > 0: # still online in another tab
            ONLINE[self.user.id] = remaining
            return
        ONLINE.pop(self.user.id, None)
        VIEWING.pop(self.user.id, None)
        if self.user.is_staff:
            ONLINE_ADMINS.discard(self.user.id)
            if not ONLINE_ADMINS:
                await self._notify_customers_support(False)
        last_seen = None if self.user.is_staff else await database_sync_to_async(record_last_seen)(self.user.id)
        if self.user.id not in ONLINE: # may have reconnected meanwhile
            await self._broadcast_presence(self.user, False, last_seen)

    async def _receipt(self, kind, data):
        # Customers only: support's reading is neither recorded nor shared.
        if self.user.is_staff or not isinstance(data, dict):
            return
        conversation, up_to = data.get("conversation"), data.get("up_to")
        if not (valid_id(conversation) and valid_id(up_to) and self.receipt_limit.allow()):
            return
        at = await database_sync_to_async(mark_received)(self.user.id, conversation, up_to, kind == "seen")
        if at:
            await self.channel_layer.group_send("admins", { "type" : "chat.update", "data" : {
                "receipt" : { "conversation" : conversation, "kind" : kind, "up_to" : up_to, "at" : at.isoformat() },
            }})

    async def _typing(self, data):
        if not isinstance(data, dict) or not valid_id(data.get("conversation")) or not self.typing_limit.allow():
            return
        conversation = data["conversation"]
        if self.typing_target[0] != conversation:
            self.typing_target = (conversation, await database_sync_to_async(customer_of)(conversation))
        customer = self.typing_target[1]
        if customer is None or not (self.user.is_staff or customer == self.user.id):
            return
        # Only to the other side, and without saying which agent is typing.
        group = f"user_{customer}" if self.user.is_staff else "admins"
        typing = { "conversation" : conversation, "on" : bool(data.get("on")) }
        if data.get("recording"): # a voice note rather than text
            typing["recording"] = True
        await self.channel_layer.group_send(group, { "type" : "chat.update", "data" : { "typing" : typing }})

    async def _broadcast_presence(self, user, online, last_seen=None):
        presence = { "user_id" : user.id, "online" : online, "is_admin" : user.is_staff }
        if last_seen:
            presence["last_seen"] = last_seen.isoformat()
        await self.channel_layer.group_send("admins", { "type" : "chat.update", "data" : { "presence" : presence }})

    async def _notify_customers_support(self, online):
        for uid in list(ONLINE): # copied: others may connect while we await
            await self.channel_layer.group_send(f"user_{uid}", { "type" : "chat.update", "data" : {
                "presence" : { "support_online" : online },
            }})

    async def session_end(self, event):
        await self.close(code=4001) # logged out

    async def call_setting(self, event):
        await self.send_json({"calls_enabled": event["enabled"]})
        if not event["enabled"]:
            await calls.end_calls_of(self.channel_name)

    async def chat_update(self, event):
        await self.send_json(event["data"])
