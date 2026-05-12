"use client";

import { useEffect, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { fetchVaultState, navToFloat } from "@/lib/csol-sdk";

export interface NavPoint {
  t: number;          // unix seconds
  nav: number;        // NAV as float (e.g., 1.000047250)
  tvl: number;        // SOL
}

const STORAGE_KEY = "csol-nav-history-v1";
const MAX_POINTS = 7 * 24 * 12;       // 7 days × 24h × 12 (5-min granularity)
const POLL_MS = 15_000;                // 15s while page open
const MIN_GAP_S = 30;                  // dedupe points within 30s

/**
 * Polls vault NAV every 15s while the page is open and persists the rolling
 * 7-day window in localStorage. For production, replace with an indexer
 * (Helius webhooks → Postgres → /api/nav-history endpoint).
 */
export function useNavHistory() {
  const { connection } = useConnection();
  const [history, setHistory] = useState<NavPoint[]>([]);

  // Hydrate from localStorage
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) setHistory(JSON.parse(raw));
    } catch {
      /* ignore */
    }
  }, []);

  // Poll + persist
  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      try {
        const v = await fetchVaultState(connection);
        if (!v || cancelled) return;
        const point: NavPoint = {
          t: Math.floor(Date.now() / 1000),
          nav: navToFloat(v.navPerCsol),
          tvl: v.totalSolDeposited.toNumber() / 1e9,
        };

        setHistory((prev) => {
          const last = prev[prev.length - 1];
          if (last && point.t - last.t < MIN_GAP_S) return prev;
          const cutoff = point.t - 7 * 24 * 3600;
          const next = [...prev.filter((p) => p.t >= cutoff), point].slice(-MAX_POINTS);
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          } catch {
            /* ignore quota */
          }
          return next;
        });
      } catch {
        /* ignore */
      }
    };

    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [connection]);

  return history;
}
