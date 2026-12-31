import asyncio
import hashlib
import json
import logging
import os
import secrets
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import authenticate
from django.contrib.auth.models import User
from django.contrib.auth.password_validation import validate_password
from django.core.cache import cache
from django.core.exceptions import ValidationError
from django.core.mail import send_mail
from django.db import IntegrityError, connection, transaction
from django.db.models import Exists, F, OuterRef, Q, Subquery
from django.core.mail.backends.smtp import EmailBackend
from django.core.validators import validate_email
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.html import format_html
from email.utils import formataddr, parseaddr
from math import ceil
from urllib.parse import urlsplit

from rest_framework.decorators import api_view, permission_classes, throttle_classes
from rest_framework.permissions import AllowAny, IsAdminUser
from rest_framework.response import Response

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from PIL import Image
from pywebpush import WebPushException, webpush

from .auth import (ActionThrottle, AuthThrottle, DailyDocumentThrottle, DailyImageThrottle, DailyVoiceThrottle,
                   DocumentThrottle, ImageThrottle, MessageThrottle, VoiceThrottle,
                   record_failure, start_session, too_many_failures)
from .files import check_orphan_files
from .models import Call, CompanyConfig, Conversation, EmailOTP, FavoriteCustomer, MailConfig, Message, PlatformRule, PushSubscription, SavedMessage
from .replies import send_away_reply
from .uploads import (MAX_DOCUMENT_SIZE, MAX_VOICE_SIZE, display_name, document_extension,
                      voice_extension, voice_seconds)

logger = logging.getLogger(__name__)

# Create your views here.
OTP_TTL = timedelta(minutes=10)
OTP_MAX_ATTEMPTS = 5
MESSAGE_TTL = timedelta(days=30)
CUSTOMER_EDIT_TIME = timedelta(minutes=15) # also in MessageActions.jsx
CLEANUP_BATCH = 500
CLEANUP_INTERVAL = 24 * 60 * 60 # seconds
MAX_PAGE_SIZE = 100
QUOTE_LENGTH = 120

# Slow side jobs (web push, cleanup) share two threads, so a burst of messages
# can't swamp the server or hold up requests.
_background = ThreadPoolExecutor(max_workers=2, thread_name_prefix="chat-bg")


def run_in_background(fn, *args):
    def job():
        try:
            fn(*args)
        except Exception:
            logger.exception("Background job %s failed", fn.__name__)
        finally:
            connection.close() # these threads outlive requests; hand the connection back
    _background.submit(job)


def mail_connection():
    """SMTP connection built from the admin-editable MailConfig row (priority) or
    EMAIL_* env vars; None means 'use the settings MAILERS entry' (console in dev)."""
    cfg = MailConfig.objects.first()
    if cfg and cfg.smtp_host:
        conn = EmailBackend(alias="mailconfig",
                            host=cfg.smtp_host, port=cfg.smtp_port,
                            username=cfg.smtp_user, password=cfg.smtp_password,
                            use_tls=cfg.use_tls, timeout=15)
        return conn, cfg.from_email or settings.DEFAULT_FROM_EMAIL
    if os.environ.get("EMAIL_HOST"):
        # The MAILERS default already carries these options; a sender override
        # still comes from DEFAULT_FROM_EMAIL.
        return None, os.environ.get("DEFAULT_FROM_EMAIL") or os.environ.get("EMAIL_HOST_USER") or None
    return None, None


def company_name():
    cfg = CompanyConfig.objects.first()
    return cfg.company_name if cfg else "Alphabet-777"


