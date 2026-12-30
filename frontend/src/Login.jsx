import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { useToast } from "./components/Toast";
import OtpInput from "./components/OtpInput";

const RESEND_SECONDS = 60;

export default function Login({ onLogin, company = "Alphabet-777", logo, initialMode = "login", onClose }) {
    const [mode, setMode] = useState(initialMode); // login | register | otp
    const [busy, setBusy] = useState(false);
    const [showPw, setShowPw] = useState(false);
    const [username, setUsername] = useState("");
    const [cooldown, setCooldown] = useState(0);
    const lastBody = useRef(null);
    const toast = useToast();

    useEffect(() => {
        if (cooldown <= 0) return;
        const timer = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
        return () => clearTimeout(timer);
    }, [cooldown]);

    function startCooldown() {
        setCooldown(RESEND_SECONDS);
    }

    async function submit(e) {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(e.target));
        lastBody.current = body;
        setBusy(true);
        try {
            const res = await api(mode === "register" ? "register/" : "login/", { method: "POST", body });
            if (mode === "register") {
                setUsername(body.username);
                setMode("otp");
                startCooldown();
            } else {
                onLogin(res);
            }
        } catch (err) {
            if (err.data?.unverified && mode === "login") {
                setUsername(body.username);
                setMode("otp");
                toast("Enter the verification code we emailed you.");
            } else {
                toast(err.message, "error");
            }
        } finally {
            setBusy(false);
        }
    }

    async function verify(code) {
        if (busy) return;
        setBusy(true);
        try {
            onLogin(await api("verify/", { method: "POST", body: { username, code } }));
        } catch (err) {
            toast(err.message, "error");
        } finally {
            setBusy(false);
        }
    }

    async function resend() {
        if (busy || cooldown > 0) return;
        setBusy(true);
        try {
            const res = await api("resend-verification/", { method: "POST", body: lastBody.current });
            toast(res.detail);
            startCooldown();
        } catch (err) {
            if (err.data?.retry_after) setCooldown(err.data.retry_after);
            toast(err.message, "error");
        } finally {
            setBusy(false);
        }
    }

    function switchMode(next) {
        setMode(next);
        setShowPw(false);
    }

    return (
        <div className="auth">
            {onClose && (
                <button className="btn btn-ghost auth-back" onClick={onClose}>← Back to games</button>
            )}
            <aside className="auth-brand">
                <div className="auth-brand-center">
                    <div className="auth-brand-head">
                        <img className="auth-logo" src={logo || "/logo.png"} alt="" />
                        <h1 className="logo">{company}</h1>
                    </div>
                    <p className="tagline">Your Trusted Gaming Partner</p>
                </div>
                <p className="brand-foot">
                    Real-time customer support. Ask a question, get a live answer — no tickets, no waiting.
                </p>
            </aside>

            <main className="auth-main">
                {mode === "otp" ? (
                    <div className="auth-form">
                        <h1>Check your email</h1>
                        <p className="sub">
                            We sent a 6-digit verification code to the email for <strong>{username}</strong>.
                        </p>
                        <p className="sub">Your code expires in <strong>10 minutes</strong>. You can resend it after <strong>1 minute</strong>.</p>
                        <OtpInput onComplete={verify} disabled={busy} />
                        <div className="otp-actions">
                            <button className="btn btn-ghost" disabled={busy || cooldown > 0} onClick={resend}>
                                {cooldown > 0 ? <>Resend code <span className="cooldown">({cooldown}s)</span></> : "Resend code"}
                            </button>
                            <button className="btn btn-ghost" onClick={() => switchMode("login")}>
                                Back to login
                            </button>
                        </div>
                    </div>
                ) : (
                    <form className="auth-form" onSubmit={submit}>
                        <h1>{mode === "register" ? "Create your account" : "Welcome back"}</h1>
                        <p className="sub">
                            {mode === "register"
                                ? "Sign up to start chatting with support."
                                : "Log in to continue to your conversations."}
                        </p>

                        <div className="field">
                            <label htmlFor="username">Username</label>
                            <input className="input" id="username" name="username" autoComplete="username" required />
                        </div>

                        {mode === "register" && (
                            <div className="field">
                                <label htmlFor="email">Email</label>
                                <input className="input" id="email" name="email" type="email" autoComplete="email" required />
                            </div>
                        )}

                        <div className="field">
                            <label htmlFor="password">Password</label>
                            <div className="pw-wrap">
                                <input
                                    className="input"
                                    id="password"
                                    name="password"
                                    type={showPw ? "text" : "password"}
                                    autoComplete={mode === "register" ? "new-password" : "current-password"}
                                    required
                                />
                                <button
                                    type="button"
                                    className="icon-btn pw-toggle"
                                    onClick={() => setShowPw((s) => !s)}
                                    aria-label={showPw ? "Hide password" : "Show password"}
                                >
                                    {showPw ? "🙈" : "👁"}
                                </button>
                            </div>
                        </div>

                        <button className="btn btn-primary" disabled={busy}>
                            {busy && <span className="spinner" />}
                            {mode === "register" ? "Create account" : "Log in"}
                        </button>

                        <p className="auth-switch">
                            {mode === "register" ? "Already have an account? " : "New customer? "}
                            <button type="button" onClick={() => switchMode(mode === "register" ? "login" : "register")}>
                                {mode === "register" ? "Log in" : "Create an account"}
                            </button>
                        </p>
                    </form>
                )}
            </main>
        </div>
    );
}
