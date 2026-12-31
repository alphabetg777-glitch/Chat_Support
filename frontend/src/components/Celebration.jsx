import { useEffect, useRef } from "react";

const FRAME = 1000 / 30;  // 30 pictures a second is smooth enough and easy on phones
const COLORS = ["#e6c36a", "#f4d992", "#75d5a0", "#7cc4f5", "#f5a3b8"];
const GRAVITY = 0.045;
const random = (from, to) => from + Math.random() * (to - from);

function newCoin(width, height, anywhere) {
  return { x: random(0, width), y: anywhere ? random(-height, height) : random(-80, -20), size: random(6, 12),
    speed: random(1.2, 2.8), spin: random(0, 6), turn: random(0.05, 0.12) };
}

function drawCoin(ctx, { x, y, size, spin }) {
  const width = Math.max(Math.abs(Math.cos(spin)) * size, 1.5); // narrower as it turns
  ctx.beginPath();
  ctx.ellipse(x, y, width, size, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#d9ac3f";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = "#8a6a1f";
  ctx.stroke();
  if (width < size * 0.5) return;
  ctx.beginPath();
  ctx.ellipse(x, y, width * 0.65, size * 0.65, 0, 0, Math.PI * 2);
  ctx.strokeStyle = "#f7e2a0";
  ctx.stroke();
}

// Fireworks and falling coins behind the landing page. Rendered only while it
// should run; the browser itself pauses it in hidden tabs.
export default function Celebration() {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    let width, height, coins = [], sparks = [], frame, last = 0, nextBurst = 0;

    function resize() {
      const scale = Math.min(devicePixelRatio || 1, 2);
      ({ clientWidth: width, clientHeight: height } = canvas);
      canvas.width = width * scale;
      canvas.height = height * scale;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      const count = Math.min(Math.round(width / 45), 26);
      coins = Array.from({ length: count }, () => newCoin(width, height, true));
    }

    function burst() {
      const x = random(width * 0.1, width * 0.9), y = random(height * 0.1, height * 0.5);
      const color = COLORS[Math.floor(Math.random() * COLORS.length)];
      for (let i = 0; i < 36; i++) {
        const angle = (i / 36) * Math.PI * 2, speed = random(1.2, 3.6);
        sparks.push({ x, y, dx: Math.cos(angle) * speed, dy: Math.sin(angle) * speed, life: 1, color });
      }
    }

    function draw(now) {
      frame = requestAnimationFrame(draw);
      if (now - last < FRAME - 2) return;
      last = now;
      if (now > nextBurst) {
        burst();
        nextBurst = now + random(1400, 3000); // well below flashing speed
      }
      ctx.clearRect(0, 0, width, height);
      sparks = sparks.filter((s) => s.life > 0);
      for (const s of sparks) {
        ctx.globalAlpha = s.life;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(s.x - s.dx * 3, s.y - s.dy * 3);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
        s.x += s.dx;
        s.y += s.dy;
        s.dx *= 0.98;
        s.dy = s.dy * 0.98 + GRAVITY;
        s.life -= 0.016;
      }
      ctx.globalAlpha = 0.85;
      coins.forEach((coin, i) => {
        drawCoin(ctx, coin);
        coin.y += coin.speed;
        coin.spin += coin.turn;
        if (coin.y > height + 20) coins[i] = newCoin(width, height, false);
      });
    }

    resize();
    window.addEventListener("resize", resize);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, []);

  return <canvas className="celebration" ref={ref} aria-hidden="true" />;
}
