// Made-up cashouts, only for showing the design with /?preview=cashouts.
// Never show them to visitors: these people and payments don't exist.
const day = (ago) => new Date(Date.now() - ago * 86_400_000).toLocaleDateString("en-CA"); // YYYY-MM-DD

export default [
  ["Marcus Vance", 240, "Juwa winnings", 0],
  ["Tiana Reyes", 185, "Slots payout", 0],
  ["Darnell Brooks", 310, "Game Vault cashout", 0],
  ["Kayla Fontaine", 95, "Bonus winnings", 0],
  ["Jerome Whitfield", 520, "Dragon Fury jackpot", 0],
  ["Priya Nair", 150, "Weekly cashout", 0],
  ["Andre Coleman", 275, "Fire Kirin winnings", 0],
  ["Sofia Delgado", 430, "Fish table winnings", 0],
  ["Tyrone Jackson", 160, "Deposit bonus cashout", 0],
  ["Mei Lin Zhao", 690, "Jackpot payout", 0],
  ["Brandon Osei", 125, "Orion Stars winnings", 0],
  ["Alicia Monroe", 380, "Weekend winnings", 0],
  ["Devon Carter", 210, "Milky Way cashout", 0],
  ["Rosa Mendez", 745, "Big win payout", 0],
  ["Kevin O'Rourke", 88, "Quick cashout", 0],
  ["Latoya Simmons", 455, "Ultra Panda winnings", 1],
  ["Jamal Greene", 305, "Nightly cashout", 1],
  ["Elena Petrova", 195, "Slots session payout", 1],
  ["Chris Delaney", 260, "Vegas Sweeps winnings", 1],
  ["Nadia Coleman", 850, "Grand jackpot cashout", 1],
].map(([name, amount, game, ago], id) => ({ id, name, amount, game, method: "", paid_on: day(ago), photo: null }));
