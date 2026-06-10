import { useState } from "react";
import { signIn, signUp } from "../lib/auth";

export function Login() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  async function submit() {
    setErr(null);
    setInfo(null);
    if (!email.trim() || password.length < 6) {
      setErr("Enter your email and a password of 6+ characters.");
      return;
    }
    setBusy(true);
    const error = await (mode === "in" ? signIn : signUp)(email.trim(), password);
    setBusy(false);
    if (error) {
      setErr(error);
      return;
    }
    if (mode === "up") {
      setInfo("Account created. If you're not signed in automatically, confirm via the email we sent, then sign in.");
      setMode("in");
    }
    // A successful sign-in triggers onAuthChange in the app hook.
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="brand" style={{ fontSize: 18, marginBottom: 2 }}>▟ RAILYARD</div>
        <p className="muted" style={{ marginTop: 0, marginBottom: 16 }}>
          Sign {mode === "in" ? "in" : "up"} to sync your portfolio across devices.
        </p>
        <div className="field">
          <label>Email</label>
          <input
            value={email}
            type="email"
            autoFocus
            placeholder="you@email.com"
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
        </div>
        <div className="field">
          <label>Password</label>
          <input
            value={password}
            type="password"
            placeholder="6+ characters"
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
          />
        </div>
        {err && <div className="err">{err}</div>}
        {info && <div className="note-dim" style={{ marginTop: 6 }}>{info}</div>}
        <button
          className="btn primary"
          style={{ width: "100%", marginTop: 12, justifyContent: "center" }}
          onClick={submit}
          disabled={busy}
        >
          {busy ? "…" : mode === "in" ? "Sign in" : "Create account"}
        </button>
        <div
          className="note-dim"
          style={{ marginTop: 14, textAlign: "center", cursor: "pointer" }}
          onClick={() => {
            setMode(mode === "in" ? "up" : "in");
            setErr(null);
            setInfo(null);
          }}
        >
          {mode === "in" ? "No account? Create one" : "Have an account? Sign in"}
        </div>
      </div>
    </div>
  );
}
