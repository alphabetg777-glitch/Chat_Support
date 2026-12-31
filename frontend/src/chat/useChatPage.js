import { useCallback, useEffect, useState } from "react";

const CHAT = "/chat";
const isChat = () => location.pathname === CHAT;

// The customer's chat is its own page, /chat, so the browser's and the phone's
// Back button leave it. `wanted`: the page was opened from a notification.
export function useChatPage(wanted) {
  const [open, setOpen] = useState(wanted || isChat());

  useEffect(() => {
    if (wanted) history.replaceState(null, "", CHAT);
    const update = () => setOpen(isChat());
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, [wanted]);

  const openChat = useCallback(() => {
    if (!isChat()) history.pushState({ fromHome: true }, "", CHAT);
    setOpen(true);
  }, []);

  const closeChat = useCallback(() => {
    if (history.state?.fromHome) return history.back(); // popstate closes it
    history.replaceState(null, "", "/");
    setOpen(false);
  }, []);

  return [open, openChat, closeChat];
}