def send_otp(user):
    code = f"{secrets.randbelow(10**6):06d}"
    EmailOTP.objects.update_or_create(
        user=user,
        defaults={
            "code_hash": hashlib.sha256(
                f"{code}{user.pk}{settings.SECRET_KEY}".encode()).hexdigest(),
            "attempts": 0,
        },
    )
    conn, sender = mail_connection()
    company = company_name()
    sender = formataddr((company, parseaddr(sender or settings.DEFAULT_FROM_EMAIL)[1]))
    html = format_html(
        '<div style="background:#f3f5f9;padding:32px 16px;font-family:Arial,sans-serif;color:#172033">'
        '<div style="max-width:480px;margin:auto;background:white;border-radius:12px;padding:32px">'
        '<h2 style="margin-top:0">{}</h2><h1 style="font-size:24px">Verify your email</h1>'
        '<p>Hello {},</p><p>Welcome to {}. Enter the code below to verify your email address.</p>'
        '<div style="background:#eef2ff;padding:20px;text-align:center;font-size:32px;letter-spacing:8px;font-weight:bold">{}</div>'
        '<p>This code expires in <strong>10 minutes</strong>. You can request a new code after 1 minute.</p>'
        '<p>Do not share this code with anyone. If you did not create an account, you can ignore this email.</p>'
        '<hr style="border:0;border-top:1px solid #e5e7eb"><p style="font-size:12px;color:#64748b">'
        'This is an automated message from {}.</p></div></div>', company, user.username, company, code, company)
    send_mail(
        f"Verify your email | {company}",
        f"Hello {user.username},\n\nYour {company} verification code is: {code}\n\n"
        "This code expires in 10 minutes. You can request a new code after 1 minute.\n\n"
        f"Do not share this code. If you did not create an account, ignore this email.\n\n{company}",
        sender,
        [user.email],
        connection=conn,
        html_message=html,
    )


def cleanup_old_messages():
    """Delete expired messages a few at a time, so chat never waits long on the
    database. Their files follow (see files.py)."""
    expired = Message.objects.filter(created__lt=timezone.now() - MESSAGE_TTL).order_by("id")
    while ids := list(expired.values_list("pk", flat=True)[:CLEANUP_BATCH]):
        Message.objects.filter(pk__in=ids).delete()
    Call.objects.filter(created__lt=timezone.now() - MESSAGE_TTL).delete()
    check_orphan_files()


def schedule_cleanup():
    """Run the retention cleanup in the background, at most once a day per process."""
    if cache.add("chat-message-cleanup", 1, CLEANUP_INTERVAL):
        run_in_background(cleanup_old_messages)


def user_data(user):
    """The signed-in user, with a token for a new session."""
    return { "id" : user.pk, "token" : start_session(user), "username" : user.username,
             "is_admin" : user.is_staff, "is_superuser" : user.is_superuser }

def message_data(m, viewer=None):
    """With a viewer: everything they may see. Without: what is safe to broadcast
    to both sides, so no receipts, and quotes by id only (an agent may have
    removed the quoted message from their view)."""
    data = { "id" : m.id, "conversation" : m.conversation_id, "text" : m.text,
             "image" : m.image.url if m.image else None, "file" : None, "audio" : None,
             "edited" : m.edited, "automatic" : m.automatic, "from_admin" : m.sender.is_staff,
             "created" : m.created.isoformat(),
             "client_id" : str(m.client_id) if m.client_id else None,
             "pinned" : bool(m.pinned_at), "reply" : None,
             "call" : { "status" : m.call.status, "seconds" : m.call.seconds } if m.call_id else None }
    if m.file and m.audio_seconds:
        data["audio"] = { "url" : m.file.url, "seconds" : m.audio_seconds }
    elif m.file:
        data["file"] = { "url" : m.file.url, "name" : m.file_name, "size" : m.file_size }
    if m.is_reply:
        data["reply"] = quote_data(m, viewer) if viewer else { "id" : m.reply_to_id }
    if viewer and viewer.is_staff and m.sender.is_staff:
        data["delivered_at"] = m.delivered_at.isoformat() if m.delivered_at else None
        data["seen_at"] = m.seen_at.isoformat() if m.seen_at else None
    if hasattr(m, "saved_by_viewer"): # loaded with for_viewer()
        data["reactions"] = reactions_data(m, viewer.is_staff)
        data["saved"] = m.saved_by_viewer
    return data

def attachment_kind(image, file, audio_seconds):
    if image:
        return "photo"
    if file:
        return "voice" if audio_seconds else "document"
    return None

