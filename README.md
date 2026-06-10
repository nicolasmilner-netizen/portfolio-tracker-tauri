# Portfolio Tracker (Tauri)

A private, cross-platform (**Windows + macOS**) desktop app to track a personal trading portfolio —
TradingView-portfolio style. Log trades with **stop-loss and take-profit** levels, see live-ish prices
and **AUD-based P&L**, view candlestick **charts with your entry/stop/TP lines drawn on**, get **stop/TP
alerts**, and **log in to sync** your portfolios across devices.

Markets: **US / global equities, ASX, HK / Asian equities, and crypto.** Multi-currency, reported in AUD.

## Stack

- **Tauri v2** desktop shell (one codebase → Windows + macOS)
- **React 19 + TypeScript + Vite** frontend
- **TradingView Lightweight Charts** for candlesticks + entry/stop/TP price lines
- **SQLite** (tauri-plugin-sql) local cache; **Supabase** (Postgres + Auth + RLS + Realtime) for
  login + cross-device sync
- Market data behind a swappable `DataProvider` interface — **Yahoo** (free) in v1, **EODHD** drop-in later;
  **frankfurter.dev** for FX → AUD
- OS keychain for secrets; native notifications for alerts

## Data model

Transaction-sourced ledger: **transactions are the source of truth**; average cost and all P&L are
**derived in SQL views**. Prices stored in native currency, FX stored as dated pairs, AUD totals computed
on demand. Scale-in/out and partial take-profit (TP1 then TP2) fall out of the ledger naturally.

## Development

```bash
npm install              # if the npm cache is root-owned, add: --cache /tmp/npm-cache-ptt
npm run tauri dev        # run the desktop app (compiles Rust + serves the UI)
npm run build            # type-check + build the frontend
```

First Rust build pulls and compiles the Tauri crates (a few minutes); subsequent builds are fast.

## Status

Built in ordered, independently-runnable milestones (see the implementation plan):

- [x] **M0** — Scaffold (Tauri v2 + React/TS); both halves compile
- [x] **M1** — Data model: SQLite schema + migrations (tauri-plugin-sql), seeded currencies, DB layer + verification screen
- [x] **M2** — Manual CRUD (portfolios / positions / transactions) + derived P&L; "Railyard" UI (stop→target rails + command console), Warm Paper theme
- [x] **M3** — Live prices + FX: Rust fetchers (Yahoo quotes + frankfurter.dev FX), auto-refresh + manual Refresh, day P&L + AUD totals
- [x] **M4** — Candlestick chart (TradingView Lightweight Charts) in the position detail, with entry/stop/TP1/TP2 price lines; Rust `fetch_candles` (Yahoo OHLC)
- [x] **M5** — Stop/TP alerts: armed from each position's plan (unique per position+type), evaluated on every price refresh; native desktop notification + in-app toast on a crossing
- [x] **M6** — Supabase auth (email/password) + cross-device sync: first-login adoption (guarded), write-through on mutations, pull (upsert-then-remove-stale), realtime; RLS per user ← v1 release
- [x] **M8** — Shared portfolios: membership-based RLS, single-use invite codes (`create_invite` / `redeem_invite` RPCs), full collaborators (combined book), Share/Join/Members UI
- [x] **M7** — CSV import: PapaParse + auto-guessed column mapping + live preview + `content_hash` dedup; replayed chronologically into the ledger

Full plan: `~/.claude/plans/i-want-to-create-shiny-sparrow.md`.

### CSV import (M7)

**⇪ Import** on a portfolio opens a guided importer: pick a broker CSV → columns are auto-mapped (you can
correct them) → choose the date format + a default market → live preview → import. Each row becomes one
transaction; an occurrence-aware `content_hash` makes **re-importing the same file a no-op** while still
allowing genuinely-identical same-day fills. Trades replay in chronological order (buys before sells on a
tie) so a same-day round trip nets correctly. Long-only in v1 (broker exports don't carry direction).

This path was hardened after an adversarial review: strict ISO-8601 date parsing (no silent
local-timezone shifts / `new Date` coercion), time/year range validation, strict rejection of unrecognized
mapped markets, and a **durable pending-push set** (`sync_pending`, migration `0004`) so a position whose
cloud write fails is never deleted by a later pull and is retried automatically.

Deferred (post-v1): EU decimal-comma numbers (target brokers use `.`); de-duping the *same* trades
re-exported in a different date format/granularity (would need a broker trade-id — `external_ref` exists
but is unused); precise source-line numbers in the error report (counts are correct; labels count data
rows); progress/cancel UI for very large files.

### Shared portfolios (M8)

Any portfolio can be shared with other accounts. The owner generates a **single-use code**
(`create_invite`); whoever redeems it (`redeem_invite`) becomes a **full collaborator** — one combined
book everyone can add/edit/delete trades in. Access is enforced by **portfolio-membership RLS**
(`can_access_portfolio` = you own it OR you're a member), so solo portfolios are unaffected. Members
reconstruct any instrument they're missing from its deterministic id, so instruments stay per-user.

**Cloud setup:** run `supabase/schema_shared.sql` once in the Supabase SQL editor (after `schema.sql`).
The local app picks up its own migration (`0003`) automatically on next launch.

Known v1 limitations: if two members open the *same* instrument+direction in a shared book before a
sync, you may briefly see only one of the two until trades consolidate; deleting your account
cascade-removes trades you authored from shared books. Per-trade attribution isn't surfaced (the member
list is the social layer).

## Reference

A prior local-only Next.js portfolio tracker exists at `../Personal Portfolio Tracker/` — useful as a
reference for proven data-source usage (yahoo-finance2, CoinGecko, Frankfurter), the analytics math, and
the Drizzle schema. This Tauri app is a clean rebuild, not derived from it.
