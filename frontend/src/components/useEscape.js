import { useEffect, useRef } from "react";

// Escape closes only the dialog on top, and nothing underneath it, such as the
// customer's chat window.
const open = [];

function onKeyDown(e) {
  if (e.key !== "Escape" || !open.length) return;
  e.stopPropagation();
  open[open.length - 1].current();
}

export function useEscape(onEscape) {
  const latest = useRef(onEscape);
  useEffect(() => { latest.current = onEscape; });

  useEffect(() => {
    if (!open.length) document.addEventListener("keydown", onKeyDown, true); // before React sees it
    open.push(latest);
    return () => {
      open.splice(open.indexOf(latest), 1);
      if (!open.length) document.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
}
