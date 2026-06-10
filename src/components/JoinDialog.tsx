import { useState } from "react";

/** Enter a single-use code to join someone else's shared portfolio. */
export function JoinDialog({
  onClose,
  onJoin,
}: {
  onClose: () => void;
  onJoin: (code: string) => Promise<{ error?: string; portfolioId?: string }>;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setErr(null);
    if (!code.trim()) {
      setErr("Enter the code you were given.");
      return;
    }
    setBusy(true);
    const res = await onJoin(code.trim());
    setBusy(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    onClose();
  }

  return (
    <div className="scrim modal-scrim" onClick={onClose}>
      <div className="modal" style={{ width: 380 }} onClick={(e) => e.stopPropagation()}>
        <h3>Join a shared portfolio</h3>
        <p className="muted" style={{ marginTop: -6, marginBottom: 14, fontSize: 12.5 }}>
          Paste the single-use code someone shared with you.
        </p>
        <div className="field">
          <label>Invite code</label>
          <input
            autoFocus
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="e.g. K7M2QXP4"
            style={{ letterSpacing: "0.12em", fontSize: 15 }}
          />
        </div>
        {err && <div className="err">{err}</div>}
        <div className="row-actions">
          <button className="btn ghost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button className="btn primary" onClick={submit} disabled={busy}>
            {busy ? "Joining…" : "Join"}
          </button>
        </div>
      </div>
    </div>
  );
}
