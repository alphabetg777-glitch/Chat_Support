import { useEffect, useRef } from "react";
import { Fireworks } from "./fireworks";

const FRAME = 1000 / 30;  // coins: 30 pictures a second is smooth enough and easy on phones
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

// A canvas over the whole window. `start(ctx)` gives { resize, draw }; draw gets
// the time since the page opened, in ms. Browsers pause it in hidden tabs.
function useCanvas(start) {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    const scene = start(ctx);
    let frame;

    function resize() {
      const scale = Math.min(devicePixelRatio || 1, 1.5);
      const { clientWidth: width, clientHeight: height } = canvas;
      canvas.width = width * scale;
      canvas.height = height * scale;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      scene.resize(width, height);
    }
    function draw(now) {
      frame = requestAnimationFrame(draw);
      scene.draw(now);
    }
    resize();
    window.addEventListener("resize", resize);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
    };
  }, [start]);
  return ref;
}

const COVERS = ".game-card, .rule-card, .statement";
const inSight = (x, y) => !document.elementFromPoint(x, y)?.closest(COVERS);

function startFireworks(ctx) {
  const show = new Fireworks();
  let last = null;
  return {
    resize: (width, height) => show.resize(width, height),
    draw(now) {
      const dt = last === null ? 0.016 : Math.min((now - last) / 1000, 0.05); // no leap after a pause
      last = now;
      show.step(dt, inSight);
      show.draw(ctx, dt);
    },
  };
}

function coinsScene(ctx, front) {
  let width, height, coins = [], last = 0;
  return {
    resize(w, h) {
      width = w;
      height = h;
      const count = front ? Math.min(Math.max(Math.round(width / 130), 4), 9) : Math.min(Math.round(width / 38), 34);
      coins = Array.from({ length: count }, () => newCoin(width, height, true));
    },
    draw(now) {
      if (now - last < FRAME - 2) return;
      last = now;
      ctx.clearRect(0, 0, width, height);
      coins.forEach((coin, i) => {
        drawCoin(ctx, coin);
        coin.y += coin.speed;
        coin.spin += coin.turn;
        if (coin.y > height + 30) coins[i] = newCoin(width, height, false);
      });
    },
  };
}
const startBackCoins = (ctx) => coinsScene(ctx, false);
const startFrontCoins = (ctx) => coinsScene(ctx, true);

// Fireworks and falling coins behind the landing page, and a few coins in front
// of the game cards. Rendered only while it should run.
export default function Celebration() {
  const fireworks = useCanvas(startFireworks);
  const backCoins = useCanvas(startBackCoins);
  const frontCoins = useCanvas(startFrontCoins);
  return (
    <>
      <canvas className="celebration" ref={fireworks} aria-hidden="true" />
      <canvas className="celebration" ref={backCoins} aria-hidden="true" />
      <canvas className="celebration front" ref={frontCoins} aria-hidden="true" />
    </>
  );
}
