from django.contrib import admin

from .models import CompanyConfig, Conversation, MailConfig, Message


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
