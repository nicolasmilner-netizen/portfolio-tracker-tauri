import { useCallback, useEffect, useState } from "react";
import type { Portfolio, PortfolioMember } from "../lib/types";
import {
  createInvite,
  listCloudMembers,
  listInvites,
  removeMember,
  revokeInvite,
  type InviteRow,
} from "../lib/sharing";

/**
 * Manage sharing for a portfolio. Owner: generate single-use codes, see members
 * and outstanding/used codes, remove members. Member: see who's in the book and
 * leave it. Member changes call onChanged() to re-pull (the book appears/vanishes).
 */
export function ShareDialog({
  portfolio,
  userId,
  isOwner,
  onClose,
  onChanged,
}: {
  portfolio: Portfolio;
  userId: string;
  isOwner: boolean;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [members, setMembers] = useState<PortfolioMember[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [newCode, setNewCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setMembers(await listCloudMembers(portfolio.id));
    if (isOwner) setInvites(await listInvites(portfolio.id));
  }, [portfolio.id, isOwner]);

  useEffect(() => {
    load();
  }, [load]);

  async function generate() {
    setErr(null);
    setBusy(true);
    setNewCode(null);
    const res = await createInvite(portfolio.id);
    setBusy(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    setNewCode(res.code ?? null);
    await load();
    await onChanged(); // owner now has a membership row → reflect shared state
  }

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked — the code is selectable for manual copy */
    }
  }

  async function revoke(code: string) {
    await revokeInvite(code);
    await load();
  }

  async function kick(m: PortfolioMember) {
    if (m.user_id === userId) return;
    await removeMember(portfolio.id, m.user_id);
    await load();
    await onChanged();
  }

  async function leave() {
    setErr(null);
    setBusy(true);
    const res = await removeMember(portfolio.id, userId);
    setBusy(false);
    if (res.error) {
      setErr(res.error);
      return;
    }
    await onChanged();
    onClose();
  }

  const pending = invites.filter((i) => !i.redeemed_by);
  const label = (m: PortfolioMember) =>
    m.user_id === userId ? `${m.email ?? "you"} (you)` : m.email ?? m.user_id.slice(0, 8);

  return (
    <div className="scrim modal-scrim" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>{isOwner ? "Share" : "Members"} · {portfolio.name}</h3>

        {/* Members */}
        <div className="share-sec">
          <div className="share-label">Members ({members.length})</div>
          {members.length === 0 ? (
            <div className="note-dim">Not shared yet — generate a code to invite someone.</div>
          ) : (
            members.map((m) => (
              <div className="member-row" key={m.user_id}>
                <span className="member-name">{label(m)}</span>
                <span className={`chip ${m.role === "owner" ? "chip-owner" : ""}`}>{m.role}</span>
                {isOwner && m.user_id !== userId && m.role !== "owner" && (
                  <button className="btn ghost danger micro" onClick={() => kick(m)}>
                    remove
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Owner: generate + manage codes */}
        {isOwner ? (
          <div className="share-sec">
            <div className="share-label">Single-use invite codes</div>
            {newCode && (
              <div className="code-box">
                <span className="code-val">{newCode}</span>
                <button className="btn micro" onClick={() => copy(newCode)}>
                  {copied ? "✓ copied" : "Copy"}
                </button>
              </div>
            )}
            <button className="btn primary" onClick={generate} disabled={busy} style={{ marginTop: 8 }}>
              {busy ? "…" : "+ Generate code"}
            </button>
            <div className="note-dim" style={{ marginTop: 6 }}>
              Each code works once. Share it with one person.
            </div>

            {pending.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <div className="note-dim" style={{ marginBottom: 4 }}>
                  Unused codes ({pending.length})
                </div>
                {pending.map((i) => (
                  <div className="invite-row" key={i.code}>
                    <span className="code-val sm">{i.code}</span>
                    <button className="btn ghost micro" onClick={() => copy(i.code)}>
                      copy
                    </button>
                    <button className="btn ghost danger micro" onClick={() => revoke(i.code)}>
                      revoke
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="share-sec">
            <button className="btn danger" onClick={leave} disabled={busy}>
              {busy ? "…" : "Leave this portfolio"}
            </button>
            <div className="note-dim" style={{ marginTop: 6 }}>
              You'll stop seeing this book. The owner's trades stay with them.
            </div>
          </div>
        )}

        {err && <div className="err">{err}</div>}
        <div className="row-actions">
          <button className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
