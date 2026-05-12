"use client";

import { useEffect, useState } from "react";
import { useConnection } from "@solana/wallet-adapter-react";
import { PublicKey } from "@solana/web3.js";
import BN from "bn.js";
import { CASINO_PROGRAM_ID } from "@/lib/csol-sdk";

export interface BetRecord {
  pda: string;
  player: string;
  betId: BN;
  betAmount: BN;
  target: number;
  betOver: boolean;
  maxPayout: BN;
  settled: boolean;
  slotPlaced: BN;
}

/**
 * BetState discriminator: sha256("account:BetState").slice(0, 8)
 * Computed at load time (browser SubtleCrypto).
 */
let BET_DISC: Buffer | null = null;
async function getBetDiscriminator(): Promise<Buffer> {
  if (BET_DISC) return BET_DISC;
  const enc = new TextEncoder().encode("account:BetState");
  const buf = await crypto.subtle.digest(
    "SHA-256",
    enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength) as ArrayBuffer
  );
  BET_DISC = Buffer.from(new Uint8Array(buf).slice(0, 8));
  return BET_DISC;
}

function decodeBet(pda: PublicKey, data: Buffer): BetRecord {
  let o = 8;
  const player = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const betId = new BN(data.subarray(o, o + 8), "le");
  o += 8;
  const betAmount = new BN(data.subarray(o, o + 8), "le");
  o += 8;
  const target = data[o++];
  const betOver = data[o++] === 1;
  o += 32; // client_seed
  const maxPayout = new BN(data.subarray(o, o + 8), "le");
  o += 8;
  const settled = data[o++] === 1;
  const slotPlaced = new BN(data.subarray(o, o + 8), "le");
  return {
    pda: pda.toBase58(),
    player: player.toBase58(),
    betId,
    betAmount,
    target,
    betOver,
    maxPayout,
    settled,
    slotPlaced,
  };
}

export function useBetHistory(pollMs = 5000) {
  const { connection } = useConnection();
  const [bets, setBets] = useState<BetRecord[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const tick = async () => {
      try {
        const disc = await getBetDiscriminator();
        const accounts = await connection.getProgramAccounts(CASINO_PROGRAM_ID, {
          filters: [
            { dataSize: 109 }, // BetState::LEN = 8 + 32 + 8 + 8 + 1 + 1 + 32 + 8 + 1 + 8 + 1 + 1
            { memcmp: { offset: 0, bytes: disc.toString("base64"), encoding: "base64" } },
          ],
        });
        if (cancelled) return;
        const decoded = accounts
          .map((a) => decodeBet(a.pubkey, a.account.data))
          .sort((a, b) => b.slotPlaced.cmp(a.slotPlaced))
          .slice(0, 10);
        setBets(decoded);
        setLoading(false);
      } catch {
        setLoading(false);
      }
    };

    tick();
    const id = setInterval(tick, pollMs);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [connection, pollMs]);

  return { bets, loading };
}
