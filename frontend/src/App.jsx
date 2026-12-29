import { useEffect, useState } from "react";
import Login from "./Login";
import Dashboard from "./Dashboard";
import { ToastProvider } from "./components/Toast";
import { api } from "./api";

export default function App() {
  const [user, setUser] = useState(() => JSON.parse(sessionStorage.getItem("user") || "null"));
  const [authView, setAuthView] = useState(null); // null | "login" | "register"
  const [company, setCompany] = useState("Alphabet-777");

  useEffect(() => {
    api("config/")
      .then((c) => {
        setCompany(c.company_name);
        document.title = c.company_name;
      })
      .catch(() => {});
  }, []);

  function save(next) {
    if (next) sessionStorage.setItem("user", JSON.stringify(next));
    else sessionStorage.removeItem("user");
    setUser(next);
    setAuthView(null);
  }

  return (
    <ToastProvider>
      {!user && authView
        ? <Login onLogin={save} company={company} initialMode={authView} onClose={() => setAuthView(null)} />
        : <Dashboard user={user} company={company} onLogout={() => save(null)} onShowAuth={setAuthView} />}
    </ToastProvider>
  );
}
