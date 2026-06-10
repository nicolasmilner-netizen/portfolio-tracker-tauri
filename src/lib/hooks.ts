import { useCallback, useEffect, useState } from "react";
import { inTauri } from "./db";
import * as repo from "./repo";
import { loadFxMap, type FxMap } from "./fx";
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
}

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

  // Initial load.
  useEffect(() => {
    if (!inTauri()) {
      setNotTauri(true);
      return;
    }
    (async () => {
      try {
        const fxMap = await loadFxMap();
        setFx(fxMap);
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

  // Load rows for the current selection.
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

  const refresh = useCallback(() => setTick((t) => t + 1), []);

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
  };
}
