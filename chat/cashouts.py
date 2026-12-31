"""Real cashouts shown on the landing page. Support adds them in the Django admin."""
import io
import logging
import uuid
from functools import partial

from django.core.exceptions import ValidationError
from django.core.files.base import ContentFile
from django.db import transaction
from PIL import Image, ImageOps
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from .models import Cashout

logger = logging.getLogger(__name__)

MAX_SHOWN = 20
MAX_PHOTO_SIZE = 20 * 1024 * 1024
PHOTO_EDGE = 1200 # px


def public_photo(upload):
    """A fresh JPEG of the photo. Copying only the picture leaves out what phones
    hide in the file, such as where it was taken."""
    if upload.size > MAX_PHOTO_SIZE:
        raise ValidationError("Photos can be up to 20 MB.")
    try:
        with Image.open(upload, formats=("JPEG", "PNG", "WEBP")) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((PHOTO_EDGE, PHOTO_EDGE))
            clean = Image.new("RGB", image.size)
            clean.paste(image)
    except Exception: # Pillow raises many error types for broken or hostile files
        raise ValidationError("Only JPEG, PNG and WebP photos are allowed.")
    out = io.BytesIO()
    clean.save(out, "JPEG", quality=85)
    return ContentFile(out.getvalue(), name=f"{uuid.uuid4().hex}.jpg")


def remove_photo(storage, name):
    try:
        storage.delete(name)
    except OSError:
        logger.exception("Could not remove %s", name)


def remove_photo_later(photo):
    """Once the change is final."""
    if photo:
        transaction.on_commit(partial(remove_photo, photo.storage, photo.name))


def cashout_deleted(sender, instance, **kwargs):
    remove_photo_later(instance.photo)


@api_view(["GET"])
@permission_classes([AllowAny])
def cashouts(request):
    return Response([
        {"id": c.pk, "name": c.name, "amount": str(c.amount), "game": c.game, "method": c.method,
         "paid_on": c.paid_on.isoformat(), "photo": c.photo.url if c.photo else None}
        for c in Cashout.objects.filter(confirmed=True)[:MAX_SHOWN]])
