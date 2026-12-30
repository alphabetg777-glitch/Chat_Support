from django.conf import settings
from django.contrib import admin
from django.contrib.auth.admin import UserAdmin
from django.contrib.auth.models import User
from django.db import transaction

from .calls import setting_changed
from .models import Call, CallSettings, CompanyConfig, Conversation, MailConfig, Message


admin.site.unregister(User)


@admin.register(User)
class PrivateUserAdmin(UserAdmin):
    def get_queryset(self, request):
        qs = super().get_queryset(request)
        return qs if request.user.is_superuser else qs.none()

    def has_module_permission(self, request):
        return request.user.is_superuser

    def has_view_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_add_permission(self, request):
        return request.user.is_superuser

    def has_change_permission(self, request, obj=None):
        return request.user.is_superuser

    def has_delete_permission(self, request, obj=None):
        return request.user.is_superuser


@admin.register(Conversation)
class ConversationAdmin(admin.ModelAdmin):
    list_display = ("id", "customer", "is_open", "updated")


@admin.register(Message)
class MessageAdmin(admin.ModelAdmin):
    list_display = ("id", "conversation", "sender", "edited", "created")


@admin.register(MailConfig)
class MailConfigAdmin(admin.ModelAdmin):
    def has_add_permission(self, request):
        return not MailConfig.objects.exists()


@admin.register(CompanyConfig)
class CompanyConfigAdmin(admin.ModelAdmin):
    def has_add_permission(self, request):
        return not CompanyConfig.objects.exists()


@admin.register(CallSettings)
class CallSettingsAdmin(admin.ModelAdmin):
    list_display = ("__str__", "enabled", "max_calls")
    readonly_fields = ("relay",)

    @admin.display(description="Relay server")
    def relay(self, obj):
        if settings.TURN_SECRET and settings.TURN_URLS:
            return "Set up"
        return "Not set up: calls stay off until TURN_URLS and TURN_SECRET are in .env"

    def has_add_permission(self, request):
        return super().has_add_permission(request) and not CallSettings.objects.exists()

    def save_model(self, request, obj, form, change):
        super().save_model(request, obj, form, change)
        transaction.on_commit(setting_changed)

    def delete_model(self, request, obj): # back to the defaults: off
        super().delete_model(request, obj)
        transaction.on_commit(setting_changed)

    def delete_queryset(self, request, queryset):
        super().delete_queryset(request, queryset)
        transaction.on_commit(setting_changed)


@admin.register(Call)
class CallAdmin(admin.ModelAdmin):
    """Read only: a log of calls."""
    list_display = ("created", "customer", "started_by", "status", "seconds_to_connect", "duration")
    list_filter = ("status",)
    list_select_related = ("conversation__customer", "started_by")

    @admin.display(ordering="conversation__customer__username")
    def customer(self, obj):
        return obj.conversation.customer

    @admin.display(description="Seconds to connect")
    def seconds_to_connect(self, obj):
        if obj.connected_at and obj.answered_at:
            return round((obj.connected_at - obj.answered_at).total_seconds(), 1)

    @admin.display
    def duration(self, obj):
        if obj.connected_at and obj.ended_at:
            minutes, seconds = divmod(int((obj.ended_at - obj.connected_at).total_seconds()), 60)
            return f"{minutes}:{seconds:02}"

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False
