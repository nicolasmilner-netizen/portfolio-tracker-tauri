import { useCallback, useEffect, useRef, useState } from "react";
import { inTauri } from "./db";
import * as repo from "./repo";
import { loadFxMap, type FxMap } from "./fx";
import { refreshMarketData } from "./provider";
import type { Portfolio } from "./types";
import type { EnrichedPosition, PortfolioTotals } from "./repo";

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
  /** Fetch live quotes + FX for the selected portfolio. */
  marketRefresh: () => void;
  refreshing: boolean;
  lastUpdated: string | null;
  marketError: string | null;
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

  // Initial load.
  useEffect(() => {
    if (!inTauri()) {
      setNotTauri(true);
      return;
    }
    (async () => {
      try {
        setFx(await loadFxMap());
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
  };
}
