from django.core.management.base import BaseCommand

from chat.views import cleanup_old_messages


class Command(BaseCommand):
    help = "Delete messages older than 30 days. Safe to run from cron daily."

    def handle(self, *args, **options):
        cleanup_old_messages()
        self.stdout.write("Old messages removed.")
