"""Finding things again: message search, and a chat's photos, files and links."""
import re
from urllib.parse import urlsplit

from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework.decorators import api_view, throttle_classes
from rest_framework.response import Response

from .auth import ActionThrottle, SearchThrottle
from .models import Conversation
from .views import for_viewer, message_data, visible_messages

PAGE_SIZE = 50 # keep in step with FIND_PAGE_SIZE in ChatStore.js
MAX_QUERY = 100
MAX_ID = 2 ** 63
LINK = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)


def _number(request, name):
    """The parameter as a number, None if absent; ValueError if it is neither."""
    value = request.query_params.get(name, "")
    if not value:
        return None
    if not (value.isascii() and value.isdigit() and int(value[:20]) < MAX_ID):
        raise ValueError(f"{name} must be a number.")
    return int(value)


def _chat(user, pk):
    chats = Conversation.objects.all() if user.is_staff else Conversation.objects.filter(customer=user)
    return get_object_or_404(chats, pk=pk)


def _page(messages, user, before):
    """Newest first; the last id is `before` for the next page."""
    if before:
        messages = messages.filter(pk__lt=before)
    return for_viewer(messages, user).select_related("conversation__customer").order_by("-id")[:PAGE_SIZE]


def links_in(text):
    """http and https links only, without the punctuation that ends a sentence."""
    found = []
    for link in LINK.findall(text):
        link = link.rstrip(".,;:!?)]}*")
        try:
            valid = bool(urlsplit(link).hostname)
        except ValueError:
            valid = False
        if valid and link not in found:
            found.append(link)
    return found


@api_view(["GET"])
@throttle_classes([SearchThrottle])
def search(request):
    """?q=, optionally &conversation=<id> and &before=<message id>."""
    query = request.query_params.get("q", "").strip()
    if not 2 <= len(query) <= MAX_QUERY or "\0" in query:
        return Response({"error": f"Search for 2 to {MAX_QUERY} characters."}, status=400)
    try:
        conversation, before = _number(request, "conversation"), _number(request, "before")
    except ValueError as e:
        return Response({"error": str(e)}, status=400)
    messages = visible_messages(request.user)
    if conversation is not None:
        messages = messages.filter(conversation=_chat(request.user, conversation))
    messages = messages.filter(Q(text__icontains=query) | Q(file_name__icontains=query))
    return Response([{"customer": m.conversation.customer.username, "message": message_data(m, request.user)}
                     for m in _page(messages, request.user, before)])


@api_view(["GET"])
@throttle_classes([ActionThrottle])
def media(request, pk):
    """?kind=photos, files (documents), links or calls, optionally &before=<message id>."""
    chat = _chat(request.user, pk)
    messages = visible_messages(request.user).filter(conversation=chat)
    kind = request.query_params.get("kind")
    if kind == "photos":
        messages = messages.exclude(image="")
    elif kind == "files":
        messages = messages.exclude(file="").filter(audio_seconds=None)
    elif kind == "links":
        messages = messages.filter(Q(text__icontains="http://") | Q(text__icontains="https://"))
    elif kind == "calls":
        messages = messages.filter(call__isnull=False)
    else:
        return Response({"error": "kind must be photos, files, links or calls."}, status=400)
    try:
        before = _number(request, "before")
    except ValueError as e:
        return Response({"error": str(e)}, status=400)
    found = [message_data(m, request.user) for m in _page(messages, request.user, before)]
    if kind == "links":
        found = [{**m, "links": links_in(m["text"])} for m in found]
    return Response(found)