def reactions_data(m, for_staff):
    """[{emoji, count, user_ids}]. Customers get counts, but not the ids of
    support agents."""
    found = {}
    for r in m.reactions.all():
        entry = found.setdefault(r.emoji, { "emoji" : r.emoji, "count" : 0, "user_ids" : [] })
        entry["count"] += 1
        if for_staff or r.user_id == m.conversation.customer_id:
            entry["user_ids"].append(r.user_id)
    return list(found.values())

def visible_messages(user):
    """Every message this person may see: customers their own conversation,
    support all of them except those they removed from their view."""
    messages = Message.objects.exclude(hidden_for=user)
    return messages if user.is_staff else messages.filter(conversation__customer=user)

def for_viewer(messages, user):
    """Load all that message_data() shows this person, in a fixed number of queries."""
    hidden = Message.hidden_for.through.objects.filter(user=user, message=OuterRef("reply_to"))
    return (messages.select_related("sender", "reply_to__sender", "conversation", "call")
            .prefetch_related("reactions")
            .annotate(quote_hidden=Exists(hidden),
                      saved_by_viewer=Exists(SavedMessage.objects.filter(user=user, message=OuterRef("pk")))))

def quote_data(m, viewer):
    """The quoted message; id is None if it was deleted or the viewer removed it."""
    quoted = m.reply_to
    if not quoted:
        return { "id" : None }
    hidden = m.quote_hidden if hasattr(m, "quote_hidden") else quoted.hidden_for.filter(pk=viewer.pk).exists()
    if hidden:
        return { "id" : None }
    return { "id" : quoted.id, "text" : quoted.text[:QUOTE_LENGTH],
             "has_image" : bool(quoted.image), # for pages opened before "kind" existed
             "kind" : attachment_kind(quoted.image, quoted.file, quoted.audio_seconds), "from_admin" : quoted.sender.is_staff }

def with_last_message(chats):
    """Fetch each conversation's customer and newest message in the same query.
    Automatic replies don't count: support must still see that a customer waits."""
    newest = Message.objects.filter(conversation=OuterRef("pk"), automatic=False).order_by("-id")
    return chats.select_related("customer").annotate(
        last_id=Subquery(newest.values("id")[:1]),
        last_text=Subquery(newest.values("text")[:1]),
        last_image=Subquery(newest.values("image")[:1]),
        last_file=Subquery(newest.values("file")[:1]),
        last_audio_seconds=Subquery(newest.values("audio_seconds")[:1]),
        last_from_admin=Subquery(newest.values("sender__is_staff")[:1]))

def conversation_data(c, last=None):
    """`last` is the newest message if the caller already has it; conversations
    from with_last_message() carry it themselves."""
    if last is None and hasattr(c, "last_id"):
        last_id, text, from_admin = c.last_id, c.last_text, c.last_from_admin
        kind = attachment_kind(c.last_image, c.last_file, c.last_audio_seconds)
    else:
        last = last or c.messages.filter(automatic=False).select_related("sender").last()
        last_id, text, from_admin = (last.id, last.text, last.sender.is_staff) if last else (None, "", None)
        kind = attachment_kind(last.image, last.file, last.audio_seconds) if last else None
    return { "id" : c.id, "customer" : c.customer.username, "customer_id" : c.customer_id,
             "is_open" : c.is_open, "last" : text or "", "last_kind" : kind,
             "last_id" : last_id, "last_from_admin" : from_admin }

def broadcast_data(chat, data):
    event = { "type" : "chat.update", "data" : data }
    layer = get_channel_layer()

    async def send():
        await asyncio.gather(*(layer.group_send(group, event)
                               for group in ("admins", f"user_{chat.customer_id}")))
    async_to_sync(send)()


def broadcast(chat, message, is_new=False):
    broadcast_data(chat, {
        "conversation" : conversation_data(chat, message if is_new else None),
        "message" : message_data(message) if message else None,
    })


def broadcast_safely(chat, message, is_new=False):
    """The change is already saved, so a Redis outage must not fail the request."""
    try:
        broadcast(chat, message, is_new)
    except Exception:
        logger.exception("Failed to broadcast an update to conversation %s", chat.pk)


