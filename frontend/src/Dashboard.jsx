import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import { ChatStore } from "./chat/ChatStore";
import { EMPTY_THREAD, visibleMessages } from "./chat/messageList";
import { canCall } from "./chat/CallManager";
import { useChatPage } from "./chat/useChatPage";
import { allowSounds, playSound } from "./chat/sounds";
import { usePreferences } from "./preferences";

const NO_PINS = [];
import { useToast } from "./components/Toast";
import Avatar from "./components/Avatar";
import ConversationList from "./components/ConversationList";
import CallPanel from "./components/CallPanel";
import CashoutStrip from "./components/CashoutStrip";
import Celebration from "./components/Celebration";
import Icon from "./components/Icon";
import ChatPanel from "./components/ChatPanel";
import UsersPanel from "./components/UsersPanel";
import Modal from "./components/Modal";
import PlatformRules from "./components/PlatformRules";
import Preferences from "./components/Preferences";
import PromoPopup from "./components/PromoPopup";
import SavedMessages from "./components/SavedMessages";
import SearchMessages from "./components/SearchMessages";
import { pushSupported, getPushState, subscribePush, unsubscribePush } from "./push";

export default function Dashboard({ user, company, logo, onLogout, onShowAuth }) {
  const [tab, setTab] = useState("chat");
  // Set when the app was opened from a notification (/?conv=<id>).
  const [wantedConversation] = useState(() => Number(new URLSearchParams(location.search).get("conv")) || null);
  const isCustomer = !!user && !user.is_admin;
  const [onChatPage, openChat, closeChat] = useChatPage(!!wantedConversation && isCustomer);
  const chatOpen = onChatPage && isCustomer;
  const [effects, setEffects] = useState(() => localStorage.getItem("effects")
    ? localStorage.getItem("effects") === "on" : !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [pageVisible, setPageVisible] = useState(!document.hidden);
  const [favoriteIds, setFavoriteIds] = useState(new Set());
  const [favoritePending, setFavoritePending] = useState(new Set());
  const launcherRef = useRef(null);
  const chatRef = useRef(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const [searching, setSearching] = useState(null); // { conversation }, or null when closed
  const [deleteMessageId, setDeleteMessageId] = useState(null);
  const [pushState, setPushState] = useState("off");
  const [installPrompt, setInstallPrompt] = useState(null);
  const [promoDismissed, setPromoDismissed] = useState(() => sessionStorage.getItem("promo-dismissed") === "1");
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const toast = useToast();
  const [preferences, changePreference] = usePreferences(user, useCallback((message) => toast(message, "error"), [toast]));
  const soundRef = useRef(preferences.sound); // for the store, which outlives renders
  useEffect(() => { soundRef.current = preferences.sound; }, [preferences.sound]);
  useEffect(() => (user ? allowSounds() : undefined), [user]); // calls ring even if message sounds are off
  // This component is remounted for each user (see App), so one store is enough.
  const [store] = useState(() => new ChatStore({
    user,
    initialConversation: wantedConversation,
    onError: (message) => toast(message, "error"),
    onFavorite: updateFavorite,
    onUnseenMessage: () => playSound(soundRef.current),
    onBadToken: () => {
      toast("Your session has ended. Please sign in again.", "error");
      onLogout();
      onShowAuth("login");
    },
  }));
  const { chats, threads, outbox, unread, online, lastSeen, supportOnline, storage, typing, pins, focus, status, activeId, loadError } =
    useSyncExternalStore(store.subscribe, store.getState);
  const { enabled: callsEnabled, call } = useSyncExternalStore(store.calls.subscribe, store.calls.getState);
  const thread = threads[activeId] || EMPTY_THREAD;
  const messages = useMemo(() => visibleMessages(thread, outbox, activeId), [thread, outbox, activeId]);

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
    store.start();
    return () => store.stop();
  }, [store]);

  // Closing the page ends the call at once instead of after the server's wait.
  useEffect(() => {
    const leave = () => store.calls.stop();
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [store]);

  useEffect(() => store.setViewing(viewingId), [store, viewingId]);

  useEffect(() => {
    const update = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  function toggleEffects() {
    localStorage.setItem("effects", effects ? "off" : "on");
    setEffects(!effects);
  }

  function dismissPromo() {
    sessionStorage.setItem("promo-dismissed", "1");
    setPromoDismissed(true);
  }

  useEffect(() => {
    if (!chatOpen) return;
    chatRef.current?.focus();
    const launcher = launcherRef.current;
    return () => launcher?.focus({ preventScroll: true });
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

  function editMessage(id, text) {
    return attempt(() => store.edit(id, text));
  }

  async function deleteMessage(id) {
    try {
      await store.delete(id);
      toast("Message deleted.");
    } catch (e) {
      toast(e.message, "error");
    }
  }

  // Runs an action and shows its error. Resolves to whether it worked.
  async function attempt(action) {
    try {
      await action();
      return true;
    } catch (e) {
      toast(e.message, "error");
      return false;
    }
  }

  // From the saved list or search results.
  function openMessage(message) {
    setSavedOpen(false);
    setSearching(null);
    if (user.is_admin) setTab("chat");
    else openChat();
    store.goToMessage(message.conversation, message.id);
  }

  async function toggleOpen() {
    if (!active) return;
    try {
      await store.setOpen(active.id, !active.is_open);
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

  const chatProps = {
    messages,
    loaded: thread.loaded,
    failed: thread.failed,
    hasMore: thread.hasMore,
    reconnecting: status === "reconnecting",
    onSend: store.send,
    onRetry: store.retry,
    onDiscard: store.discard,
    onLoadOlder: store.loadOlder,
    onReload: store.reload,
    typing: typing[activeId],
    onScreen: user?.is_admin || chatOpen,
    onTyping: store.setTyping,
    onStopTyping: store.stopTyping,
    onAtBottom: store.setAtBottom,
    hasNewer: thread.hasNewer,
    pins: pins[activeId] || NO_PINS,
    focus,
    onFocused: store.clearFocus,
    onGoTo: store.goToMessage,
    onGoLive: store.goLive,
    onLoadNewer: store.loadNewer,
    onRefreshLink: store.refreshLink,
    onLoadMedia: store.loadMedia,
    onLoadQuickReplies: user?.is_admin ? store.loadQuickReplies : undefined,
    onSearch: () => setSearching({ conversation: active }),
    onReact: (id, emoji) => attempt(() => store.react(id, emoji)),
    onPin: (id, on) => attempt(() => store.pin(id, on)),
    onSave: (id, on) => attempt(() => store.save(id, on)),
  };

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
      {!user?.is_admin && effects && !chatOpen && <Celebration />}
      <header className="topbar" inert={chatOpen}>
        <img className="logo-round" src={logo || "/logo.png"} alt="" />
        <span className="topbar-name">{company}</span>
        <div className="topbar-actions">
          {!user?.is_admin && (
            <button className="icon-btn" onClick={toggleEffects} aria-pressed={effects} aria-label="Fireworks and moving cards" title={effects ? "Turn effects off" : "Turn effects on"}><Icon name="sparkle" /></button>
          )}
          {installPrompt && (
            <button className="btn btn-outline btn-sm" onClick={() => { installPrompt.prompt(); setInstallPrompt(null); }}>Install app</button>
          )}
          {!user && (
            <button className="btn btn-primary btn-sm" onClick={() => onShowAuth("login")}>Sign in</button>
          )}
        </div>
      </header>
    <div className="dashboard">
      {user && (
      <header className="dash-header" inert={chatOpen}>
        <div className="dash-brand">
          <Avatar name={user.username} size={38} />
          <div>
            <h1>{user.username}</h1>
            <span className="role">{user.is_admin ? "Support admin" : "Customer"}</span>
          </div>
        </div>
        {user?.is_admin && (
          <nav className="tabs">
            <button className={tab === "chat" ? "active" : ""} onClick={() => setTab("chat")}>Chats</button>
            <button className={tab === "users" ? "active" : ""} onClick={() => setTab("users")}>Users</button>
          </nav>
        )}
        <div className="dash-actions">
          {pushSupported && pushState !== "unsupported" && (
            <button
              className={`btn btn-outline btn-sm push-toggle${pushState === "on" ? " on" : ""}`}
              onClick={togglePush}
              disabled={pushState === "denied"}
              title={pushState === "denied" ? "Notifications blocked in browser settings" : pushState === "on" ? "Notifications on — tap to turn off" : "Notifications off — tap to enable"}
            >
              <Icon name={pushState === "denied" ? "bellOff" : "bell"} size={18} />
            </button>
          )}
          {user.is_admin && (
            <button className="btn btn-outline btn-sm" onClick={() => setSearching({ conversation: null })} aria-label="Search all messages" title="Search all messages"><Icon name="search" size={18} /></button>
          )}
          <button className="btn btn-outline btn-sm" onClick={() => setSavedOpen(true)} aria-label="Saved messages" title="Saved messages"><Icon name="bookmark" size={18} /></button>
          <button className="btn btn-outline btn-sm" onClick={() => setPreferencesOpen(true)} aria-label="Appearance and sound" title="Appearance and sound"><Icon name="sliders" size={18} /></button>
          <button className="btn btn-outline" onClick={() => setConfirmLogout(true)}>Log out</button>
        </div>
      </header>
      )}

      {user?.is_admin && storage && (
        <div className="storage-warning" role="alert">
          <strong>⚠️ Server storage is low: {storage.free_gb} GB left.</strong> If it runs out, messages and photos will stop
          working. Please tell the person who looks after the server.
        </div>
      )}

      {!user?.is_admin && (
        <main className={effects ? "customer-home" : "customer-home still"} inert={chatOpen}>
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
          <PlatformRules />
          <CashoutStrip still={!effects} />
        </main>
      )}

      {user?.is_admin && tab === "chat" && (
        <div className={activeId ? "chat mobile-open" : "chat"}>
          {user?.is_admin ? (
            <ConversationList chats={chats} activeId={activeId} unread={unread} online={online} onSelect={store.select} favoriteIds={favoriteIds} favoritePending={favoritePending} onFavorite={toggleFavorite} />
          ) : null}
          {active ? (
            <ChatPanel
              user={user}
              conversation={active}
              {...chatProps}
              onEdit={editMessage}
              onDelete={setDeleteMessageId}
              onBack={user?.is_admin ? () => store.select(null) : null}
              onToggleOpen={user?.is_admin ? toggleOpen : null}
              online={user?.is_admin ? online.has(active.customer_id) : supportOnline}
              lastSeen={lastSeen[active.customer_id]}
              onCall={callsEnabled && canCall() ? store.calls.start : undefined}
              inCall={!!call && call.phase !== "ended"}
            />
          ) : (
            <div className="empty">
              <span className="glyph"><Icon name="chat" size={40} /></span>
              <strong>{user?.is_admin ? "Select a conversation" : "Starting your chat…"}</strong>
              {user?.is_admin && <span>Pick a customer conversation from the list.</span>}
            </div>
          )}
        </div>
      )}

      {tab === "users" && user?.is_admin && <UsersPanel user={user} favoriteIds={favoriteIds} favoritePending={favoritePending} onFavorite={toggleFavorite} />}

      {user && !user.is_admin && (
        <section className="chat-page" id="support-chat" hidden={!chatOpen} ref={chatRef} tabIndex={-1} aria-label="Chat with support">
          {active ? (
            <ChatPanel user={user} conversation={active} {...chatProps} onEdit={editMessage} online={supportOnline} onBack={closeChat} />
          ) : (
            <div className="widget-loading">
              <button className="icon-btn widget-close" onClick={closeChat} aria-label="Back"><Icon name="back" /></button>
              <p role="status">{loadError || "Connecting to support…"}</p>
              {loadError && <button className="btn btn-outline" onClick={() => store.loadChats()}>Retry</button>}
            </div>
          )}
        </section>
      )}

      {!user?.is_admin && (
        <button className="support-launcher" ref={launcherRef} hidden={chatOpen} onClick={() => user ? openChat() : onShowAuth("login")}>
          <span className={supportOnline ? "dot on" : "dot"} />
          Chat with support
          {unread[activeId] > 0 && <span className="unread" aria-label={`${unread[activeId]} unread messages`}>{unread[activeId]}</span>}
        </button>
      )}

      {!user && !promoDismissed && (
        <PromoPopup
          onClaim={() => { dismissPromo(); onShowAuth("register"); }}
          onClose={dismissPromo}
        />
      )}

      {savedOpen && (
        <SavedMessages user={user} load={store.loadSaved} onOpen={openMessage} onClose={() => setSavedOpen(false)}
          onUnsave={(id) => attempt(() => store.save(id, false))} />
      )}

      {call && (
        <CallPanel call={call} name={user.is_admin ? chats.find((c) => c.id === call.conversation)?.customer || "Customer" : "Support team"}
          onAnswer={store.calls.answer} onHangUp={store.calls.hangUp} onMute={store.calls.toggleMute} />
      )}

      {preferencesOpen && (
        <Preferences preferences={preferences} onChange={changePreference} onClose={() => setPreferencesOpen(false)} />
      )}

      {searching && (
        <SearchMessages user={user} conversation={searching.conversation} search={store.search} onOpen={openMessage}
          onClose={() => setSearching(null)} />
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
