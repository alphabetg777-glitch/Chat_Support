"""Warns support when the server's disk is nearly full. The database, photos and
files share one disk, so running out would stop the chat."""
import shutil

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.conf import settings
from django.contrib.auth.models import User
from django.core.cache import cache

GB = 1024 ** 3
CHECK_EVERY = 5 * 60 # seconds
NOTIFY_EVERY = 24 * 60 * 60


def storage_warning():
    """{"free_gb": 4.8} when space is low, else None."""
    free = shutil.disk_usage(settings.BASE_DIR).free
    if free > settings.LOW_STORAGE_GB * GB:
        return None
    return {"free_gb": int(free / GB * 10) / 10} # rounded down: never claims more than there is


def check_due():
    """True once every few minutes. Asked on each heartbeat of a connected page."""
    return cache.add("storage-check", 1, CHECK_EVERY)


def check_storage():
    """Updates the warning on support's open pages, and sends them a push
    notification at most once a day (or again after a restart)."""
    from .views import push_to
    warning = storage_warning()
    if not warning and not cache.get("storage-low"):
        return
    cache.set("storage-low", bool(warning), None)
    if warning and settings.VAPID_PRIVATE_KEY and cache.add("storage-notified", 1, NOTIFY_EVERY):
        for user in User.objects.filter(is_staff=True, is_active=True):
            push_to(user, {"title": "Server storage is low", "body": f"Only {warning['free_gb']} GB left on the server.", "url": "/"})
    async_to_sync(get_channel_layer().group_send)("admins", {"type": "chat.update", "data": {"storage": warning}})
