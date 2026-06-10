// Domain types — mirror the SQLite schema (src-tauri/migrations/0001_init.sql).
// SQLite returns booleans as 0/1 integers.

export type AssetClass = "equity" | "crypto";
export type Direction = "long" | "short";
export type PositionStatus = "open" | "closed";
export type CostMethod = "average" | "fifo";
export type TxSide = "buy" | "sell";
export type AlertType = "stop" | "tp1" | "tp2" | "custom";
export type AlertTrigger = "crosses_above" | "crosses_below";
export type AlertStatus = "armed" | "triggered" | "cancelled";

export interface Currency {
  code: string;
  name: string;
  is_crypto: number;
  decimals: number;
}

export interface Instrument {
  id: string;
  symbol: string;
  name: string | null;
  asset_class: AssetClass;
  exchange_mic: string | null;
  native_currency_code: string;
  yahoo_symbol: string | null;
  coingecko_id: string | null;
  lot_size: number | null;
  created_at: string;
}

export interface Portfolio {
  id: string;
  user_id: string | null;
  name: string;
  reporting_currency_code: string;
  is_archived: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface Position {
  id: string;
  portfolio_id: string;
  instrument_id: string;
  direction: Direction;
  status: PositionStatus;
  cost_method: CostMethod;
  stop_price: number | null;
  tp1_price: number | null;
  tp1_qty_pct: number | null;
  tp2_price: number | null;
  tp2_qty_pct: number | null;
  opened_at: string | null;
  closed_at: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

export interface Transaction {
  id: string;
  position_id: string;
  portfolio_id: string;
  side: TxSide;
  quantity: number;
  price: number;
  fee: number;
  fee_currency_code: string | null;
  trade_currency_code: string;
  executed_at: string;
  fx_rate_to_aud: number | null;
  external_ref: string | null;
  content_hash: string | null;
  note: string | null;
  created_at: string;
}

export type MemberRole = "owner" | "editor";

export interface PortfolioMember {
  portfolio_id: string;
  user_id: string;
  role: MemberRole;
  email: string | null;
  joined_at: string | null;
}

export interface Alert {
  id: string;
  position_id: string;
  alert_type: AlertType;
  threshold_price: number;
  direction_trigger: AlertTrigger;
  status: AlertStatus;
  armed_at: string;
  triggered_at: string | null;
  triggered_price: number | null;
  notified_at: string | null;
}
