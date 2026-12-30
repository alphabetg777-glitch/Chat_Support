"""Each person's own look and sound: fixed choices only, seen by nobody else."""
from rest_framework.decorators import api_view, throttle_classes
from rest_framework.response import Response

from .auth import ActionThrottle
from .models import UserPreference

FIELDS = ("wallpaper", "accent", "sound")


def _data(preference):
    return {name: getattr(preference, name) for name in FIELDS}


def _allowed(name, value):
    return name in FIELDS and isinstance(value, str) and value in dict(UserPreference._meta.get_field(name).choices)


@api_view(["GET", "PATCH"])
@throttle_classes([ActionThrottle])
def preferences(request):
    """PATCH any of the fields; the answer always has all of them."""
    if request.method == "GET":
        return Response(_data(UserPreference.objects.filter(user=request.user).first() or UserPreference()))
    changes = request.data
    if not isinstance(changes, dict) or not changes or not all(_allowed(*change) for change in changes.items()):
        return Response({"error": "That setting isn't available."}, status=400)
    preference, _ = UserPreference.objects.update_or_create(user=request.user, defaults=dict(changes))
    return Response(_data(preference))
