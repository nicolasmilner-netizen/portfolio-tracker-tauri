import { useCallback, useEffect, useRef, useState } from "react";
import { inTauri } from "./db";
import * as repo from "./repo";
import { loadFxMap, type FxMap } from "./fx";
import { refreshMarketData } from "./provider";
import { fireAlertNotifications } from "./alerts";
import type { Portfolio } from "./types";
import type { EnrichedPosition, PortfolioTotals } from "./repo";

export interface Toast {
  id: string;
  symbol: string;
  type: string;
  price: number;
  threshold: number;
}

export interface AppData {
  ready: boolean;
  notTauri: boolean;
  error: string | null;
  portfolios: Portfolio[];
  selectedId: string | null;
  select: (id: string) => void;
  rows: EnrichedPosition[];
  totals: PortfolioTotals | null;
  fx: FxMap;
  /** Re-read portfolios + positions from the DB. */
  refresh: () => void;
  /** Fetch live quotes + FX for the selected portfolio, then evaluate alerts. */
  marketRefresh: () => void;
  refreshing: boolean;
  lastUpdated: string | null;
  marketError: string | null;
  toasts: Toast[];
  dismissToast: (id: string) => void;
}

const POLL_MS = 90_000;

export function useAppData(): AppData {
  const [ready, setReady] = useState(false);
  const [notTauri, setNotTauri] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [portfolios, setPortfolios] = useState<Portfolio[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rows, setRows] = useState<EnrichedPosition[]>([]);
  const [totals, setTotals] = useState<PortfolioTotals | null>(null);
  const [fx, setFx] = useState<FxMap>({});
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);

  // Initial load.
  useEffect(() => {
    if (!inTauri()) {
      setNotTauri(true);
      return;
    }
    (async () => {
      try {
        setFx(await loadFxMap());
        await repo.backfillAlerts(); // arm alerts for pre-existing positions
        const pf = await repo.listPortfolios();
        setPortfolios(pf);
        setSelectedId((cur) => cur ?? pf[0]?.id ?? null);
        setReady(true);
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  // Re-read portfolio list on refresh.
  useEffect(() => {
    if (!ready) return;
    (async () => {
      const pf = await repo.listPortfolios();
      setPortfolios(pf);
      setSelectedId((cur) => (cur && pf.some((p) => p.id === cur) ? cur : pf[0]?.id ?? null));
    })();
  }, [tick, ready]);

  // Load rows for the current selection (re-runs when quotes/FX change).
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      if (!selectedId) {
        setRows([]);
        setTotals(null);
        return;
      }
      try {
        const r = await repo.listEnrichedPositions(selectedId, fx);
        if (cancelled) return;
        setRows(r);
        setTotals(repo.portfolioTotals(r, fx));
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedId, fx, tick, ready]);

  const doMarketRefresh = useCallback(async (pid: string | null) => {
    if (!pid) return;
    setRefreshing(true);
    setMarketError(null);
    try {
      const res = await refreshMarketData(pid);
      setLastUpdated(res.at);
      if (res.failed.length) setMarketError(`No data for: ${res.failed.join(", ")}`);

      const triggered = await repo.evaluateAlerts();
      if (triggered.length) {
        fireAlertNotifications(triggered);
        setToasts((cur) =>
          [
            ...triggered.map((t) => ({
              id: t.alertId,
              symbol: t.symbol,
              type: t.alertType,
              price: t.price,
              threshold: t.threshold,
            })),
            ...cur,
          ].slice(0, 6),
        );
      }

      setFx(await loadFxMap()); // new object → triggers a rows reload with fresh quotes + FX
    } catch (e) {
      setMarketError(String(e));
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Auto-refresh on selection + every POLL_MS.
  const selRef = useRef(selectedId);
  selRef.current = selectedId;
  useEffect(() => {
    if (!ready || !selectedId) return;
    let active = true;
    doMarketRefresh(selectedId);
    const iv = setInterval(() => {
      if (active) doMarketRefresh(selRef.current);
    }, POLL_MS);
    return () => {
      active = false;
      clearInterval(iv);
    };
  }, [selectedId, ready, doMarketRefresh]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const marketRefresh = useCallback(() => doMarketRefresh(selRef.current), [doMarketRefresh]);
  const dismissToast = useCallback((id: string) => {
    setToasts((cur) => cur.filter((t) => t.id !== id));
  }, []);

  return {
    ready,
    notTauri,
    error,
    portfolios,
    selectedId,
    select: setSelectedId,
    rows,
    totals,
    fx,
    refresh,
    marketRefresh,
    refreshing,
    lastUpdated,
    marketError,
    toasts,
    dismissToast,
  };
}
