import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useToast } from "./components/Toast";
import Avatar from "./components/Avatar";
import ConversationList from "./components/ConversationList";
import ChatPanel from "./components/ChatPanel";
import UsersPanel from "./components/UsersPanel";
import Modal from "./components/Modal";
import PromoPopup from "./components/PromoPopup";
import { pushSupported, getPushState, subscribePush, unsubscribePush } from "./push";

export default function Dashboard({ user, company, onLogout, onShowAuth }) {
  const [tab, setTab] = useState("chat");
  const [chatOpen, setChatOpen] = useState(false);
  const [pageVisible, setPageVisible] = useState(!document.hidden);
  const [chatError, setChatError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [favoriteIds, setFavoriteIds] = useState(new Set());
  const [favoritePending, setFavoritePending] = useState(new Set());
  const launcherRef = useRef(null);
  const widgetRef = useRef(null);
  const viewingRef = useRef(null);
  const [chats, setChats] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [unread, setUnread] = useState({});
  const [online, setOnline] = useState(new Set());
  const [supportOnline, setSupportOnline] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [deleteMessageId, setDeleteMessageId] = useState(null);
  const [pushState, setPushState] = useState("off");
  const [installPrompt, setInstallPrompt] = useState(null);
  const [promoDismissed, setPromoDismissed] = useState(() => sessionStorage.getItem("promo-dismissed") === "1");
  const activeRef = useRef(null);
  const wsRef = useRef(null);
  const toast = useToast();

const GAMES = [
  { key: "juwa", name: "Juwa", url: "https://dl.juwa777.com/", tagline: "Mobile game portal", initials: "J", image: "https://back.checkmysweep.com/storage/uploads/games/b457d0c5c7ee97d7d26a7ccd5bb2a8bf.jpg", trending: true },
  { key: "game-vault", name: "Game Vault", url: "https://download.gamevault999.com/", tagline: "Slots and fish games", initials: "GV", image: "https://back.checkmysweep.com/storage/uploads/games/ca0cc7114cf71d8f1b9c9a8469636183.jpg", trending: true },
  { key: "fire-kirin", name: "Fire Kirin", url: "https://firekirin.com/", tagline: "Fish games and slots", initials: "FK", image: "https://back.checkmysweep.com/storage/uploads/games/fada908d980993074df54a8dec6b19a3.jpg" },
  { key: "juwa-2", name: "Juwa 2.0", url: "https://m.juwa2.com/", tagline: "Web or mobile app", initials: "J2", image: "/games/juwa-2.png" },
  { key: "milkyway", name: "Milkyway", url: "https://milkywayapp.xyz/", tagline: "Mobile arcade platform", initials: "M", image: "https://back.checkmysweep.com/storage/uploads/games/8f31be4469aa22d17e979efef4652957.jpg" },
  { key: "orion-stars", name: "Orion Stars", url: "http://start.orionstars.vip:8580/index.html", tagline: "Player hub", initials: "OS", image: "https://back.checkmysweep.com/storage/uploads/games/6f1f48166270f5604f1f62fc1c9b544f.jpg" },
  { key: "gameroom", name: "Gameroom", url: "https://www.gameroom777.com/", tagline: "Browser and Android", initials: "GR", image: "https://back.checkmysweep.com/storage/uploads/games/a7096bae89a6c6e943a6d1aef59e008b.png" },
  { key: "dragon-fury-club", name: "Dragon Fury Club", url: "https://www.dragonfury.club/", tagline: "Player portal", initials: "DF", image: "/games/dragon-fury.png" },
  { key: "vegas-sweeps", name: "Vegas Sweeps", url: "https://m.lasvegassweeps.com/", tagline: "Sweepstakes games", initials: "VS", image: "https://back.checkmysweep.com/storage/uploads/games/882be34b414df4accfb32f394539af43.jpg" },
  { key: "ding-ding", name: "Ding Ding", url: "https://play.dingdinghouse.com/", tagline: "Social game library", initials: "DD", image: "https://back.checkmysweep.com/storage/uploads/games/2af11a54c9da26439fe1801b3e4c8ac2.jpg" },
];

  const viewingId = pageVisible && (user?.is_admin ? tab === "chat" : chatOpen) ? activeId : null;

  useEffect(() => {
    activeRef.current = activeId;
    viewingRef.current = viewingId;
  }, [activeId, viewingId]);

  useEffect(() => {
    const update = () => {
      setPageVisible(!document.hidden);
      if (!document.hidden && (user?.is_admin ? tab === "chat" : chatOpen) && activeId) {
        setUnread((u) => ({ ...u, [activeId]: 0 }));
      }
    };
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, [activeId, chatOpen, tab, user?.is_admin]);

  function openChat() {
    setChatOpen(true);
    if (activeId) setUnread((u) => ({ ...u, [activeId]: 0 }));
  }

  function closeChat() {
    setChatOpen(false);
    launcherRef.current?.focus();
  }

  function dismissPromo() {
    sessionStorage.setItem("promo-dismissed", "1");
    setPromoDismissed(true);
  }

  useEffect(() => {
    if (chatOpen) widgetRef.current?.focus();
  }, [chatOpen]);

  function updateFavorite({ customer_id, is_favorite }) {
    setFavoriteIds((prev) => {
      const next = new Set(prev);
      if (is_favorite) next.add(customer_id);
      else next.delete(customer_id);
      return next;
    });
  }

  async function toggleFavorite(id) {
    if (favoritePending.has(id)) return;
    setFavoritePending((prev) => new Set(prev).add(id));
    try {
      updateFavorite(await api(`users/${id}/favorite/`, {
        token: user.token, method: favoriteIds.has(id) ? "DELETE" : "PUT",
      }));
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setFavoritePending((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  useEffect(() => {
    if (!user?.is_admin) return;
    api("favorites/", { token: user.token })
      .then((ids) => setFavoriteIds(new Set(ids)))
      .catch((e) => toast(e.message, "error"));
  }, [user, toast]);

  function select(id) {
    setUnread((u) => ({ ...u, [id]: 0 }));
    if (id !== activeRef.current) {
      setMessages([]);
      setActiveId(id);
    }
  }

  useEffect(() => {
    if (!user) return;
    api("conversations/", { token: user.token })
      .then((list) => {
        setChatError("");
        setChats(list);
        const want = Number(new URLSearchParams(location.search).get("conv"));
        if (want && list.some((c) => c.id === want)) {
          select(want);
          if (!user.is_admin) setChatOpen(true);
        } else if (!user.is_admin && list.length) select(list[0].id);
      })
      .catch((e) => { setChatError(e.message); toast(e.message, "error"); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loadAttempt]);

  useEffect(() => {
    if (user && pushSupported) getPushState().then(setPushState).catch(() => {});
  }, [user]);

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
      ws.send(JSON.stringify({ viewing: viewingId }));
    }
  }, [viewingId]);

  useEffect(() => {
    if (!user || !activeId) return;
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
    if (!user) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/chat/`);
    wsRef.current = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ token: user.token }));
      ws.send(JSON.stringify({ viewing: viewingRef.current }));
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
      if (data.favorite) {
        updateFavorite(data.favorite);
        return;
      }
      if (data.message_deleted) {
        setMessages((prev) => prev.filter((m) => m.id !== data.message_deleted.id));
      }
      if (!data.conversation) return;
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
      }
      if (!mine && data.message.conversation !== viewingRef.current) {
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
      return m;
    } catch (e) {
      toast(e.message, "error");
      return null;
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

  async function deleteMessage(id) {
    try {
      await api(`messages/${id}/`, { token: user.token, method: "DELETE" });
      setMessages((prev) => prev.filter((m) => m.id !== id));
      toast("Message deleted.");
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

  const trendingGames = GAMES.filter((g) => g.trending);
  const otherGames = GAMES.filter((g) => !g.trending);
  const renderGame = (g) => (
    <div className="game-card" key={g.name}>
      <a className="game-open" href={g.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${g.name}`}>
        <span className="game-poster" aria-hidden="true">
          {g.image && <img src={g.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => e.currentTarget.parentElement.classList.add("image-failed")} />}
          <span className="game-initials">{g.initials}</span>
        </span>
        <span className="game-text"><strong>{g.name}</strong><small>{g.tagline}</small></span>
      </a>
    </div>
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <img className="logo-round" src="/icons/icon-192.png" alt="" />
        <span className="topbar-name">{company}</span>
        <div className="topbar-actions">
          {!user && (
            <button className="btn btn-primary btn-sm" onClick={() => onShowAuth("login")}>Sign in</button>
          )}
        </div>
      </header>
    <div className="dashboard">
      <header className="dash-header">
        <div className="dash-brand">
          {user && <Avatar name={user.username} size={38} />}
          <div>
            <h1>{user ? user.username : company}</h1>
            <span className="role">{user ? (user.is_admin ? "Support admin" : "Customer") : "Guest"}</span>
          </div>
        </div>
        {user?.is_admin && (
          <nav className="tabs">
            <button className={tab === "chat" ? "active" : ""} onClick={() => { setTab("chat"); if (activeId) setUnread((u) => ({ ...u, [activeId]: 0 })); }}>Chats</button>
            <button className={tab === "users" ? "active" : ""} onClick={() => setTab("users")}>Users</button>
          </nav>
        )}
        <div className="dash-actions">
          {installPrompt && (
            <button className="btn btn-outline btn-sm" onClick={() => { installPrompt.prompt(); setInstallPrompt(null); }}>Install app</button>
          )}
          {user && pushSupported && pushState !== "unsupported" && (
            <button
              className={`btn btn-outline btn-sm push-toggle${pushState === "on" ? " on" : ""}`}
              onClick={togglePush}
              disabled={pushState === "denied"}
              title={pushState === "denied" ? "Notifications blocked in browser settings" : pushState === "on" ? "Notifications on — tap to turn off" : "Notifications off — tap to enable"}
            >
              {pushState === "denied" ? "🔕" : "🔔"}
            </button>
          )}
          {user && <button className="btn btn-outline" onClick={() => setConfirmLogout(true)}>Log out</button>}
        </div>
      </header>

      {!user?.is_admin && (
        <main className="customer-home">
          <section className="game-section trending-section" aria-labelledby="trending-games">
            <h2 id="trending-games">Top Trending Games</h2>
            <div className="game-grid">
              {trendingGames.map(renderGame)}
            </div>
          </section>
          <section className="game-section" aria-labelledby="all-games">
            <h2 id="all-games">Games</h2>
            <div className="game-grid">
              {otherGames.map(renderGame)}
            </div>
          </section>
        </main>
      )}

      {user?.is_admin && tab === "chat" && (
        <div className={activeId ? "chat mobile-open" : "chat"}>
          {user?.is_admin ? (
            <ConversationList chats={chats} activeId={activeId} unread={unread} online={online} onSelect={select} favoriteIds={favoriteIds} favoritePending={favoritePending} onFavorite={toggleFavorite} />
          ) : null}
          {active ? (
            <ChatPanel
              user={user}
              conversation={active}
              messages={messages}
              onSend={send}
              onEdit={editMessage}
              onDelete={setDeleteMessageId}
              onBack={user?.is_admin ? () => setActiveId(null) : null}
              onToggleOpen={user?.is_admin ? toggleOpen : null}
              online={user?.is_admin ? online.has(active.customer_id) : supportOnline}
            />
          ) : (
            <div className="empty">
              <span className="glyph">💬</span>
              <strong>{user?.is_admin ? "Select a conversation" : "Starting your chat…"}</strong>
              {user?.is_admin && <span>Pick a customer conversation from the list.</span>}
            </div>
          )}
        </div>
      )}

      {tab === "users" && user?.is_admin && <UsersPanel user={user} favoriteIds={favoriteIds} favoritePending={favoritePending} onFavorite={toggleFavorite} />}

      {user && !user.is_admin && (
        <section className="support-widget" id="support-chat" hidden={!chatOpen} ref={widgetRef} tabIndex={-1} aria-label="Chat with support" onKeyDown={(e) => { if (e.key === "Escape") closeChat(); }}>
          {active ? (
            <ChatPanel user={user} conversation={active} messages={messages} onSend={send} onEdit={editMessage} online={supportOnline} onClose={closeChat} />
          ) : (
            <div className="widget-loading">
              <button className="icon-btn widget-close" onClick={closeChat} aria-label="Close support chat">×</button>
              <p role="status">{chatError || "Connecting to support…"}</p>
              {chatError && <button className="btn btn-outline" onClick={() => setLoadAttempt((n) => n + 1)}>Retry</button>}
            </div>
          )}
        </section>
      )}

      {!user?.is_admin && (
        <button className="support-launcher" ref={launcherRef} aria-expanded={chatOpen} aria-controls="support-chat" onClick={() => user ? (chatOpen ? closeChat() : openChat()) : onShowAuth("login")}>
          <span className={supportOnline ? "dot on" : "dot"} />
          {chatOpen ? "Minimize chat" : "Chat with support"}
          {unread[activeId] > 0 && <span className="unread" aria-label={`${unread[activeId]} unread messages`}>{unread[activeId]}</span>}
        </button>
      )}

      {!user && !promoDismissed && (
        <PromoPopup
          onClaim={() => { dismissPromo(); onShowAuth("register"); }}
          onClose={dismissPromo}
        />
      )}

      {deleteMessageId && (
        <Modal
          title={user?.is_superuser ? "Delete message?" : "Remove this message?"}
          confirmLabel={user?.is_superuser ? "Delete" : "Remove for me"}
          danger
          onConfirm={() => {
            const id = deleteMessageId;
            setDeleteMessageId(null);
            deleteMessage(id);
          }}
          onClose={() => setDeleteMessageId(null)}
        >
          {user?.is_superuser
            ? "This message and its attachment will be permanently deleted for everyone."
            : "This message will be removed only from your view. The customer will still see it."}
        </Modal>
      )}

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
