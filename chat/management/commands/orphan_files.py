from django.core.management.base import BaseCommand

from chat.files import orphan_files, remove_file


class Command(BaseCommand):
    help = "List chat files over a day old that no message uses. --delete removes them."

    def add_arguments(self, parser):
        parser.add_argument("--delete", action="store_true")

    def handle(self, *args, **options):
        names = orphan_files()
        for name in names:
            self.stdout.write(name)
            if options["delete"]:
                remove_file(name)
        self.stdout.write(f"{len(names)} files {'removed' if options['delete'] else 'found, none removed'}.")
