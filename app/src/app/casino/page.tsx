"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";
import { Transaction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import BN from "bn.js";
import { useCasinoState } from "@/hooks/use-vault";
import {
  buildPlaceDiceBetIx,
  computeDicePayout,
  lamportsToSol,
  solToLamports,
} from "@/lib/csol-sdk";
import { Card, StatCard, Button, Input, Pill } from "@/components/ui";
import { BetHistory } from "@/components/bet-history";

export default function CasinoPage() {
  const { state: casino } = useCasinoState(3000);
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();

  const [betAmount, setBetAmount] = useState("0.1");
  const [target, setTarget] = useState(50);
  const [betOver, setBetOver] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [solBalance, setSolBalance] = useState(0);

  useEffect(() => {
    if (!publicKey) return;
    const refresh = async () => {
      const bal = await connection.getBalance(publicKey);
      setSolBalance(bal / LAMPORTS_PER_SOL);
    };
    refresh();
    const id = setInterval(refresh, 5000);
    return () => clearInterval(id);
  }, [publicKey, connection]);

  const numericBet = Number(betAmount) || 0;
  const betLamports = solToLamports(numericBet);
  const { winProbability, multiplier, maxPayout } = computeDicePayout(
    betLamports,
    target,
    betOver
  );
  const payoutSol = lamportsToSol(maxPayout);

  async function place() {
    if (!publicKey || !casino || !numericBet) return;
    setBusy(true);
    setStatus("Placing bet…");
    const currentBetId = casino.betCounter;
    try {
      const clientSeed = new Uint8Array(32);
      crypto.getRandomValues(clientSeed);
      const ix = await buildPlaceDiceBetIx(
        publicKey,
        betLamports,
        target,
        betOver,
        clientSeed,
        currentBetId
      );
      const tx = new Transaction().add(ix);
      const sig = await sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");
      setStatus(`Bet placed · auto-settling…`);

      // Auto-settle via backend
      const res = await fetch("/api/settle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          player: publicKey.toBase58(),
          betId: currentBetId.toString(),
        }),
      });
      const json = await res.json();
      if (json.settled) {
        setStatus(
          `Settled · server seed ${(json.serverSeed as string).slice(0, 12)}… · ${
            (json.signature as string).slice(0, 8)
          }…${json.sweepSignature ? " · revenue swept" : ""}`
        );
      } else {
        setStatus(`Settlement failed: ${json.error ?? "unknown"}`);
      }
    } catch (e: unknown) {
      setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const bankroll = casino ? lamportsToSol(casino.bankroll) : 0;
  const totalGross = casino ? lamportsToSol(casino.totalGrossRevenue) : 0;
  const pending = casino ? lamportsToSol(casino.pendingGrossRevenue) : 0;
  const totalWagered = casino ? lamportsToSol(casino.totalWagered) : 0;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 w-full">
      <div className="flex items-start justify-between mb-6 sm:mb-8 gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Dice</h1>
          <p className="text-text-secondary mt-1 text-sm sm:text-base">
            2.5% house edge · every losing bet feeds cSOL NAV via revenue sweep.
          </p>
        </div>
        <Pill status="brand">cSOL bankroll</Pill>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-6 sm:mb-8">
        <StatCard label="Bankroll" value={`${bankroll.toFixed(3)} SOL`} />
        <StatCard
          label="Total Wagered"
          value={`${totalWagered.toFixed(3)} SOL`}
        />
        <StatCard
          label="Cumulative Revenue"
          value={`${totalGross.toFixed(4)} SOL`}
          status="success"
        />
        <StatCard
          label="Pending Sweep"
          value={`${pending.toFixed(4)} SOL`}
          hint="→ vault NAV"
          status={pending > 0 ? "warning" : undefined}
        />
      </div>

      <div className="grid lg:grid-cols-[1fr_420px] gap-4 sm:gap-6">
        {/* Left: dice visualization */}
        <Card>
          <h3 className="font-medium mb-6">Set your bet</h3>

          {/* Bet over/under toggle */}
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-bg-tertiary mb-6">
            <button
              onClick={() => setBetOver(false)}
              className={
                "py-2 text-sm font-medium rounded-md transition-colors " +
                (!betOver
                  ? "bg-bg-secondary text-text-primary"
                  : "text-text-secondary hover:text-text-primary")
              }
            >
              Roll under {target}
            </button>
            <button
              onClick={() => setBetOver(true)}
              className={
                "py-2 text-sm font-medium rounded-md transition-colors " +
                (betOver
                  ? "bg-bg-secondary text-text-primary"
                  : "text-text-secondary hover:text-text-primary")
              }
            >
              Roll over {target}
            </button>
          </div>

          {/* Target slider */}
          <div>
            <div className="flex justify-between text-sm mb-3">
              <span className="text-text-muted">Target</span>
              <span className="font-mono tabular-nums text-2xl font-semibold">
                {target}
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={98}
              value={target}
              onChange={(e) => setTarget(Number(e.target.value))}
              className="w-full accent-brand"
            />
            <div className="flex justify-between text-xs text-text-muted mt-1">
              <span>1</span>
              <span>98</span>
            </div>
          </div>

          {/* Probability visualization */}
          <div className="mt-8 relative h-10 rounded-lg bg-bg-tertiary overflow-hidden">
            <div
              className="absolute inset-y-0 bg-brand/30"
              style={{
                left: betOver ? `${target}%` : "0%",
                right: betOver ? "0%" : `${100 - target}%`,
              }}
            />
            <div
              className="absolute inset-y-0 w-0.5 bg-brand"
              style={{ left: `${target}%` }}
            />
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="text-xs font-medium text-text-secondary">
                Win range: {betOver ? `${target}–98` : `1–${target - 1}`}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 sm:gap-4 mt-6 pt-6 border-t border-border-secondary/20">
            <div>
              <div className="text-xs text-text-muted">Win chance</div>
              <div className="text-lg font-semibold tabular-nums mt-1">
                {(winProbability * 100).toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-xs text-text-muted">Multiplier</div>
              <div className="text-lg font-semibold tabular-nums mt-1 text-brand">
                {multiplier.toFixed(3)}x
              </div>
            </div>
            <div>
              <div className="text-xs text-text-muted">Max payout</div>
              <div className="text-lg font-semibold tabular-nums mt-1 text-success">
                {payoutSol.toFixed(4)} SOL
              </div>
            </div>
          </div>
        </Card>

        {/* Right: place bet */}
        <Card className="h-fit lg:sticky lg:top-24">
          <h3 className="font-medium mb-4">Wager</h3>

          <div>
            <div className="flex justify-between text-xs mb-1.5">
              <span className="text-text-muted">Bet amount</span>
              <button
                onClick={() => setBetAmount(String(Math.min(solBalance, 1)))}
                className="text-brand hover:text-brand-hover text-xs"
              >
                Max: {Math.min(solBalance, 1).toFixed(4)} SOL
              </button>
            </div>
            <Input
              type="number"
              value={betAmount}
              onChange={setBetAmount}
              placeholder="0.10"
              suffix="SOL"
            />
            <div className="flex gap-2 mt-2">
              {["0.01", "0.1", "0.5", "1"].map((v) => (
                <button
                  key={v}
                  onClick={() => setBetAmount(v)}
                  className="flex-1 py-1.5 text-xs rounded-md bg-bg-tertiary hover:bg-bg-quaternary text-text-secondary"
                >
                  {v}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 p-3 rounded-lg bg-bg-tertiary/50 text-xs text-text-secondary space-y-1.5">
            <div className="flex justify-between">
              <span>House edge</span>
              <span className="text-text-primary font-medium">2.5%</span>
            </div>
            <div className="flex justify-between">
              <span>Profit on win</span>
              <span className="text-success font-medium tabular-nums">
                +{(payoutSol - numericBet).toFixed(4)} SOL
              </span>
            </div>
            <div className="flex justify-between">
              <span>Loss on lose</span>
              <span className="text-error font-medium tabular-nums">
                -{numericBet.toFixed(4)} SOL
              </span>
            </div>
          </div>

          <Button
            onClick={place}
            disabled={!publicKey || busy || !numericBet || !casino}
            className="w-full mt-5"
          >
            {!publicKey ? "Connect wallet" : busy ? "Placing…" : "Place bet"}
          </Button>

          {status && (
            <div
              className={
                "mt-3 text-xs px-3 py-2 rounded-md " +
                (status.startsWith("Error")
                  ? "bg-error-soft text-error"
                  : status.includes("placed")
                  ? "bg-brand-soft text-brand"
                  : "bg-success-soft text-success")
              }
            >
              {status}
            </div>
          )}

          <p className="text-[11px] text-text-muted mt-4 leading-relaxed">
            Phase 1 uses commit-reveal randomness with server-revealed seed.
            Bets auto-settle via `/api/settle` worker. Phase 3 upgrades to
            Switchboard VRF for full trustlessness.
          </p>
        </Card>
      </div>

      {/* Bet history feed */}
      <div className="mt-6">
        <BetHistory />
      </div>
    </div>
  );
}