# Browsers' push services. The endpoint comes from the client and our server
# connects to it, so anything else could aim requests at internal machines.
PUSH_HOSTS = ("fcm.googleapis.com", "web.push.apple.com")
PUSH_HOST_SUFFIXES = (".push.apple.com", ".push.services.mozilla.com", ".notify.windows.com")
MAX_PUSH_DEVICES = 10


def is_push_service(endpoint):
    try:
        url = urlsplit(endpoint)
        host, port = url.hostname or "", url.port
    except ValueError:
        return False
    return (url.scheme == "https" and port in (None, 443) and url.username is None
            and "\\" not in endpoint
            and (host in PUSH_HOSTS or host.endswith(PUSH_HOST_SUFFIXES)))


def send_push(user, chat):
    """Deliver a Web Push notification to every active subscription of `user`.
    Payload stays generic — no message content, so lock screens stay private."""
    title = "New message from Support" if not user.is_staff else f"New message from {chat.customer.username}"
    push_to(user, {
        "title" : title,
        "body" : "You have a new message. Tap to view your conversation.",
        "url" : f"/?conv={chat.id}",
    })


def push_to(user, notification):
    """`user` may be an id."""
    payload = json.dumps({ **notification, "icon" : "/icons/icon-192.png" })
    for sub in PushSubscription.objects.filter(user=user):
        if not is_push_service(sub.endpoint): # saved before endpoints were checked
            sub.delete()
            continue
        try:
            webpush(
                subscription_info={"endpoint": sub.endpoint,
                                   "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
                data=payload,
                vapid_private_key=settings.VAPID_PRIVATE_KEY,
                vapid_claims={"sub": settings.VAPID_CLAIMS_SUB},
                timeout=10,
            )
        except WebPushException as e:
            status = getattr(e.response, "status_code", None)
            if status in (404, 410):
                sub.delete()  # expired/invalid — clean up
            else:
                logger.warning("Web push to user %s failed: %s", sub.user_id, e)
        except Exception as e: # timeout or connection error: still try the other devices
            logger.warning("Web push to user %s failed: %s", sub.user_id, e)


def notify_message(chat, message):
    """Push-notify the other party of a new message (agent → customer,
    customer → all staff). Skips recipients already viewing this conversation."""
    if not settings.VAPID_PRIVATE_KEY:
        return
    from .consumers import VIEWING  # same-process presence; avoids a Redis lookup
    if message.sender.is_staff:
        targets = [chat.customer]
    else:
        targets = User.objects.filter(is_staff=True)
    for target in targets:
        if target.pk != message.sender_id and VIEWING.get(target.pk) != chat.pk:
            send_push(target, chat)


def locked_response():
    return Response({ "error" : "Too many failed attempts for this account. Try again in an hour." }, status=429)


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([AuthThrottle])
def register(request):
    username = str(request.data.get("username", "")).strip()
    email = str(request.data.get("email", "")).strip()
    password = str(request.data.get("password", ""))

    if not username or len(username) > 150:
        return Response({ "error" : "Enter a username of up to 150 characters." }, status=400)
    try:
        validate_email(email)
    except ValidationError:
        return Response({ "error" : "Enter a valid email address." }, status=400)
    if User.objects.filter(username__iexact=username).exists():
        return Response({ "error" : "That username is taken." }, status=400)
    if User.objects.filter(email__iexact=email).exists():
        return Response({ "error" : "That email is already registered." }, status=400)
    try:
        validate_password(password)
    except ValidationError as e:
        return Response({ "error" : " ".join(e.messages) },  status=400)

    user = User.objects.create_user(username=username, email=email, password=password, is_active=False)
    send_otp(user)
    return Response({ "detail" : "Account created — check your email for a verification code." },  status=201)


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([AuthThrottle])
def verify_email(request):
    username = str(request.data.get("username", "")).strip()
    code = str(request.data.get("code", "")).strip()
    user = User.objects.filter(username__iexact=username).first()

    if not user or user.is_active or not hasattr(user, "email_otp"):
        return Response({ "error" : "No pending verification for that account." }, status=400)

    otp = user.email_otp
    if timezone.now() - otp.created > OTP_TTL:
        return Response({ "error" : "That code has expired — request a new one.", "expired" : True }, status=400)
    if otp.attempts >= OTP_MAX_ATTEMPTS:
        return Response({ "error" : "Too many attempts — request a new code.", "expired" : True }, status=400)

    digest = hashlib.sha256(f"{code}{user.pk}{settings.SECRET_KEY}".encode()).hexdigest()
    if digest != otp.code_hash:
        otp.attempts += 1
        otp.save(update_fields=["attempts"])
        return Response({ "error" : "Wrong code." }, status=400)

    user.is_active = True
    user.save(update_fields=["is_active"])
    otp.delete()
    return Response(user_data(user))


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([AuthThrottle])
@transaction.atomic
def resend_verification(request):
    username = str(request.data.get("username", "")).strip()
    if too_many_failures(username):
        return locked_response()
    user = User.objects.select_for_update().filter(username__iexact=username).first()
    if not user or not user.check_password(str(request.data.get("password", ""))):
        record_failure(username)
        return Response({ "error" : "Wrong username or password." }, status=400)
    if user.is_active:
        return Response({ "error" : "That account is already verified." }, status=400)
    otp = EmailOTP.objects.filter(user=user).first()
    remaining = max(0, ceil(60 - (timezone.now() - otp.created).total_seconds())) if otp else 0
    if remaining:
        return Response({"error": "Please wait before requesting another code.", "retry_after": remaining},
                        status=429, headers={"Retry-After": str(remaining)})
    send_otp(user)
    return Response({ "detail" : "Verification code sent again. It expires in 10 minutes." })


@api_view(["POST"])
@permission_classes([AllowAny])
@throttle_classes([AuthThrottle])
def login(request):
    username = str(request.data.get("username", "")).strip()
    if too_many_failures(username):
        return locked_response()
    user = authenticate(username = username,
                        password = str(request.data.get("password", "")))

    if not user:
        pending = User.objects.filter(username__iexact=username).first()
        if pending and not pending.is_active and pending.check_password(str(request.data.get("password", ""))):
            return Response({ "error" : "Please verify your email before logging in.", "unverified" : True }, status=400)
        return Response({ "error" : "Wrong username or password." }, status=400)
    return Response(user_data(user))


@api_view(["POST"])
def logout(request):
    session_group = f"session_{request.auth.pk}"
    request.auth.delete()
    try: # drop any live chat connection opened with this session
        async_to_sync(get_channel_layer().group_send)(session_group, {"type": "session.end"})
    except Exception:
        logger.exception("Failed to close the sockets of a logged-out session")
    return Response(status=204)


@api_view(["GET"])
def conversations(request):
    schedule_cleanup()
    if request.user.is_staff:
        # Only here, not in conversation_data(): that is also broadcast to customers.
        chats = with_last_message(Conversation.objects.annotate(last_seen=F("customer__presence__last_seen")))
        return Response([{ **conversation_data(c), "last_seen" : c.last_seen } for c in chats])
    Conversation.objects.get_or_create(customer = request.user)
    chats = Conversation.objects.filter(customer = request.user)
    return Response([conversation_data(c) for c in with_last_message(chats)])


# Pillow's name for each allowed format. MPO is the multi-picture JPEG some phones save.
IMAGE_EXTENSIONS = {"JPEG": "jpg", "MPO": "jpg", "PNG": "png", "GIF": "gif", "WEBP": "webp"}


def image_extension(upload):
    """Extension for an allowed image, judged by its contents, else None. The
    content type and filename come from the sender and can't be trusted."""
    try:
        with Image.open(upload, formats=("JPEG", "PNG", "GIF", "WEBP")) as image:
            extension = IMAGE_EXTENSIONS.get(image.format)
            image.verify()
    except Exception: # Pillow raises many error types for broken or hostile files
        return None
    upload.seek(0)
    return extension


def message_history(request, chat):
    """?limit=50 returns the newest 50. Add before=<id> or after=<id> for the page
    next to a message, or around=<id> for half a page up to and including it and
    half a page after it. Without a limit the full history is returned."""
    try:
        params = { name : int(request.query_params[name]) for name in ("limit", "before", "after", "around")
                   if name in request.query_params }
    except ValueError:
        params = None
    if params is None or any(not 0 <= value < 2 ** 63 for value in params.values()):
        return Response({ "error" : "limit, before, after and around must be numbers." }, status=400)
    visible = for_viewer(visible_messages(request.user).filter(conversation=chat), request.user)
    limit = min(max(params.get("limit", MAX_PAGE_SIZE), 1), MAX_PAGE_SIZE)
    if "around" in params:
        target, half = params["around"], max(limit // 2, 1)
        found = list(reversed(visible.filter(id__lte=target).order_by("-id")[:half + 1]))
        if not found or found[-1].id != target:
            return Response({ "error" : "That message is no longer available." }, status=404)
        found += visible.filter(id__gt=target).order_by("id")[:half]
    elif "after" in params:
        found = visible.filter(id__gt=params["after"]).order_by("id")[:limit]
    elif "limit" in params:
        if "before" in params:
            visible = visible.filter(id__lt=params["before"])
        found = reversed(visible.order_by("-id")[:limit])
    else:
        found = visible.filter(id__lt=params["before"]) if "before" in params else visible
    return Response([message_data(m, request.user) for m in found])


def already_sent(sender, client_id, chat):
    """Response for a retried send whose first attempt was saved, else None."""
    message = Message.objects.select_related("sender", "reply_to__sender").filter(
        sender=sender, client_id=client_id).first()
    if not message:
        return None
    if message.conversation_id != chat.pk:
        return Response({ "error" : "That client_id was already used." }, status=409)
    return Response(message_data(message, sender))


@api_view(["GET", "POST"])
@throttle_classes([MessageThrottle, ImageThrottle, DailyImageThrottle, DocumentThrottle, DailyDocumentThrottle,
                   VoiceThrottle, DailyVoiceThrottle])
def messages(request, pk):
    # Admin can open any chat, customers only their own
    chats = Conversation.objects.select_related("customer")
    if not request.user.is_staff:
        chats = chats.filter(customer = request.user)
    chat = get_object_or_404(chats, pk=pk)

    if request.method == "GET":
        return message_history(request, chat)

    text = str(request.data.get("text", "")).strip()
    image, document, voice = (request.FILES.get(name) for name in ("image", "file", "audio"))
    client_id = request.data.get("client_id") or None
    if client_id:
        try:
            client_id = uuid.UUID(str(client_id))
        except ValueError:
            return Response({ "error" : "Invalid client_id." }, status=400)
        if (sent := already_sent(request.user, client_id, chat)):
            return sent
    if len(text) > 2000:
        return Response({ "error" : "A  message can have up to 2000 characters." }, status=400)
    attached = [f for f in (image, document, voice) if f]
    if not text and not attached:
        # An empty file counts as none
        return Response({ "error" : "That file is empty." if request.FILES else "Send a message or attach a file." }, status=400)
    if len(attached) > 1:
        return Response({ "error" : "Send one attachment at a time." }, status=400)
    quoted = None
    if request.data.get("reply_to"):
        reply_to = str(request.data["reply_to"])
        if reply_to.isascii() and reply_to.isdigit() and len(reply_to) < 19:
            quoted = (chat.messages.select_related("sender").exclude(hidden_for=request.user)
                      .filter(pk=int(reply_to)).first())
        if not quoted:
            return Response({ "error" : "The message you're replying to is no longer available." }, status=400)
    if image:
        if image.size > 20 * 1024 * 1024:
            return Response({ "error" : "Images can be up to 20 MB." }, status=400)
        extension = image_extension(image)
        if not extension:
            return Response({ "error" : "Only JPEG, PNG, GIF and WebP images are allowed." }, status=400)
        # Never keep the uploaded name: its extension decides how browsers treat the file.
        image.name = f"{uuid.uuid4().hex}.{extension}"
    file_name, seconds = "", None
    if document:
        if document.size > MAX_DOCUMENT_SIZE:
            return Response({ "error" : "Documents can be up to 20 MB." }, status=400)
        extension = document_extension(document)
        if not extension:
            return Response({ "error" : "Only PDF, TXT, CSV, DOCX and XLSX files without macros are allowed." }, status=400)
        file_name = display_name(document.name, extension)
        document.name = uuid.uuid4().hex + extension
    if voice:
        if voice.size > MAX_VOICE_SIZE:
            return Response({ "error" : "Voice messages can be up to 10 MB." }, status=400)
        extension = voice_extension(voice)
        seconds = voice_seconds(request.data.get("audio_seconds"))
        if not extension or not seconds:
            return Response({ "error" : "That voice message can't be used. It can be up to 5 minutes long." }, status=400)
        voice.name = uuid.uuid4().hex + extension
    file = document or voice
    message = Message(conversation=chat, sender=request.user, text=text,
                      image=image or "", file=file or "", file_name=file_name,
                      file_size=file.size if file else 0, audio_seconds=seconds, client_id=client_id,
                      reply_to=quoted, is_reply=bool(quoted))
    changed = ["updated"]
    chat.updated = timezone.now()
    if not request.user.is_staff:
        chat.is_open = True
        changed.append("is_open")
    try:
        with transaction.atomic():
            message.save()
            chat.save(update_fields=changed)
    except IntegrityError:
        # The same send arrived twice at once and the other copy won.
        for stored in (message.image, message.file):
            if stored:
                stored.delete(save=False)
        sent = already_sent(request.user, client_id, chat) if client_id else None
        if not sent:
            raise
        return sent
    broadcast_safely(chat, message, is_new=True)
    if settings.VAPID_PRIVATE_KEY:
        run_in_background(notify_message, chat, message)
    if not request.user.is_staff:
        send_away_reply(chat)
    return Response(message_data(message, request.user), status=201)


@api_view(["PATCH"])
@permission_classes([IsAdminUser])
def conversation_detail(request, pk):
    chat = get_object_or_404(Conversation.objects.select_related("customer"), pk=pk)
    chat.is_open = bool(request.data.get("is_open", chat.is_open))
    chat.save(update_fields=["is_open"])
    broadcast_safely(chat, None)
    return Response(conversation_data(chat))


@api_view(["PATCH", "DELETE"])
@throttle_classes([ActionThrottle])
def edit_message(request, pk):
    """Each side edits only its own messages; customers for a short time. Only
    support can delete."""
    staff = request.user.is_staff
    found = Message.objects.all() if staff else visible_messages(request.user)
    message = get_object_or_404(
        found.select_related("sender", "reply_to__sender", "conversation__customer", "call"), pk=pk)
    if request.method == "DELETE":
        if not staff:
            return Response({ "error" : "Only support can delete messages." }, status=403)
        if not request.user.is_superuser:
            # Staff "delete for me" — hidden only for that staff member.
            message.hidden_for.add(request.user)
            return Response(status=204)
        chat = message.conversation
        message_id = message.pk
        message.delete()
        try:
            broadcast_data(chat, {
                "conversation" : conversation_data(chat),
                "message_deleted" : { "id" : message_id, "conversation" : chat.pk },
            })
        except Exception:
            logger.exception("Failed to broadcast deletion of message %s", message_id)
        return Response(status=204)

    if message.sender.is_staff != staff or message.call_id:
        return Response({ "error" : "You can only edit your own messages." }, status=403)
    if not staff and message.created < timezone.now() - CUSTOMER_EDIT_TIME:
        return Response({ "error" : "Messages can only be edited for 15 minutes." }, status=400)
    text = str(request.data.get("text", "")).strip()
    if not text or len(text) > 2000:
        return Response({ "error" : "A message must have 1 to 2000 characters." }, status=400)
    message.text = text
    message.edited = True
    message.save(update_fields=["text", "edited"])
    broadcast_safely(message.conversation, message)
    return Response(message_data(message, request.user))


def admin_user_data(u):
    return { "id" : u.id, "username" : u.username, "email" : u.email,
             "is_admin" : u.is_staff, "is_active" : u.is_active,
             "joined" : u.date_joined.isoformat() }


@api_view(["GET"])
@permission_classes([AllowAny])
def site_config(request):
    cfg = CompanyConfig.objects.first()
    return Response({
        "company_name" : cfg.company_name if cfg else "Alphabet-777",
        "logo" : cfg.logo.url if cfg and cfg.logo else None,
    })


@api_view(["GET"])
@permission_classes([AllowAny])
def platform_rules(request):
    return Response(list(PlatformRule.objects.filter(shown=True).values("id", "icon", "title", "summary", "details")))


@api_view(["GET"])
def push_key(request):
    return Response({ "public_key" : settings.VAPID_PUBLIC_KEY })


@api_view(["POST"])
def push_subscribe(request):
    endpoint = str(request.data.get("endpoint", ""))
    keys = request.data.get("keys") or {}
    p256dh, auth = str(keys.get("p256dh", "")), str(keys.get("auth", ""))
    if not is_push_service(endpoint) or not p256dh or not auth:
        return Response({ "error" : "Invalid push subscription." }, status=400)
    PushSubscription.objects.update_or_create(
        endpoint=endpoint,
        defaults={"user" : request.user, "p256dh" : p256dh, "auth" : auth})
    devices = PushSubscription.objects.filter(user=request.user)
    devices.exclude(pk__in=list(devices.order_by("-id").values_list("pk", flat=True)[:MAX_PUSH_DEVICES])).delete()
    return Response(status=201)


@api_view(["POST"])
def push_unsubscribe(request):
    endpoint = str(request.data.get("endpoint", ""))
    PushSubscription.objects.filter(user=request.user, endpoint=endpoint).delete()
    return Response(status=204)


@api_view(["GET"])
@permission_classes([IsAdminUser])
def favorites(request):
    return Response(list(FavoriteCustomer.objects.filter(customer__is_staff=False)
                         .values_list("customer_id", flat=True)))


@api_view(["PUT", "DELETE"])
@permission_classes([IsAdminUser])
@transaction.atomic
def favorite_customer(request, pk):
    customer = get_object_or_404(User.objects.select_for_update(), pk=pk, is_staff=False)
    favorite = request.method == "PUT"
    if favorite:
        FavoriteCustomer.objects.get_or_create(customer=customer)
    else:
        FavoriteCustomer.objects.filter(customer=customer).delete()
    event = {"type": "chat.update", "data": {"favorite": {"customer_id": customer.pk, "is_favorite": favorite}}}
    transaction.on_commit(lambda: async_to_sync(get_channel_layer().group_send)("admins", event))
    return Response(event["data"]["favorite"])



@api_view(["GET", "POST"])
@permission_classes([IsAdminUser])
def users(request):
    if request.method == "GET":
        visible = User.objects.filter(Q(is_staff=False) | Q(pk=request.user.pk))
        return Response([admin_user_data(u) for u in visible.order_by("-date_joined")])

    if request.data.get("is_admin") or request.data.get("is_staff"):
        return Response({ "error" : "Support handlers can only be created in the Django admin panel." }, status=400)

    username = str(request.data.get("username", "")).strip()
    email = str(request.data.get("email", "")).strip()
    password = str(request.data.get("password", ""))

    if not username or len(username) > 150:
        return Response({ "error" : "Enter a username of up to 150 characters." }, status=400)
    if email:
        try:
            validate_email(email)
        except ValidationError:
            return Response({ "error" : "Enter a valid email address." }, status=400)
    if User.objects.filter(username__iexact=username).exists():
        return Response({ "error" : "That username is taken." }, status=400)
    try:
        validate_password(password)
    except ValidationError as e:
        return Response({ "error" : " ".join(e.messages) }, status=400)

    user = User.objects.create_user(username=username, email=email, password=password)
    return Response(admin_user_data(user), status=201)


@api_view(["DELETE"])
@permission_classes([IsAdminUser])
def user_detail(request, pk):
    user = get_object_or_404(User, pk=pk)
    if user.pk == request.user.pk:
        return Response({ "error" : "You can't delete your own account." }, status=400)
    if user.is_staff:
        return Response({ "error" : "Support handlers can only be removed in the Django admin panel." }, status=400)
    user.delete()
    return Response(status=204)
