import { useRef } from "react";

const FAR_ENOUGH = 56; // px
const STARTS_AFTER = 12;

// Touch only: pull a message towards the middle of the screen to reply to it.
export default function SwipeToReply({ own, onReply, className, children }) {
  const ref = useRef(null);
  const touch = useRef(null); // { x, y, distance }, while a finger is down

  function start(e) {
    touch.current = onReply && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, distance: 0 } : null;
  }

  function move(e) {
    const t = touch.current;
    if (!t) return;
    const dx = (e.touches[0].clientX - t.x) * (own ? -1 : 1);
    const dy = Math.abs(e.touches[0].clientY - t.y);
    if (!t.distance && dy > STARTS_AFTER) return void (touch.current = null); // scrolling
    if (dx < STARTS_AFTER) return;
    t.distance = Math.min(dx, FAR_ENOUGH + 14);
    ref.current.style.transform = `translateX(${own ? -t.distance : t.distance}px)`;
  }

  function end() {
    const distance = touch.current?.distance || 0;
    touch.current = null;
    ref.current.style.transform = "";
    if (distance >= FAR_ENOUGH) onReply();
  }

  return (
    <div className={className} ref={ref} onTouchStart={start} onTouchMove={move} onTouchEnd={end} onTouchCancel={() => { touch.current = null; end(); }}>
      {children}
    </div>
  );
}
