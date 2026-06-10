import { useCallback, useEffect, useRef, useState } from "react";
import { inTauri } from "./db";
import * as repo from "./repo";
import { loadFxMap, type FxMap } from "./fx";
import { refreshMarketData } from "./provider";
import { fireAlertNotifications } from "./alerts";
import { supabaseEnabled } from "./supabase";
import { setCloudUser } from "./cloud";
import { getCurrentUser, onAuthChange, signOut as authSignOut, type AuthUser } from "./auth";
import {
  syncOnLogin,
  pullAll,
  subscribeRealtime,
  unsubscribeRealtime,
  clearLocalUserData,
} from "./sync";
import { redeemInvite } from "./sharing";
import type { Portfolio } from "./types";
import type { EnrichedPosition, PortfolioTotals } from "./repo";

export interface Toast {
  id: string;
  positionId: string;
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
  memberCounts: Record<string, number>;
  selectedId: string | null;
  select: (id: string) => void;
  rows: EnrichedPosition[];
  totals: PortfolioTotals | null;
  showClosed: boolean;
  setShowClosed: (v: boolean) => void;
  fx: FxMap;
  refresh: () => void;
  marketRefresh: () => void;
  refreshing: boolean;
  lastUpdated: string | null;
  marketError: string | null;
  toasts: Toast[];
  dismissToast: (id: string) => void;
  // auth / sync
  syncEnabled: boolean;
  authReady: boolean;
  user: AuthUser | null;
  syncing: boolean;
  signOut: () => Promise<void>;
  syncNow: () => Promise<void>;
  joinPortfolio: (code: string) => Promise<{ error?: string; portfolioId?: string }>;
}

const POLL_MS = 90_000;

export function useAppData(): AppData {
  const [ready, setReady] = useState(false);
  const [notTauri, setNotTauri] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [portfolios, setPortfolios] = useState<Portfolio[]>([]);
  const [memberCounts, setMemberCounts] = useState<Record<string, number>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rows, setRows] = useState<EnrichedPosition[]>([]);
  const [totals, setTotals] = useState<PortfolioTotals | null>(null);
  const [fx, setFx] = useState<FxMap>({});
  const [tick, setTick] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [showClosed, setShowClosed] = useState(false);
  const [authReady, setAuthReady] = useState(!supabaseEnabled);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Initial local load.
  useEffect(() => {
    if (!inTauri()) {
      setNotTauri(true);
      return;
    }
    (async () => {
      try {
        setFx(await loadFxMap());
        await repo.repairCryptoYahooSymbols();
        await repo.backfillAlerts();
        const pf = await repo.listPortfolios();
        setPortfolios(pf);
        setSelectedId((cur) => cur ?? pf[0]?.id ?? null);
        setReady(true);
      } catch (e) {
        setError(String(e));
      }
    })();
  }, []);

  // Auth init.
  useEffect(() => {
    if (!supabaseEnabled) return;
    (async () => {
      setUser(await getCurrentUser());
      setAuthReady(true);
    })();
    const unsub = onAuthChange((u) => setUser(u));
    return unsub;
  }, []);

  // Re-read portfolio list on refresh.
  useEffect(() => {
    if (!ready) return;
    (async () => {
      const pf = await repo.listPortfolios();
      setPortfolios(pf);
      setSelectedId((cur) => (cur && pf.some((p) => p.id === cur) ? cur : pf[0]?.id ?? null));
      setMemberCounts(await repo.memberCounts());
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
        const r = await repo.listEnrichedPositions(selectedId, fx, { includeClosed: showClosed });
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
  }, [selectedId, fx, tick, ready, showClosed]);

  // Sync on login / clean on logout.
  const pullTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!supabaseEnabled || !ready) return;
    let active = true;
    (async () => {
      if (user) {
        setCloudUser(user.id);
        setSyncing(true);
        try {
          await syncOnLogin();
        } catch (e) {
          setMarketError(`Sync error: ${String(e)}`);
        }
        if (!active) return;
        subscribeRealtime(() => {
          if (pullTimer.current) clearTimeout(pullTimer.current);
          pullTimer.current = setTimeout(async () => {
            await pullAll();
            setTick((t) => t + 1);
          }, 800);
        });
        setSyncing(false);
        setTick((t) => t + 1);
      } else {
        unsubscribeRealtime();
        setCloudUser(null);
        await clearLocalUserData();
        setTick((t) => t + 1);
      }
    })();
    return () => {
      active = false;
      unsubscribeRealtime();
      if (pullTimer.current) {
        clearTimeout(pullTimer.current);
        pullTimer.current = null;
      }
    };
  }, [user, ready]);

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
              positionId: t.positionId,
              symbol: t.symbol,
              type: t.alertType,
              price: t.price,
              threshold: t.threshold,
            })),
            ...cur,
          ].slice(0, 6),
        );
      }
      setFx(await loadFxMap());
    } catch (e) {
      setMarketError(String(e));
    } finally {
      setRefreshing(false);
    }
  }, []);

  // Auto market refresh on selection + every POLL_MS.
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
  const signOut = useCallback(async () => {
    await authSignOut();
  }, []);
  const syncNow = useCallback(async () => {
    if (!supabaseEnabled) return;
    await pullAll();
    setTick((t) => t + 1);
  }, []);
  const joinPortfolio = useCallback(async (code: string) => {
    const res = await redeemInvite(code);
    if (res.error) return { error: res.error };
    await pullAll();
    setTick((t) => t + 1);
    return { portfolioId: res.portfolioId };
  }, []);

  return {
    ready,
    notTauri,
    error,
    portfolios,
    memberCounts,
    selectedId,
    select: setSelectedId,
    rows,
    totals,
    showClosed,
    setShowClosed,
    fx,
    refresh,
    marketRefresh,
    refreshing,
    lastUpdated,
    marketError,
    toasts,
    dismissToast,
    syncEnabled: supabaseEnabled,
    authReady,
    user,
    syncing,
    signOut,
    syncNow,
    joinPortfolio,
  };
}
