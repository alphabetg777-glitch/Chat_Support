import { previewSound } from "../chat/sounds";
import { OPTIONS } from "../preferences";
import Dialog from "./Dialog";

const GROUPS = [["accent", "Colour"], ["wallpaper", "Chat background"], ["sound", "New message sound"]];

export default function Preferences({ preferences, onChange, onClose }) {
  function choose(name, value) {
    if (name === "sound") previewSound(value);
    onChange(name, value);
  }

  return (
    <Dialog title="Appearance and sound" className="preferences" onClose={onClose}>
      <p>Only you see these. They follow your account to your other devices.</p>
      {GROUPS.map(([name, label]) => (
        <fieldset key={name}>
          <legend>{label}</legend>
          <div className="choices">
            {OPTIONS[name].map(([value, text]) => (
              <label key={value} className="choice">
                <input type="radio" name={name} value={value} checked={preferences[name] === value} onChange={() => choose(name, value)} />
                {name !== "sound" && <span className={`swatch swatch-${value}`} aria-hidden="true" />}
                {text}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <p>A sound plays when a message arrives in a chat you aren't looking at. Some phones stay silent while the app is in the background.</p>
    </Dialog>
  );
}
