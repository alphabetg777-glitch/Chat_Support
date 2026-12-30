import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

// Must match UserPreference on the server. Colours and patterns are in index.css.
export const OPTIONS = {
  accent: [["gold", "Gold"], ["emerald", "Emerald"], ["sky", "Sky"], ["rose", "Rose"]],
  wallpaper: [["plain", "Plain"], ["dots", "Dots"], ["lines", "Lines"], ["glow", "Glow"]],
  sound: [["off", "Off"], ["soft", "Soft"], ["ding", "Ding"]],
};
const DEFAULTS = { accent: "gold", wallpaper: "plain", sound: "off" };

// A copy on this device, so the page doesn't start in the wrong colour.
const cacheKey = (user) => `preferences-${user.id}`;

function cached(user) {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(cacheKey(user))) };
  } catch {
    return DEFAULTS;
  }
}

function remember(user, preferences) {
  try {
    localStorage.setItem(cacheKey(user), JSON.stringify(preferences));
  } catch { /* storage full or blocked: only the first moment looks different */ }
}

// The signed-in person's preferences and a function to change one. A change
// shows at once and is undone if it can't be saved.
export function usePreferences(user, onError) {
  const [preferences, setPreferences] = useState(() => (user ? cached(user) : DEFAULTS));
  const saved = useRef(preferences);           // what the server has, as far as we know
  const queue = useRef(Promise.resolve());     // one save at a time, so the last choice wins
  const changes = useRef(0);

  useEffect(() => {
    if (!user) return;
    api("preferences/", { token: user.token })
      .then((fresh) => {
        if (changes.current) return; // changed while loading
        saved.current = fresh;
        setPreferences(fresh);
        remember(user, fresh);
      })
      .catch(() => {}); // keep the copy we have
  }, [user]);

  useEffect(() => {
    const { dataset } = document.documentElement;
    dataset.accent = preferences.accent;
    dataset.wallpaper = preferences.wallpaper;
    return () => { delete dataset.accent; delete dataset.wallpaper; }; // signed out
  }, [preferences]);

  const change = useCallback((name, value) => {
    const mine = ++changes.current;
    setPreferences((prev) => ({ ...prev, [name]: value }));
    queue.current = queue.current.then(async () => {
      try {
        saved.current = await api("preferences/", { token: user.token, method: "PATCH", body: { [name]: value }, timeout: 20_000 });
        remember(user, saved.current);
      } catch (e) {
        onError(e.message);
        if (mine === changes.current) setPreferences(saved.current);
      }
    });
  }, [user, onError]);

  return [preferences, change];
}
