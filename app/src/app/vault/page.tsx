"use client";

import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useState } from "react";
import {
  Transaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  getAccount,
} from "@solana/spl-token";
import BN from "bn.js";
import { useVaultState } from "@/hooks/use-vault";
import {
  buildDepositIx,
  buildRedeemIx,
  findCsolMintPDA,
  lamportsToSol,
  navToFloat,
  solToLamports,
} from "@/lib/csol-sdk";
import { Card, StatCard, Button, Input, Pill } from "@/components/ui";

export default function VaultPage() {
  const { state: vault } = useVaultState(3000);
  const { connection } = useConnection();
  const { publicKey, sendTransaction } = useWallet();

  const [mode, setMode] = useState<"deposit" | "redeem">("deposit");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const [solBalance, setSolBalance] = useState(0);
  const [csolBalance, setCsolBalance] = useState(0);

  useEffect(() => {
    if (!publicKey) {
      setSolBalance(0);
      setCsolBalance(0);
      return;
    }
    const refresh = async () => {
      try {
        const sol = await connection.getBalance(publicKey);
        setSolBalance(sol / LAMPORTS_PER_SOL);
        const ata = await getAssociatedTokenAddress(findCsolMintPDA(), publicKey);
        try {
          const acc = await getAccount(connection, ata);
          setCsolBalance(Number(acc.amount) / LAMPORTS_PER_SOL);
        } catch {
          setCsolBalance(0);
        }
      } catch {
        /* noop */
      }
    };
    refresh();
    const id = setInterval(refresh, 5000);
    return () => clearInterval(id);
  }, [publicKey, connection]);

  const nav = vault ? navToFloat(vault.navPerCsol) : 1;
  const numericAmount = Number(amount) || 0;
  const preview =
    mode === "deposit"
      ? numericAmount / nav  // cSOL out
      : numericAmount * nav; // SOL out

  async function handleSubmit() {
    if (!publicKey || !numericAmount) return;
    setBusy(true);
    setStatus(null);
    try {
      const ix =
        mode === "deposit"
          ? await buildDepositIx(publicKey, solToLamports(numericAmount))
          : await buildRedeemIx(publicKey, solToLamports(numericAmount));
      const tx = new Transaction().add(ix);
      const sig = await sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");
      setStatus(`Confirmed · ${sig.slice(0, 8)}…`);
      setAmount("");
    } catch (e: unknown) {
      setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  const tvl = vault ? lamportsToSol(vault.totalSolDeposited) : 0;
  const buckets = vault
    ? [
        { name: "Liquidity Buffer", value: lamportsToSol(vault.liquidityBuffer), target: 0.15 },
        { name: "Base Yield",       value: lamportsToSol(vault.baseYieldAllocation), target: 0.45 },
        { name: "Activity",         value: lamportsToSol(vault.activityAllocation), target: 0.30 },
        { name: "Reserve",          value: lamportsToSol(vault.reserveSmoothing), target: 0.10 },
      ]
    : [];

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-10 w-full">
      <div className="flex items-start justify-between mb-6 sm:mb-8 gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">Vault</h1>
          <p className="text-text-secondary mt-1 text-sm sm:text-base">
            Deposit SOL, mint cSOL. NAV-based, instant redemption from liquidity buffer.
          </p>
        </div>
        <Pill status="brand">non-rebasing</Pill>
      </div>

      <div className="grid lg:grid-cols-[1fr_420px] gap-4 sm:gap-6">
        {/* Left: stats + buckets */}
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
            <StatCard label="TVL" value={`${tvl.toFixed(3)} SOL`} />
            <StatCard
              label="NAV"
              value={nav.toFixed(9)}
              status={nav > 1 ? "success" : undefined}
            />
            <StatCard
              label="cSOL Supply"
              value={vault ? lamportsToSol(vault.csolSupply).toFixed(3) : "0"}
            />
          </div>

          <Card>
            <div className="flex items-baseline justify-between mb-5">
              <h3 className="font-medium">Bucket Allocation</h3>
              <span className="text-xs text-text-muted">
                Target: 15 / 45 / 30 / 10 %
              </span>
            </div>
            <div className="space-y-4">
              {buckets.map((b) => {
                const pct = tvl > 0 ? (b.value / tvl) * 100 : b.target * 100;
                return (
                  <div key={b.name}>
                    <div className="flex justify-between text-sm mb-1.5">
                      <span className="text-text-secondary">{b.name}</span>
                      <span className="font-mono tabular-nums">
                        {b.value.toFixed(4)} SOL
                        <span className="text-text-muted ml-2">
                          ({pct.toFixed(1)}%)
                        </span>
                      </span>
                    </div>
                    <div className="h-1.5 bg-bg-tertiary rounded-full overflow-hidden">
                      <div
                        className="h-full bg-brand transition-all"
                        style={{ width: `${Math.min(pct, 100)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card>
            <h3 className="font-medium mb-3">Cumulative activity revenue</h3>
            <div className="text-3xl font-semibold text-success tabular-nums">
              +{vault ? lamportsToSol(vault.totalActivityRevenue).toFixed(6) : "0"} SOL
            </div>
            <p className="text-xs text-text-muted mt-2">
              Flows: gross → net capture (45%) → cSOL share (60%) → release rate (70%) → NAV.
              Smoothing reserve retains 30% for drawdown protection.
            </p>
          </Card>
        </div>

        {/* Right: deposit/redeem panel */}
        <Card className="h-fit lg:sticky lg:top-24">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-bg-tertiary mb-5">
            {(["deposit", "redeem"] as const).map((m) => (
              <button
                key={m}
                onClick={() => {
                  setMode(m);
                  setAmount("");
                  setStatus(null);
                }}
                className={
                  "py-2 text-sm font-medium rounded-md transition-colors " +
                  (mode === m
                    ? "bg-bg-secondary text-text-primary"
                    : "text-text-secondary hover:text-text-primary")
                }
              >
                {m === "deposit" ? "Deposit SOL" : "Redeem cSOL"}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            <div>
              <div className="flex justify-between text-xs mb-1.5">
                <span className="text-text-muted">
                  {mode === "deposit" ? "You deposit" : "You redeem"}
                </span>
                <button
                  onClick={() =>
                    setAmount(
                      String(mode === "deposit" ? solBalance : csolBalance)
                    )
                  }
                  className="text-brand hover:text-brand-hover text-xs"
                >
                  Max:{" "}
                  {(mode === "deposit" ? solBalance : csolBalance).toFixed(4)}
                </button>
              </div>
              <Input
                type="number"
                value={amount}
                onChange={setAmount}
                placeholder="0.00"
                suffix={mode === "deposit" ? "SOL" : "cSOL"}
              />
            </div>

            <div className="flex justify-center py-1">
              <div className="size-8 rounded-md bg-bg-tertiary grid place-items-center text-text-muted">
                ↓
              </div>
            </div>

            <div>
              <div className="text-xs text-text-muted mb-1.5">You receive</div>
              <div className="h-12 px-4 rounded-lg bg-bg-tertiary border border-border-secondary/40 flex items-center justify-between">
                <span className="font-mono tabular-nums text-text-primary">
                  {preview.toFixed(6)}
                </span>
                <span className="text-sm font-medium text-text-secondary">
                  {mode === "deposit" ? "cSOL" : "SOL"}
                </span>
              </div>
            </div>

            <div className="flex justify-between text-xs text-text-muted pt-1">
              <span>Rate</span>
              <span className="font-mono tabular-nums">
                1 cSOL = {nav.toFixed(9)} SOL
              </span>
            </div>

            <Button
              onClick={handleSubmit}
              disabled={!publicKey || busy || !numericAmount}
              className="w-full mt-3"
            >
              {!publicKey
                ? "Connect wallet"
                : busy
                ? "Submitting…"
                : mode === "deposit"
                ? `Deposit ${numericAmount || "—"} SOL`
                : `Redeem ${numericAmount || "—"} cSOL`}
            </Button>

            {status && (
              <div
                className={
                  "text-xs px-3 py-2 rounded-md " +
                  (status.startsWith("Error")
                    ? "bg-error-soft text-error"
                    : "bg-success-soft text-success")
                }
              >
                {status}
              </div>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
