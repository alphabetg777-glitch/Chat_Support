from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer

from .auth import find_session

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

        await self.send_json({
            "ready" : True,
            "online" : [uid for uid in ONLINE if uid not in ONLINE_ADMINS],
            "support_online" : bool(ONLINE_ADMINS),
        })

    async def disconnect(self, code):
        if not self.group:
            return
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
        await self._broadcast_presence(self.user, False)

    async def _broadcast_presence(self, user, online):
        await self.channel_layer.group_send("admins", { "type" : "chat.update", "data" : {
            "presence" : { "user_id" : user.id, "online" : online, "is_admin" : user.is_staff },
        }})

    async def _notify_customers_support(self, online):
        for uid in list(ONLINE): # copied: others may connect while we await
            await self.channel_layer.group_send(f"user_{uid}", { "type" : "chat.update", "data" : {
                "presence" : { "support_online" : online },
            }})

    async def session_end(self, event):
        await self.close(code=4001) # logged out

    async def chat_update(self, event):
        await self.send_json(event["data"])
