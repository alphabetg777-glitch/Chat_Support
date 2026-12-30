import { useEffect, useState } from "react";
import Login from "./Login";
import Dashboard from "./Dashboard";
import { ToastProvider } from "./components/Toast";
import { api } from "./api";

export default function App() {
  const [user, setUser] = useState(() => JSON.parse(sessionStorage.getItem("user") || "null"));
  const [authView, setAuthView] = useState(null); // null | "login" | "register"
  const [company, setCompany] = useState("Alphabet-777");
  const [logo, setLogo] = useState(null);

  useEffect(() => {
    api("config/")
      .then((c) => {
        setCompany(c.company_name);
        document.title = c.company_name;
        if (c.logo) {
          setLogo(c.logo);
          const icon = document.querySelector('link[rel="icon"]');
          if (icon) {
            icon.setAttribute("href", c.logo);
            icon.setAttribute("type", /\.jpe?g($|\?)/i.test(c.logo) ? "image/jpeg" : "image/png");
          }
        }
      })
      .catch(() => {});
  }, []);

  function save(next) {
    if (next) sessionStorage.setItem("user", JSON.stringify(next));
    else sessionStorage.removeItem("user");
    setUser(next);
    setAuthView(null);
  }

  // Ends the session on the server too, so its token stops working.
  function logout() {
    if (user) api("logout/", { token: user.token, method: "POST" }).catch(() => {});
    save(null);
  }

  return (
    <ToastProvider>
      {!user && authView
        ? <Login onLogin={save} company={company} logo={logo} initialMode={authView} onClose={() => setAuthView(null)} />
        : <Dashboard key={user ? user.id : "guest"} user={user} company={company} logo={logo} onLogout={logout} onShowAuth={setAuthView} />}
    </ToastProvider>
  );
}
