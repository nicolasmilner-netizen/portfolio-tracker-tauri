import { useState } from "react";
import { useAppData } from "./lib/hooks";
import * as repo from "./lib/repo";
import { RailYard } from "./components/RailYard";
import { PositionDetail } from "./components/PositionDetail";
import { TradeForm } from "./components/TradeForm";
import { Login } from "./components/Login";
import { ShareDialog } from "./components/ShareDialog";
import { JoinDialog } from "./components/JoinDialog";
import { ImportDialog } from "./components/ImportDialog";
import { ConfirmSaleDialog } from "./components/ConfirmSaleDialog";
import { StatsView } from "./components/StatsView";
import type { EnrichedPosition } from "./lib/repo";
import { fmtAud, fmtAudSigned, classForPnl } from "./lib/format";
import { alertLabel } from "./lib/alerts";
import "./App.css";

function ago(iso: string | null): string {
  if (!iso) return "not yet";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
}

function App() {
  const data = useAppData();
  const [filter, setFilter] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [newPf, setNewPf] = useState<string | null>(null); // null = closed; "" = empty input
  const [showShare, setShowShare] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [view, setView] = useState<"rails" | "stats">("rails");
  const [confirmSale, setConfirmSale] = useState<{
    row: EnrichedPosition;
    level: "tp1" | "tp2" | "stop";
    price: number;
    toastId: string;
  } | null>(null);

  const selectedPf = data.portfolios.find((p) => p.id === data.selectedId) ?? null;
  const detailRow = data.rows.find((r) => r.position.id === detailId) ?? null;

  // Owner if the portfolio is local-only (no user_id yet) or stamped with my id.
  const isOwner = !selectedPf?.user_id || selectedPf.user_id === data.user?.id;
  const canShare = data.syncEnabled && !!data.user && !!selectedPf;

  async function runCommand(text: string) {
    const t = text.trim();
    if (!t) return;
    const lower = t.toLowerCase();
    if (lower === "add" || lower === "/add") {
      setShowForm(true);
      setFilter("");
      return;
    }
    if (lower.startsWith("new ")) {
      const name = t.slice(4).trim();
      if (name) {
        const pf = await repo.createPortfolio(name);
        data.refresh();
        data.select(pf.id);
        setFilter("");
      }
    }
  }

  async function createPf() {
    const name = (newPf ?? "").trim();
    if (!name) {
      setNewPf(null);
      return;
    }
    const pf = await repo.createPortfolio(name);
    setNewPf(null);
    data.refresh();
    data.select(pf.id);
  }

  if (data.notTauri) {
    return (
      <div className="app">
        <div />
        <div className="main">
          <div className="empty">
            <b>Run inside the desktop app.</b>
            <p className="muted">
              Launch with <code>npm run tauri dev</code>.
            </p>
          </div>
        </div>
      </div>
    );
  }
  if (data.syncEnabled && !data.authReady) {
    return (
      <div className="login-wrap">
        <p className="muted">Connecting…</p>
      </div>
    );
  }
  if (data.syncEnabled && !data.user) {
    return <Login />;
  }

  if (data.error) {
    return (
      <div className="app">
        <div />
        <div className="main">
          <div className="empty">
            <b>Database error</b>
            <pre>{data.error}</pre>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">▟ RAILYARD</div>
        {data.portfolios.map((p) => (
          <div
            key={p.id}
            className={`pf${p.id === data.selectedId ? " active" : ""}`}
            onClick={() => {
              data.select(p.id);
              setDetailId(null);
            }}
          >
            <span>{p.name}</span>
            {(data.memberCounts[p.id] ?? 0) >= 1 && (
              <span className="v" title="shared portfolio">⛬ {data.memberCounts[p.id]}</span>
            )}
          </div>
        ))}
        {newPf === null ? (
          <div className="add" onClick={() => setNewPf("")}>
            + New portfolio
          </div>
        ) : (
          <input
            autoFocus
            className="field"
            style={{ marginTop: 8, padding: "7px 9px" }}
            value={newPf}
            onChange={(e) => setNewPf(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") createPf();
              if (e.key === "Escape") setNewPf(null);
            }}
            onBlur={createPf}
            placeholder="name + Enter"
          />
        )}
        {data.syncEnabled && data.user && (
          <div className="add" onClick={() => setShowJoin(true)} title="Join with an invite code">
            ↳ Join shared
          </div>
        )}

        {data.syncEnabled && data.user && (
          <div className="side-account">
            <div className="note-dim acct-email">
              {data.syncing ? "syncing…" : `☁ ${data.user.email}`}
            </div>
            <div className="add" style={{ borderStyle: "solid" }} onClick={() => data.signOut()}>
              Sign out
            </div>
          </div>
        )}
      </aside>

      <main className="main">
        <div className="cmd">
          <span className="caret">›</span>
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") runCommand(filter);
            }}
            placeholder="type to filter rails · new <name> · add"
          />
          <span className="hint">
            <b>new</b> portfolio · <b>add</b> trade
          </span>
          <button
            className="btn"
            onClick={data.marketRefresh}
            disabled={data.refreshing}
            title="Fetch live prices + FX"
          >
            {data.refreshing ? "↻ …" : "↻ Refresh"}
          </button>
          {canShare && (
            <button
              className="btn"
              onClick={() => setShowShare(true)}
              title={isOwner ? "Share this portfolio" : "Members & leave"}
            >
              ⛬ {isOwner ? "Share" : "Members"}
            </button>
          )}
          {selectedPf && (
            <button className="btn" onClick={() => setShowImport(true)} title="Import trades from a CSV">
              ⇪ Import
            </button>
          )}
          <button className="btn primary" onClick={() => setShowForm(true)}>
            + Trade
          </button>
        </div>

        {selectedPf && (
          <div className="tabs">
            <button className={view === "rails" ? "on" : ""} onClick={() => setView("rails")}>
              Rails
            </button>
            <button className={view === "stats" ? "on" : ""} onClick={() => setView("stats")}>
              Stats
            </button>
          </div>
        )}

        {selectedPf ? (
          view === "stats" ? (
            <StatsView portfolioId={selectedPf.id} portfolioName={selectedPf.name} fx={data.fx} />
          ) : (
          <>
            <div className="totals">
              <div className="t">
                <div className="l">{selectedPf.name} · value</div>
                <div className="b">{fmtAud(data.totals?.totalAud ?? 0)}</div>
              </div>
              <div className="t">
                <div className="l">Day P&L</div>
                <div className={`b ${classForPnl(data.totals?.dayPnlAud)}`}>
                  {fmtAudSigned(data.totals?.dayPnlAud ?? 0)}
                </div>
              </div>
              <div className="t">
                <div className="l">Unrealized</div>
                <div className={`b ${classForPnl(data.totals?.unrealizedAud)}`}>
                  {fmtAudSigned(data.totals?.unrealizedAud ?? 0)}
                </div>
              </div>
              <div className="t">
                <div className="l">Open risk → stops</div>
                <div className="b risk">{fmtAud(data.totals?.riskAud ?? 0)}</div>
              </div>
            </div>
            <div
              className="note-dim"
              style={{ padding: "0 4px 10px", display: "flex", justifyContent: "space-between", alignItems: "center" }}
            >
              <span>
                {data.refreshing ? "updating prices…" : `prices ${ago(data.lastUpdated)}`}
                {data.marketError ? <span className="risk"> · {data.marketError}</span> : null}
              </span>
              <label className="show-closed">
                <input
                  type="checkbox"
                  checked={data.showClosed}
                  onChange={(e) => data.setShowClosed(e.target.checked)}
                />
                Show closed
              </label>
            </div>

            <RailYard
              rows={data.rows}
              selectedId={detailId}
              onSelect={setDetailId}
              filter={filter}
              onAdd={() => setShowForm(true)}
            />
          </>
          )
        ) : (
          <div className="empty">
            <b>No portfolio yet.</b>
            <p className="muted">Create one to get started.</p>
            <button className="btn primary" style={{ marginTop: 12 }} onClick={() => setNewPf("")}>
              + New portfolio
            </button>
          </div>
        )}
      </main>

      {showForm && data.selectedId && (
        <TradeForm
          portfolioId={data.selectedId}
          onClose={() => setShowForm(false)}
          onDone={(pid) => {
            setShowForm(false);
            data.refresh();
            data.marketRefresh();
            setDetailId(pid);
          }}
        />
      )}
      {detailRow && (
        <PositionDetail row={detailRow} onClose={() => setDetailId(null)} onChanged={data.refresh} />
      )}

      {showShare && selectedPf && data.user && (
        <ShareDialog
          portfolio={selectedPf}
          userId={data.user.id}
          isOwner={isOwner}
          onClose={() => setShowShare(false)}
          onChanged={data.syncNow}
        />
      )}
      {showJoin && (
        <JoinDialog
          onClose={() => setShowJoin(false)}
          onJoin={async (code) => {
            const res = await data.joinPortfolio(code);
            if (res.portfolioId) data.select(res.portfolioId);
            return res;
          }}
        />
      )}
      {showImport && data.selectedId && (
        <ImportDialog
          portfolioId={data.selectedId}
          onClose={() => setShowImport(false)}
          onDone={() => {
            data.refresh();
            data.marketRefresh();
          }}
        />
      )}

      {data.toasts.length > 0 && (
        <div className="toasts">
          {data.toasts.map((t) => {
            const row = data.rows.find((x) => x.position.id === t.positionId);
            return (
              <div key={t.id} className={`toast ${t.type === "stop" ? "stop" : "tp"}`}>
                <div className="toast-h">
                  🔔 {t.symbol} · {alertLabel(t.type)} hit
                </div>
                <div className="toast-b">
                  price {t.price} crossed {t.threshold}
                </div>
                <div className="toast-actions">
                  {row && (
                    <button
                      className="btn micro primary"
                      onClick={() =>
                        setConfirmSale({ row, level: t.type as "tp1" | "tp2" | "stop", price: t.threshold, toastId: t.id })
                      }
                    >
                      Log sale
                    </button>
                  )}
                  <button className="btn micro ghost" onClick={() => data.dismissToast(t.id)}>
                    Dismiss
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {confirmSale && (
        <ConfirmSaleDialog
          row={confirmSale.row}
          level={confirmSale.level}
          defaultPrice={confirmSale.price}
          onClose={() => setConfirmSale(null)}
          onDone={() => {
            data.dismissToast(confirmSale.toastId);
            data.refresh();
            data.marketRefresh();
            setConfirmSale(null);
          }}
        />
      )}
    </div>
  );
}

export default App;
