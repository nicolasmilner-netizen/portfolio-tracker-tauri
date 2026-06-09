import { useEffect, useState } from "react";
import { getDb, execute, select, inTauri } from "./lib/db";
import type { Currency } from "./lib/types";
import "./App.css";

interface DbInfo {
  schemaVersion: string;
  tables: string[];
  currencies: Currency[];
}

type SelfTest = { ok: boolean; lines: string[] } | null;

function App() {
  const [status, setStatus] = useState<"loading" | "ready" | "error" | "no-tauri">("loading");
  const [error, setError] = useState<string>("");
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [test, setTest] = useState<SelfTest>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (!inTauri()) {
      setStatus("no-tauri");
      return;
    }
    (async () => {
      try {
        await getDb();
        const meta = await select<{ value: string }>(
          "SELECT value FROM app_meta WHERE key = 'schema_version'",
        );
        const tables = await select<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_sqlx%' ORDER BY name",
        );
        const currencies = await select<Currency>(
          "SELECT * FROM currencies ORDER BY is_crypto, code",
        );
        setInfo({
          schemaVersion: meta[0]?.value ?? "?",
          tables: tables.map((t) => t.name),
          currencies,
        });
        setStatus("ready");
      } catch (e) {
        setError(String(e));
        setStatus("error");
      }
    })();
  }, []);

  async function runSelfTest() {
    setTesting(true);
    const lines: string[] = [];
    const P = "__selftest__";
    async function cleanup() {
      await execute("DELETE FROM transactions WHERE portfolio_id = $1", [P]);
      await execute("DELETE FROM positions WHERE portfolio_id = $1", [P]);
      await execute("DELETE FROM portfolios WHERE id = $1", [P]);
      await execute("DELETE FROM instruments WHERE id = $1", [`${P}:BTC`]);
    }
    try {
      await cleanup(); // remove any leftovers from a previous run

      await execute(
        "INSERT INTO portfolios (id, name, reporting_currency_code) VALUES ($1, $2, 'AUD')",
        [P, "Self-test"],
      );
      await execute(
        "INSERT INTO instruments (id, symbol, name, asset_class, native_currency_code, yahoo_symbol) VALUES ($1,$2,$3,'crypto','USD','BTC-USD')",
        [`${P}:BTC`, "BTC", "Bitcoin"],
      );
      const posId = `${P}-pos`;
      await execute(
        "INSERT INTO positions (id, portfolio_id, instrument_id, direction, status, stop_price, tp1_price, tp1_qty_pct, tp2_price, tp2_qty_pct) VALUES ($1,$2,$3,'long','open',55000,70000,50,85000,50)",
        [posId, P, `${P}:BTC`],
      );
      // Two buys (scale-in) + one partial sell (TP1).
      const txs: [string, string, number, number][] = [
        ["t1", "buy", 0.3, 58000],
        ["t2", "buy", 0.2, 63000],
        ["t3", "sell", 0.25, 70000],
      ];
      for (const [tid, side, qty, price] of txs) {
        await execute(
          "INSERT INTO transactions (id, position_id, portfolio_id, side, quantity, price, trade_currency_code, executed_at, fx_rate_to_aud) VALUES ($1,$2,$3,$4,$5,$6,'USD','2026-06-10T00:00:00Z',1.5)",
          [`${P}-${tid}`, posId, P, side, qty, price],
        );
      }

      const counts = await select<{ n: number }>(
        "SELECT COUNT(*) AS n FROM transactions WHERE portfolio_id = $1",
        [P],
      );
      const netQty = await select<{ q: number }>(
        "SELECT COALESCE(SUM(CASE side WHEN 'buy' THEN quantity ELSE -quantity END), 0) AS q FROM transactions WHERE position_id = $1",
        [posId],
      );
      lines.push(`Inserted portfolio + instrument + position + ${counts[0].n} transactions.`);
      lines.push(`Net open quantity (0.3 + 0.2 - 0.25) = ${netQty[0].q} (expect 0.25).`);
      lines.push("Round-trip read OK. Cleaning up...");
      await cleanup();
      lines.push("Cleanup done.");
      setTest({ ok: Math.abs(netQty[0].q - 0.25) < 1e-9, lines });
    } catch (e) {
      lines.push(`Error: ${String(e)}`);
      try {
        await cleanup();
      } catch {
        /* ignore */
      }
      setTest({ ok: false, lines });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>Portfolio Tracker</h1>
        <span className="tag">M1 · data layer</span>
      </header>

      <main className="panel">
        {status === "loading" && <p className="muted">Connecting to local database...</p>}

        {status === "no-tauri" && (
          <div className="card warn">
            <strong>Not running inside Tauri.</strong>
            <p className="muted">
              The SQLite layer needs the desktop runtime. Launch with{" "}
              <code>npm run tauri dev</code> rather than a plain browser.
            </p>
          </div>
        )}

        {status === "error" && (
          <div className="card error">
            <strong>Database error</strong>
            <pre>{error}</pre>
          </div>
        )}

        {status === "ready" && info && (
          <>
            <div className="card">
              <div className="row">
                <span className="dot ok" /> <strong>Database connected</strong>
                <span className="muted"> · schema v{info.schemaVersion}</span>
              </div>
              <div className="tables">
                {info.tables.map((t) => (
                  <span key={t} className="chip">
                    {t}
                  </span>
                ))}
              </div>
            </div>

            <div className="card">
              <strong>Currencies ({info.currencies.length})</strong>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Decimals</th>
                  </tr>
                </thead>
                <tbody>
                  {info.currencies.map((c) => (
                    <tr key={c.code}>
                      <td className="mono">{c.code}</td>
                      <td>{c.name}</td>
                      <td className="mono">{c.decimals}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="card">
              <div className="row spread">
                <strong>Round-trip self-test</strong>
                <button onClick={runSelfTest} disabled={testing}>
                  {testing ? "Running..." : "Run self-test"}
                </button>
              </div>
              {test && (
                <div className={test.ok ? "result ok" : "result bad"}>
                  {test.lines.map((l, i) => (
                    <div key={i}>{l}</div>
                  ))}
                  <div className="verdict">{test.ok ? "PASS" : "FAIL"}</div>
                </div>
              )}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

export default App;
