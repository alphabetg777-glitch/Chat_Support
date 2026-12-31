// Fireworks that behave like real shells: a rocket climbs and slows, then its
// stars fly out as a ball, are braked by the air, droop, and burn out. Lengths
// are in px, times in seconds.

const random = (from, to) => from + Math.random() * (to - from);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// The colours metal salts burn in: strontium red, barium green, copper blue...
const RED = "255,38,56", GREEN = "24,255,104", BLUE = "48,120,255", PURPLE = "186,56,255", ORANGE = "255,120,20",
  PINK = "255,64,176", CYAN = "20,226,255", GOLD = "255,190,50", SILVER = "232,240,255";
const VIVID = [RED, GREEN, BLUE, PURPLE, ORANGE, PINK, CYAN, GOLD];

// drag: how hard the air brakes. trail: leaves embers behind. ring: flat, not a ball.
const SHELLS = [
  { name: "peony", stars: 130, life: 1.9, drag: 2.3, gravity: 85, core: true },
  { name: "peony", stars: 130, life: 1.9, drag: 2.3, gravity: 85, change: true },
  { name: "chrysanthemum", stars: 100, life: 2.3, drag: 2, gravity: 80, trail: 0.35, change: true },
  { name: "willow", stars: 80, life: 3.6, drag: 1.7, gravity: 95, trail: 0.6, color: GOLD },
  { name: "crackle", stars: 100, life: 1.8, drag: 2.2, gravity: 80, crackle: true },
  { name: "ring", stars: 60, life: 1.9, drag: 2.2, gravity: 70, ring: true, core: true },
];
const FLASH = 0.22;
const DIM_STEP = 1 / 32;
const MAX_STARS = 1100;

export class Fireworks {
  rockets = [];
  stars = [];
  flashes = [];
  wait = 0.3;    // until the next launch
  undimmed = 0;  // time since the last picture was dimmed
  detail = 1;    // fewer stars on small or slow devices

  resize(width, height) {
    Object.assign(this, { width, height });
    this.detail = width < 600 ? 0.6 : 1;
  }

  // `isFree(x, y)`: whether a burst there would be in plain sight.
  launch(isFree) {
    const { width, height } = this;
    let x, y;
    for (let i = 0; i < 8; i++) {
      x = random(width * 0.08, width * 0.92);
      y = random(height * 0.14, height * 0.5);
      if (isFree(x, y)) break;
    }
    const climb = random(0.9, 1.2);
    this.rockets.push({ x: x + random(-60, 60), y: height + 10, toX: x, toY: y, age: 0, climb });
  }

  burst(x, y) {
    const shell = pick(SHELLS);
    const color = shell.color || pick(VIVID);
    const second = pick(VIVID.filter((c) => c !== color));
    const radius = Math.min(Math.max(Math.min(this.width, this.height) * 0.48, 190), 440) * random(0.8, 1.1);
    this.flashes.push({ x, y, age: 0, color, radius });
    this.#ball(x, y, radius, shell, color, shell.change ? second : null, Math.round(shell.stars * this.detail));
    if (shell.core) this.#ball(x, y, radius * 0.45, { ...shell, ring: false }, second, null, Math.round(shell.stars * 0.35 * this.detail));
  }

