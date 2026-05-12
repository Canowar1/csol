"use client";

import { useConnection } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";
import {
  VaultState,
  CasinoState,
  fetchVaultState,
  fetchCasinoState,
} from "@/lib/csol-sdk";

export function useVaultState(pollMs = 5000) {
  const { connection } = useConnection();
  const [state, setState] = useState<VaultState | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const s = await fetchVaultState(connection);
        if (!cancelled) {
          setState(s);
          setLoading(false);
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    };
    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [connection, pollMs]);

  return { state, loading };
}

export function useCasinoState(pollMs = 5000) {
  const { connection } = useConnection();
  const [state, setState] = useState<CasinoState | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const s = await fetchCasinoState(connection);
        if (!cancelled) {
          setState(s);
          setLoading(false);
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    };
    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [connection, pollMs]);

  return { state, loading };
}
