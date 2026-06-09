-- Portfolio Tracker — initial schema (SQLite local cache)
-- Transaction-sourced ledger: `transactions` are the source of truth.
-- Average cost and P&L are DERIVED in application code (see src/lib/portfolio),
-- not stored, so partial scale-out (TP1 then TP2) and averaging stay correct.
-- Money/quantity columns use NUMERIC affinity. Timestamps are ISO-8601 text (UTC).

-- ---------------------------------------------------------------------------
-- Reference data
-- ---------------------------------------------------------------------------
CREATE TABLE currencies (
  code       TEXT PRIMARY KEY,              -- ISO 4217, e.g. AUD/USD/HKD
  name       TEXT NOT NULL,
  is_crypto  INTEGER NOT NULL DEFAULT 0,
  decimals   INTEGER NOT NULL DEFAULT 2
);

INSERT INTO currencies (code, name, is_crypto, decimals) VALUES
  ('AUD', 'Australian Dollar', 0, 2),
  ('USD', 'US Dollar',         0, 2),
  ('HKD', 'Hong Kong Dollar',  0, 2),
  ('EUR', 'Euro',              0, 2),
  ('GBP', 'British Pound',     0, 2),
  ('JPY', 'Japanese Yen',      0, 0),
  ('CNY', 'Chinese Yuan',      0, 2),
  ('SGD', 'Singapore Dollar',  0, 2);

-- Dated FX rates: `rate` = units of quote per 1 base (e.g. base=USD, quote=AUD).
CREATE TABLE fx_rates (
  base_code   TEXT NOT NULL,
  quote_code  TEXT NOT NULL,
  rate        NUMERIC NOT NULL,
  rate_date   TEXT NOT NULL,                -- YYYY-MM-DD
  source      TEXT,
  PRIMARY KEY (base_code, quote_code, rate_date)
);

-- ---------------------------------------------------------------------------
-- Instruments + market data
-- ---------------------------------------------------------------------------
CREATE TABLE instruments (
  id                    TEXT PRIMARY KEY,   -- slug, e.g. us:AAPL, asx:DRO, hk:0700, crypto:BTC
  symbol                TEXT NOT NULL,       -- clean ticker, e.g. AAPL, DRO, 0700, BTC
  name                  TEXT,
  asset_class           TEXT NOT NULL,       -- equity | crypto
  exchange_mic          TEXT,                -- XNAS/XNYS/XASX/XHKG, NULL for crypto
  native_currency_code  TEXT NOT NULL,       -- -> currencies.code
  yahoo_symbol          TEXT,                -- provider symbol, e.g. DRO.AX, 0700.HK, BTC-USD
  coingecko_id          TEXT,                -- e.g. bitcoin
  lot_size              NUMERIC,             -- board lot (ASX/HK), NULL otherwise
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (symbol, exchange_mic)
);

-- Daily close history per instrument (native currency).
CREATE TABLE prices (
  instrument_id  TEXT NOT NULL,
  price_date     TEXT NOT NULL,             -- YYYY-MM-DD
  close          NUMERIC NOT NULL,
  source         TEXT,
  PRIMARY KEY (instrument_id, price_date)
);

-- Latest quote snapshot per instrument.
CREATE TABLE quotes (
  instrument_id  TEXT PRIMARY KEY,
  price          NUMERIC NOT NULL,
  change_pct     NUMERIC NOT NULL DEFAULT 0,
  prev_close     NUMERIC,
  as_of          TEXT NOT NULL,
  source         TEXT
);

-- ---------------------------------------------------------------------------
-- Portfolios / positions / transactions / alerts
-- ---------------------------------------------------------------------------
CREATE TABLE portfolios (
  id                       TEXT PRIMARY KEY,           -- uuid
  user_id                  TEXT,                       -- NULL until auth (M6)
  name                     TEXT NOT NULL,
  reporting_currency_code  TEXT NOT NULL DEFAULT 'AUD',
  is_archived              INTEGER NOT NULL DEFAULT 0,
  sort_order               INTEGER NOT NULL DEFAULT 0,
  created_at               TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at               TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Unique portfolio name per user (treat NULL user as local '').
CREATE UNIQUE INDEX ux_portfolio_user_name ON portfolios (IFNULL(user_id, ''), name);

CREATE TABLE positions (
  id             TEXT PRIMARY KEY,                     -- uuid
  portfolio_id   TEXT NOT NULL,
  instrument_id  TEXT NOT NULL,
  direction      TEXT NOT NULL DEFAULT 'long',         -- long | short
  status         TEXT NOT NULL DEFAULT 'open',         -- open | closed
  cost_method    TEXT NOT NULL DEFAULT 'average',      -- average | fifo (fifo = future)
  stop_price     NUMERIC,
  tp1_price      NUMERIC,
  tp1_qty_pct    NUMERIC,                              -- e.g. 50 = take 50% at TP1
  tp2_price      NUMERIC,
  tp2_qty_pct    NUMERIC,
  opened_at      TEXT,
  closed_at      TEXT,
  note           TEXT,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_positions_portfolio ON positions (portfolio_id);
-- At most one OPEN position per (portfolio, instrument, direction).
CREATE UNIQUE INDEX ux_positions_open
  ON positions (portfolio_id, instrument_id, direction)
  WHERE status = 'open';

CREATE TABLE transactions (
  id                   TEXT PRIMARY KEY,               -- uuid
  position_id          TEXT NOT NULL,
  portfolio_id         TEXT NOT NULL,                  -- denormalized for query speed
  side                 TEXT NOT NULL,                  -- buy | sell
  quantity             NUMERIC NOT NULL,               -- > 0
  price                NUMERIC NOT NULL,               -- per-unit, native currency
  fee                  NUMERIC NOT NULL DEFAULT 0,
  fee_currency_code    TEXT,
  trade_currency_code  TEXT NOT NULL,                  -- instrument native currency
  executed_at          TEXT NOT NULL,                  -- ISO-8601 timestamp (UTC)
  fx_rate_to_aud       NUMERIC,                        -- snapshot of native->AUD at fill
  external_ref         TEXT,                           -- broker trade id, if any
  content_hash         TEXT,                           -- dedup key for CSV import
  note                 TEXT,
  created_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ix_tx_position  ON transactions (position_id);
CREATE INDEX ix_tx_portfolio ON transactions (portfolio_id);
CREATE INDEX ix_tx_executed  ON transactions (executed_at);
CREATE UNIQUE INDEX ux_tx_hash ON transactions (content_hash) WHERE content_hash IS NOT NULL;

CREATE TABLE alerts (
  id                 TEXT PRIMARY KEY,                 -- uuid
  position_id        TEXT NOT NULL,
  alert_type         TEXT NOT NULL,                    -- stop | tp1 | tp2 | custom
  threshold_price    NUMERIC NOT NULL,                 -- native currency
  direction_trigger  TEXT NOT NULL,                    -- crosses_above | crosses_below
  status             TEXT NOT NULL DEFAULT 'armed',    -- armed | triggered | cancelled
  armed_at           TEXT NOT NULL DEFAULT (datetime('now')),
  triggered_at       TEXT,
  triggered_price    NUMERIC,
  notified_at        TEXT
);
CREATE INDEX ix_alerts_position ON alerts (position_id);
CREATE INDEX ix_alerts_status   ON alerts (status);

-- ---------------------------------------------------------------------------
-- App state (active portfolio, ui prefs, schema notes, ...)
-- ---------------------------------------------------------------------------
CREATE TABLE app_meta (
  key    TEXT PRIMARY KEY,
  value  TEXT
);
INSERT INTO app_meta (key, value) VALUES ('schema_version', '1');
