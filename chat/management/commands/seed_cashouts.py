from datetime import timedelta

from django.core.management.base import BaseCommand
from django.utils import timezone

from chat.models import Cashout

# The sample strip: name, dollars, game line, days ago. Same data as the old
# design preview, now kept in the admin so real payouts can replace it.
SAMPLES = [
    ("Marcus Vance", 240, "Juwa winnings", 0),
    ("Tiana Reyes", 185, "Slots payout", 0),
    ("Darnell Brooks", 310, "Game Vault cashout", 0),
    ("Kayla Fontaine", 95, "Bonus winnings", 0),
    ("Jerome Whitfield", 520, "Dragon Fury jackpot", 0),
    ("Priya Nair", 150, "Weekly cashout", 0),
    ("Andre Coleman", 275, "Fire Kirin winnings", 0),
    ("Sofia Delgado", 430, "Fish table winnings", 0),
    ("Tyrone Jackson", 160, "Deposit bonus cashout", 0),
    ("Mei Lin Zhao", 690, "Jackpot payout", 0),
    ("Brandon Osei", 125, "Orion Stars winnings", 0),
    ("Alicia Monroe", 380, "Weekend winnings", 0),
    ("Devon Carter", 210, "Milky Way cashout", 0),
    ("Rosa Mendez", 745, "Big win payout", 0),
    ("Kevin O'Rourke", 88, "Quick cashout", 0),
    ("Latoya Simmons", 455, "Ultra Panda winnings", 1),
    ("Jamal Greene", 305, "Nightly cashout", 1),
    ("Elena Petrova", 195, "Slots session payout", 1),
    ("Chris Delaney", 260, "Vegas Sweeps winnings", 1),
    ("Nadia Coleman", 850, "Grand jackpot cashout", 1),
]


class Command(BaseCommand):
    help = "Add the 20 sample cashouts to the site. Skips if confirmed cashouts already exist."

    def handle(self, *args, **options):
        if Cashout.objects.filter(confirmed=True).exists():
            self.stdout.write("Confirmed cashouts already exist — nothing added.")
            return
        today = timezone.localdate()
        Cashout.objects.bulk_create([
            Cashout(name=name, amount=amount, game=game, paid_on=today - timedelta(days=ago), confirmed=True)
            for name, amount, game, ago in SAMPLES
        ])
        self.stdout.write(f"{len(SAMPLES)} sample cashouts added.")
