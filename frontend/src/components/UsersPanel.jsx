import { useEffect, useState } from "react";
import { api } from "../api";
import { useToast } from "./Toast";
import Avatar from "./Avatar";
import Modal from "./Modal";

export default function UsersPanel({ user, favoriteIds, favoritePending, onFavorite }) {
  const [allUsers, setAllUsers] = useState([]);
  const [q, setQ] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  useEffect(() => {
    api("users/", { token: user.token }).then(setAllUsers).catch((e) => toast(e.message, "error"));
  }, [user, toast]);

  async function addUser(e) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    setBusy(true);
    try {
      const u = await api("users/", { token: user.token, method: "POST", body });
      setAllUsers((prev) => [u, ...prev]);
      toast(`Created ${u.username}.`);
      e.target.reset();
      setShowAdd(false);
    } catch (e2) {
      toast(e2.message, "error");
    } finally {
      setBusy(false);
    }
  }

  async function removeUser() {
    setBusy(true);
    try {
      await api(`users/${toDelete.id}/`, { token: user.token, method: "DELETE" });
      setAllUsers((prev) => prev.filter((x) => x.id !== toDelete.id));
      toast(`Deleted ${toDelete.username}.`);
      setToDelete(null);
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  }

  const filtered = allUsers.filter((u) =>
    `${u.username} ${u.email}`.toLowerCase().includes(q.trim().toLowerCase()) && (!favoritesOnly || favoriteIds.has(u.id))
  );

  const favoriteButton = (u) => !u.is_admin && (
    <button className="favorite-star" aria-pressed={favoriteIds.has(u.id)} aria-label={`${favoriteIds.has(u.id) ? "Unfavorite" : "Favorite"} ${u.username}`} disabled={favoritePending.has(u.id)} onClick={() => onFavorite(u.id)}>{favoriteIds.has(u.id) ? "★" : "☆"}</button>
  );

  const badges = (u) => (
    <>
      <span className={`badge ${u.is_admin ? "badge-admin" : "badge-closed"}`}>
        {u.is_admin ? "Admin" : "Customer"}
      </span>{" "}
      <span className={`badge ${u.is_active ? "badge-open" : "badge-closed"}`}>
        {u.is_active ? "active" : "unverified"}
      </span>
    </>
  );

  return (
    <div className="users-panel">
      <div className="users-toolbar">
        <input
          className="input search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search users…"
        />
        <button className="btn btn-primary btn-sm" onClick={() => setShowAdd((s) => !s)}>
          {showAdd ? "Close" : "+ Add user"}
        </button>
      </div>

      <div className="favorite-filters" aria-label="Customer filters">
        <button aria-pressed={!favoritesOnly} onClick={() => setFavoritesOnly(false)}>All customers</button>
        <button aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(true)}>Favorites</button>
      </div>

      {showAdd && (
        <form className="add-user" onSubmit={addUser}>
          <h2>Add a new user</h2>
          <input className="input" name="username" placeholder="Username" required />
          <input className="input" name="email" type="email" placeholder="Email (optional)" />
          <input className="input" name="password" type="password" placeholder="Password" autoComplete="new-password" required />
          <p className="muted">New accounts are customers — support handlers are created in the Django admin panel.</p>
          <button className="btn btn-primary btn-sm" disabled={busy}>Add</button>
        </form>
      )}

      <table className="user-table">
        <thead>
          <tr><th>User</th><th>Role</th><th>Status</th><th></th></tr>
        </thead>
        <tbody>
          {filtered.map((u) => (
            <tr key={u.id}>
              <td>
                <span className="who">
                  <Avatar name={u.username} size={32} />
                  <span>
                    {u.username}
                    <span className="email">{u.email || "—"}</span>
                  </span>
                </span>
              </td>
              <td><span className={`badge ${u.is_admin ? "badge-admin" : "badge-closed"}`}>{u.is_admin ? "Admin" : "Customer"}</span></td>
              <td><span className={`badge ${u.is_active ? "badge-open" : "badge-closed"}`}>{u.is_active ? "active" : "unverified"}</span></td>
              <td>
                {favoriteButton(u)}
                {u.id !== user.id && !u.is_admin && (
                  <button className="btn btn-outline-danger btn-sm" onClick={() => setToDelete(u)}>Delete</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="user-cards">
        {filtered.map((u) => (
          <div className="user-card" key={u.id}>
            <Avatar name={u.username} size={36} />
            <div className="info">
              <strong>{u.username}</strong>
              <div className="email">{u.email || "—"}</div>
              {badges(u)}
            </div>
            {favoriteButton(u)}
            {u.id !== user.id && !u.is_admin && (
              <button className="btn btn-outline-danger btn-sm" onClick={() => setToDelete(u)}>Delete</button>
            )}
          </div>
        ))}
      </div>

      {filtered.length === 0 && <p className="muted">No users match your search.</p>}

      {toDelete && (
        <Modal
          title={`Delete ${toDelete.username}?`}
          confirmLabel="Delete"
          danger
          onConfirm={removeUser}
          onClose={() => !busy && setToDelete(null)}
        >
          This permanently removes the account, along with its conversations and messages.
        </Modal>
      )}
    </div>
  );
}
