import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useToast } from "./components/Toast";
import Avatar from "./components/Avatar";
import ConversationList from "./components/ConversationList";
import ChatPanel from "./components/ChatPanel";
import UsersPanel from "./components/UsersPanel";
import Modal from "./components/Modal";
import { pushSupported, getPushState, subscribePush, unsubscribePush } from "./push";

export default function Dashboard({ user, company, onLogout }) {
  const [tab, setTab] = useState("chat");
  const [chats, setChats] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [unread, setUnread] = useState({});
  const [online, setOnline] = useState(new Set());
  const [supportOnline, setSupportOnline] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [pushState, setPushState] = useState("off");
  const [installPrompt, setInstallPrompt] = useState(null);
  const activeRef = useRef(null);
  const wsRef = useRef(null);
  const toast = useToast();

  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);

  function select(id) {
    setUnread((u) => ({ ...u, [id]: 0 }));
    if (id !== activeRef.current) {
      setMessages([]);
      setActiveId(id);
    }
  }

  useEffect(() => {
    api("conversations/", { token: user.token })
      .then((list) => {
        setChats(list);
        const want = Number(new URLSearchParams(location.search).get("conv"));
        if (want && list.some((c) => c.id === want)) select(want);
        else if (!user.is_admin && list.length) select(list[0].id);
      })
      .catch((e) => toast(e.message, "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  useEffect(() => {
    if (pushSupported) getPushState().then(setPushState).catch(() => {});
  }, []);

  useEffect(() => {
    function onPrompt(e) {
      e.preventDefault();
      setInstallPrompt(e);
    }
    window.addEventListener("beforeinstallprompt", onPrompt);
    return () => window.removeEventListener("beforeinstallprompt", onPrompt);
  }, []);

  // Tell the server which conversation we're reading → suppresses push for it.
  useEffect(() => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ viewing: activeId }));
    }
  }, [activeId]);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    api(`conversations/${activeId}/messages/`, { token: user.token })
      .then((list) => !cancelled && setMessages(list))
      .catch((e) => toast(e.message, "error"));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, user]);

  useEffect(() => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/chat/`);
    wsRef.current = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ token: user.token }));
      if (activeRef.current) ws.send(JSON.stringify({ viewing: activeRef.current }));
    };
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data);
      if (data.ready) {
        setOnline(new Set(data.online || []));
        setSupportOnline(!!data.support_online);
        return;
      }
      if (data.presence) {
        const p = data.presence;
        if (p.support_online !== undefined) setSupportOnline(p.support_online);
        if (p.user_id !== undefined && !p.is_admin) {
          setOnline((prev) => {
            const next = new Set(prev);
            p.online ? next.add(p.user_id) : next.delete(p.user_id);
            return next;
          });
        }
        return;
      }
      if (!data.message) { // status-only update (open/close)
        setChats((prev) => prev.map((c) => (c.id === data.conversation.id ? data.conversation : c)));
        return;
      }
      setChats((prev) => [
        data.conversation,
        ...prev.filter((c) => c.id !== data.conversation.id),
      ]);
      const mine = data.message.from_admin === user.is_admin;
      if (data.message.conversation === activeRef.current) {
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === data.message.id);
          if (i === -1) return [...prev, data.message];
          const next = [...prev];
          next[i] = data.message;
          return next;
        });
      } else if (!mine) {
        setUnread((u) => ({
          ...u,
          [data.message.conversation]: (u[data.message.conversation] || 0) + 1,
        }));
      }
    };
    return () => {
      wsRef.current = null;
      ws.close();
    };
  }, [user]);

  async function send(text, file) {
    try {
      let m;
      if (file) {
        const fd = new FormData();
        if (text) fd.append("text", text);
        fd.append("image", file);
        const res = await fetch(`/api/conversations/${activeId}/messages/`, {
          method: "POST",
          headers: { Authorization: `Token ${user.token}` },
          body: fd,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Upload failed.");
        m = data;
      } else {
        m = await api(`conversations/${activeId}/messages/`, {
          token: user.token,
          method: "POST",
          body: { text },
        });
      }
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
    } catch (e) {
      toast(e.message, "error");
    }
  }

  async function editMessage(id, text) {
    try {
      await api(`messages/${id}/`, { token: user.token, method: "PATCH", body: { text } });
      toast("Message updated.");
    } catch (e) {
      toast(e.message, "error");
    }
  }

  async function toggleOpen() {
    if (!active) return;
    try {
      const conv = await api(`conversations/${active.id}/`, {
        token: user.token,
        method: "PATCH",
        body: { is_open: !active.is_open },
      });
      setChats((prev) => prev.map((c) => (c.id === conv.id ? conv : c)));
    } catch (e) {
      toast(e.message, "error");
    }
  }

  const active = chats.find((c) => c.id === activeId);

  async function togglePush() {
    try {
      if (pushState === "on") {
        await unsubscribePush(user.token);
        setPushState("off");
        toast("Notifications off.");
      } else {
        await subscribePush(user.token);
        setPushState("on");
        toast("Notifications on — you'll be alerted to new replies.");
      }
    } catch (e) {
      if (Notification.permission === "denied") {
        setPushState("denied");
        toast("Notifications are blocked in your browser settings.", "error");
      } else {
        toast(e.message, "error");
      }
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <img className="logo-round" src="/icons/icon-192.png" alt="" />
        <span className="topbar-name">{company}</span>
      </header>
    <div className="dashboard">
      <header className="dash-header">
        <div className="dash-brand">
          <Avatar name={user.username} size={38} />
          <div>
            <h1>{user.username}</h1>
            <span className="role">{user.is_admin ? "Support admin" : "Customer"}</span>
          </div>
        </div>
        {user.is_admin && (
          <nav className="tabs">
            <button className={tab === "chat" ? "active" : ""} onClick={() => setTab("chat")}>Chats</button>
            <button className={tab === "users" ? "active" : ""} onClick={() => setTab("users")}>Users</button>
          </nav>
        )}
        <div className="dash-actions">
          {installPrompt && (
            <button className="btn btn-outline btn-sm" onClick={() => { installPrompt.prompt(); setInstallPrompt(null); }}>Install app</button>
          )}
          {pushSupported && pushState !== "unsupported" && (
            <button
              className={`btn btn-outline btn-sm push-toggle${pushState === "on" ? " on" : ""}`}
              onClick={togglePush}
              disabled={pushState === "denied"}
              title={pushState === "denied" ? "Notifications blocked in browser settings" : pushState === "on" ? "Notifications on — tap to turn off" : "Notifications off — tap to enable"}
            >
              {pushState === "denied" ? "🔕" : "🔔"}
            </button>
          )}
          <button className="btn btn-outline" onClick={() => setConfirmLogout(true)}>Log out</button>
        </div>
      </header>

      {tab === "chat" && (
        <div className={activeId ? "chat mobile-open" : "chat"}>
          {user.is_admin ? (
            <ConversationList chats={chats} activeId={activeId} unread={unread} online={online} onSelect={select} />
          ) : null}
          {active ? (
            <ChatPanel
              user={user}
              conversation={active}
              messages={messages}
              onSend={send}
              onEdit={editMessage}
              onBack={user.is_admin ? () => setActiveId(null) : null}
              onToggleOpen={user.is_admin ? toggleOpen : null}
              online={user.is_admin ? online.has(active.customer_id) : supportOnline}
            />
          ) : (
            <div className="empty">
              <span className="glyph">💬</span>
              <strong>{user.is_admin ? "Select a conversation" : "Starting your chat…"}</strong>
              {user.is_admin && <span>Pick a customer conversation from the list.</span>}
            </div>
          )}
        </div>
      )}

      {tab === "users" && user.is_admin && <UsersPanel user={user} />}

      {confirmLogout && (
        <Modal
          title="Log out?"
          confirmLabel="Log out"
          onConfirm={onLogout}
          onClose={() => setConfirmLogout(false)}
        >
          You'll need to log back in to see new messages.
        </Modal>
      )}
    </div>
    </div>
  );
}
