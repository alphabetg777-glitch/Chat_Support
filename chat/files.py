"""Uploaded chat files: private links, and removal along with their messages.

Company logos are not handled here; they are public and stay under /media/."""
import logging
import mimetypes
import time
from datetime import timedelta
from functools import partial
from urllib.parse import quote

from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.core.signing import Signer
from django.db import transaction
from django.http import FileResponse, HttpResponse, HttpResponseForbidden, HttpResponseNotFound
from django.utils import timezone
from django.utils.crypto import constant_time_compare
from django.views.decorators.http import require_safe

logger = logging.getLogger(__name__)

FOLDER = "chat_images"
DAY = 24 * 60 * 60
ORPHAN_AGE = timedelta(days=1) # an upload may be on disk shortly before its message is saved
SHOWN_IN_PAGE = {"image/jpeg", "image/png", "image/gif", "image/webp"}


def _signature(name, expires):
    return Signer(salt="chat.files").signature(f"{expires}:{name}")


class ChatFileStorage(FileSystemStorage):
    """Gives out links that work for one to two days. A link rather than the login
    token, because image tags can't send the token; the same link all day, so
    browsers can keep the picture."""

    def url(self, name):
        expires = (int(time.time()) // DAY + 2) * DAY
        return f"/api/files/{expires}/{_signature(name, expires)}/{quote(name)}"


def chat_storage():
    from .models import Message
    return Message._meta.get_field("image").storage


# Not rate limited: one chat can show many photos at once, and a made-up link is
# refused before any database or disk work.
@require_safe
def chat_file(request, expires, signature, name):
    if expires <= time.time() or not constant_time_compare(signature, _signature(name, expires)):
        return HttpResponseForbidden("This link has expired.")
    # Older uploads were not checked, so go by what the extension may safely be.
    kind = mimetypes.guess_type(name)[0]
    safe = kind in SHOWN_IN_PAGE
    headers = {
        "Content-Type": kind if safe else "application/octet-stream",
        "Cache-Control": f"private, max-age={int(expires - time.time())}",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
    }
    if not safe:
        headers["Content-Disposition"] = "attachment"
    if settings.MEDIA_ACCEL_PREFIX: # Nginx sends the file
        return HttpResponse(headers={**headers, "X-Accel-Redirect": settings.MEDIA_ACCEL_PREFIX + quote(name)})
    try:
        response = FileResponse(chat_storage().open(name))
    except FileNotFoundError:
        return HttpResponseNotFound()
    for header, value in headers.items(): # over the type FileResponse worked out itself
        response[header] = value
    return response


def remove_file(name):
    try:
        chat_storage().delete(name)
    except OSError:
        logger.exception("Could not remove %s", name) # the daily check tries again


def message_deleted(sender, instance, **kwargs):
    """However a message goes (cleanup, support, a deleted account, Django admin),
    its file goes too, but only once the deletion is final."""
    if instance.image:
        transaction.on_commit(partial(remove_file, instance.image.name))


def orphan_files():
    """Chat files that no message refers to, ignoring recent ones."""
    from .models import Message
    storage = chat_storage()
    try:
        found = [f"{FOLDER}/{name}" for name in storage.listdir(FOLDER)[1] if not name.startswith(".")]
    except FileNotFoundError:
        return []
    limit = timezone.now() - ORPHAN_AGE
    old = []
    for name in found:
        try:
            if storage.get_modified_time(name) < limit:
                old.append(name)
        except FileNotFoundError: # removed since listing
            pass
    # Read after listing the files, so a message saved meanwhile counts.
    used = set(Message.objects.exclude(image="").values_list("image", flat=True))
    return [name for name in old if name not in used]


def check_orphan_files():
    """Part of the daily cleanup. Only reports unless REMOVE_ORPHAN_FILES is on."""
    orphans = orphan_files()
    if not orphans:
        return
    if settings.REMOVE_ORPHAN_FILES:
        for name in orphans:
            remove_file(name)
        logger.warning("Removed %s chat files without a message", len(orphans))
    else:
        logger.warning("%s chat files have no message; review them with: manage.py orphan_files", len(orphans))