  #ball(x, y, radius, shell, color, change, count) {
    const tilt = random(0.25, 0.8), turn = random(0, Math.PI);
    for (let i = 0; i < count && this.stars.length < MAX_STARS; i++) {
      const angle = shell.ring ? (i / count) * Math.PI * 2 : random(0, Math.PI * 2);
      // Even over a ball seen from the side, so the edge looks denser as in life
      const across = shell.ring ? 1 : Math.sqrt(1 - random(-1, 1) ** 2);
      let dx = Math.cos(angle) * across, dy = Math.sin(angle) * across;
      if (shell.ring) {
        dy *= tilt;
        [dx, dy] = [dx * Math.cos(turn) - dy * Math.sin(turn), dx * Math.sin(turn) + dy * Math.cos(turn)];
      }
      const speed = radius * shell.drag * random(0.92, 1.05); // braked, it gets `radius` far
      this.stars.push({ x, y, px: x, py: y, vx: dx * speed, vy: dy * speed, age: 0, life: shell.life * random(0.75, 1.1),
        drag: shell.drag, gravity: shell.gravity, color, change, trail: shell.trail || 0, crackle: !!shell.crackle, size: 2.4 });
    }
  }

  #ember(x, y, color, life, size, spread = 14) {
    if (this.stars.length >= MAX_STARS) return;
    this.stars.push({ x, y, px: x, py: y, vx: random(-spread, spread), vy: random(-spread, spread), age: 0, life, drag: 1.5,
      gravity: 60, color, change: null, trail: 0, crackle: false, size });
  }

  step(dt, isFree) {
    this.wait -= dt;
    if (this.wait <= 0) {
      this.launch(isFree);
      this.wait = random(0.7, 1.7); // under three bursts a second, for people sensitive to flashes
    }

    this.rockets = this.rockets.filter((r) => {
      r.age += dt;
      const t = Math.min(r.age / r.climb, 1), eased = 1 - (1 - t) ** 2; // slows towards the top
      const x = r.x + (r.toX - r.x) * eased + Math.sin(r.age * 24) * 1.5, y = this.height + 10 + (r.toY - this.height - 10) * eased;
      this.#ember(x, y, GOLD, random(0.25, 0.6), 1.5);
      if (t < 1) return true;
      this.burst(r.toX, r.toY);
      return false;
    });

    const living = [];
    const crackles = [];
    for (const s of this.stars) {
      s.age += dt;
      if (s.age >= s.life) {
        if (s.crackle) crackles.push(s);
        continue;
      }
      const brake = Math.exp(-s.drag * dt);
      s.vx *= brake;
      s.vy = s.vy * brake + s.gravity * dt;
      s.px = s.x;
      s.py = s.y;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      living.push(s);
    }
    this.stars = living;
    for (const s of living.slice()) if (s.trail && Math.random() < s.trail * dt * 22) this.#ember(s.x, s.y, s.color, random(0.3, 0.8), 1.2, 6);
    for (const s of crackles) for (let i = 0; i < 3; i++) this.#ember(s.x, s.y, SILVER, random(0.08, 0.3), 1.8, 110);

    this.flashes = this.flashes.filter((f) => (f.age += dt) < FLASH);
  }

  draw(ctx, dt) {
    // Dim the last picture instead of wiping it: that leaves the glowing tails.
    // In steps, as very small ones round to nothing and leave streaks behind.
    this.undimmed += dt;
    if (this.undimmed >= DIM_STEP) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = 1 - Math.exp(-this.undimmed * 5.5);
      ctx.fillStyle = "#000"; // must be solid: only its opacity counts here
      ctx.fillRect(0, 0, this.width, this.height);
      this.undimmed = 0;
    }

    ctx.globalCompositeOperation = "lighter"; // light adds up
    for (const f of this.flashes) {
      const glow = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.radius * 0.7);
      glow.addColorStop(0, "rgba(255,255,255,0.5)");
      glow.addColorStop(0.15, `rgba(${f.color},0.25)`);
      glow.addColorStop(1, `rgba(${f.color},0)`);
      ctx.globalAlpha = (1 - f.age / FLASH) * 0.7;
      ctx.fillStyle = glow;
      ctx.fillRect(f.x - f.radius, f.y - f.radius, f.radius * 2, f.radius * 2);
    }
    ctx.lineCap = "round";
    for (const s of this.stars) {
      const t = s.age / s.life;
      let light = t < 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
      if (t > 0.6) light *= random(0.45, 1); // flickers as it burns out
      ctx.beginPath();
      ctx.moveTo(s.px, s.py);
      ctx.lineTo(s.x + 0.01, s.y);
      ctx.strokeStyle = `rgb(${s.change && t > 0.45 ? s.change : s.color})`;
      ctx.globalAlpha = light * 0.28;
      ctx.lineWidth = s.size * 3.4; // glow
      ctx.stroke();
      ctx.globalAlpha = light;
      ctx.lineWidth = s.size;
      ctx.stroke();
      if (t < 0.12) { // white-hot at first
        ctx.strokeStyle = "#fff";
        ctx.globalAlpha = 1 - t / 0.12;
        ctx.stroke();
      }
    }
  }
}
