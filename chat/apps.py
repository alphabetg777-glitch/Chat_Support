from django.apps import AppConfig


class ChatConfig(AppConfig):
    name = 'chat'

    def ready(self):
        from django.db.models.signals import post_delete
        from . import files
        post_delete.connect(files.message_deleted, sender=self.get_model("Message"))
