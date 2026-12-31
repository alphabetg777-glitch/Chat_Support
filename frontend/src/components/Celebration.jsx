import { useEffect, useRef } from "react";

const FRAME = 1000 / 30;  // 30 pictures a second is smooth enough and easy on phones
const COLORS = ["#ffd24a", "#ffe89a", "#5dffa8", "#5cc8ff", "#ff7fa6", "#ff9d3c"];
const GRAVITY = 0.05;
const SPARKS = 70;
const random = (from, to) => from + Math.random() * (to - from);

function newCoin(width, height, anywhere) {
  return { x: random(0, width), y: anywhere ? random(-height, height) : random(-80, -20), size: random(12, 22),
    speed: random(1.8, 4), spin: random(0, 6), turn: random(0.05, 0.12) };
}

function drawCoin(ctx, { x, y, size, spin }) {
  const width = Math.max(Math.abs(Math.cos(spin)) * size, 1.5); // narrower as it turns
  ctx.beginPath();
  ctx.ellipse(x, y, width, size, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#ffc93c";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#a8780f";
  ctx.stroke();
  if (width < size * 0.5) return;
  ctx.beginPath();
  ctx.ellipse(x, y, width * 0.65, size * 0.65, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#ffe07a";
  ctx.fill();
  ctx.strokeStyle = "#fff3c4";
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
      const count = Math.min(Math.round(width / 38), 34);
      coins = Array.from({ length: count }, () => newCoin(width, height, true));
    }

    function burst() {
      const x = random(width * 0.1, width * 0.9), y = random(height * 0.1, height * 0.5);
      const color = COLORS[Math.floor(Math.random() * COLORS.length)];
      for (let i = 0; i < SPARKS; i++) {
        const angle = (i / SPARKS) * Math.PI * 2, speed = random(2, 6.5);
        sparks.push({ x, y, dx: Math.cos(angle) * speed, dy: Math.sin(angle) * speed, life: 1, color });
      }
    }

    function draw(now) {
      frame = requestAnimationFrame(draw);
      if (now - last < FRAME - 2) return;
      last = now;
      if (now > nextBurst) {
        burst();
        nextBurst = now + random(1000, 2200); // well below flashing speed
      }
      ctx.clearRect(0, 0, width, height);
      sparks = sparks.filter((s) => s.life > 0);
      ctx.globalCompositeOperation = "lighter"; // crossing sparks shine brighter
      ctx.lineCap = "round";
      for (const s of sparks) {
        ctx.globalAlpha = s.life;
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(s.x - s.dx * 3, s.y - s.dy * 3);
        ctx.lineTo(s.x, s.y);
        ctx.stroke();
        s.x += s.dx;
        s.y += s.dy;
        s.dx *= 0.98;
        s.dy = s.dy * 0.98 + GRAVITY;
        s.life -= 0.013;
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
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
