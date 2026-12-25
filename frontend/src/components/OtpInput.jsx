import { useRef, useState } from "react";

const LEN = 6;

export default function OtpInput({ onComplete, disabled }) {
  const [digits, setDigits] = useState(Array(LEN).fill(""));
  const refs = useRef([]);

  function update(next) {
    setDigits(next);
    if (next.every((d) => d !== "")) onComplete(next.join(""));
  }

  function handleChange(i, e) {
    const v = e.target.value.replace(/\D/g, "");
    if (!v) return;
    const next = [...digits];
    // typing over an existing digit replaces it; typing a run fills forward
    [...v].forEach((ch, k) => {
      if (i + k < LEN) next[i + k] = ch;
    });
    update(next);
    const focus = Math.min(i + v.length, LEN - 1);
    refs.current[focus]?.focus();
  }

  function handleKey(i, e) {
    if (e.key === "Backspace") {
      e.preventDefault();
      const next = [...digits];
      if (next[i]) {
        next[i] = "";
      } else if (i > 0) {
        next[i - 1] = "";
        refs.current[i - 1]?.focus();
      }
      update(next);
    } else if (e.key === "ArrowLeft" && i > 0) {
      refs.current[i - 1]?.focus();
    } else if (e.key === "ArrowRight" && i < LEN - 1) {
      refs.current[i + 1]?.focus();
    }
  }

  function handlePaste(e) {
    e.preventDefault();
    const v = (e.clipboardData.getData("text") || "").replace(/\D/g, "").slice(0, LEN);
    if (!v) return;
    const next = Array(LEN).fill("");
    [...v].forEach((ch, k) => (next[k] = ch));
    update(next);
    refs.current[Math.min(v.length, LEN - 1)]?.focus();
  }

  return (
    <div className="otp-row" onPaste={handlePaste}>
      {digits.map((d, i) => (
        <input
          key={i}
          ref={(el) => (refs.current[i] = el)}
          value={d}
          onChange={(e) => handleChange(i, e)}
          onKeyDown={(e) => handleKey(i, e)}
          inputMode="numeric"
          autoComplete={i === 0 ? "one-time-code" : "off"}
          maxLength={LEN}
          disabled={disabled}
          aria-label={`Digit ${i + 1}`}
        />
      ))}
    </div>
  );
}
