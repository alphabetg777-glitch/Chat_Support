"""Sign-in sessions, password-guessing protection and rate limits."""
import hashlib
import secrets
from datetime import timedelta

from django.contrib.auth.backends import ModelBackend
from django.core.cache import cache
from django.core.exceptions import PermissionDenied
from django.utils import timezone
from django.utils.crypto import constant_time_compare
from rest_framework.authentication import TokenAuthentication
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.throttling import SimpleRateThrottle

from .models import LoginSession

SESSION_LIFETIME = timedelta(days=30)
MAX_LOGIN_FAILURES = 30
LOGIN_FAILURE_WINDOW = 60 * 60 # seconds


# ---- sessions: one per sign-in, so logging out affects only that device ----

def _digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def start_session(user):
    """Create a session and return its token. Only a hash is stored, so a
    leaked database doesn't let anyone sign in."""
    user.login_sessions.filter(created__lt=timezone.now() - SESSION_LIFETIME).delete()
    token = secrets.token_urlsafe(32)
    LoginSession.objects.create(user=user, token_hash=_digest(token),
                                password_tag=user.get_session_auth_hash())
    return token


def find_session(token):
    session = LoginSession.objects.select_related("user").filter(
        token_hash=_digest(token), created__gte=timezone.now() - SESSION_LIFETIME).first()
    if not session or not session.user.is_active:
        return None
    # Changing the password ends every session started with the old one.
    if not constant_time_compare(session.password_tag, session.user.get_session_auth_hash()):
        return None
    return session


class SessionTokenAuthentication(TokenAuthentication):
    """`Authorization: Token <token>`; request.auth is the LoginSession."""

    def authenticate_credentials(self, key):
        session = find_session(key)
        if not session:
            raise AuthenticationFailed("Your session has ended. Please sign in again.")
        return session.user, session


# ---- password guessing: failures are counted per account, whatever the IP ----

def _failure_key(username):
    return "login-failures:" + _digest(str(username).strip().lower())


def too_many_failures(username):
    return cache.get(_failure_key(username), 0) >= MAX_LOGIN_FAILURES


def record_failure(username):
    key = _failure_key(username)
    if not cache.add(key, 1, LOGIN_FAILURE_WINDOW):
        try:
            cache.incr(key)
        except ValueError: # expired in between
            cache.add(key, 1, LOGIN_FAILURE_WINDOW)


class LimitedModelBackend(ModelBackend):
    """Applies the limit to every password sign-in, including Django admin."""

    def authenticate(self, request, username=None, password=None, **kwargs):
        username = username or kwargs.get("username") or ""
        if too_many_failures(username):
            raise PermissionDenied
        user = super().authenticate(request, username=username, password=password, **kwargs)
        if user:
            cache.delete(_failure_key(username))
        else:
            record_failure(username)
        return user


# ---- rate limits (rates are in settings.REST_FRAMEWORK) ----

class AuthThrottle(SimpleRateThrottle):
    """Per IP address, whether or not the request is signed in."""
    scope = "auth"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class MessageThrottle(SimpleRateThrottle):
    """Per customer, when sending. Support staff are not limited."""
    scope = "message"

    def applies(self, request):
        return request.method == "POST" and not request.user.is_staff

    def get_cache_key(self, request, view):
        if not self.applies(request):
            return None # DRF: no key, no limit
        return self.cache_format % {"scope": self.scope, "ident": request.user.pk}


class ActionThrottle(SimpleRateThrottle):
    """Per person, for reacting, pinning and saving."""
    scope = "action"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": request.user.pk}


class SearchThrottle(ActionThrottle):
    scope = "search"


class ImageThrottle(MessageThrottle):
    scope = "image"

    def applies(self, request):
        return super().applies(request) and "image" in request.FILES


class DailyImageThrottle(ImageThrottle):
    scope = "image_daily"


class DocumentThrottle(MessageThrottle):
    scope = "document"

    def applies(self, request):
        return super().applies(request) and "file" in request.FILES


class DailyDocumentThrottle(DocumentThrottle):
    scope = "document_daily"


class VoiceThrottle(MessageThrottle):
    scope = "voice"

    def applies(self, request):
        return super().applies(request) and "audio" in request.FILES


class DailyVoiceThrottle(VoiceThrottle):
    scope = "voice_daily"
