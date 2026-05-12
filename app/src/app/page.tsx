"use client";

import Link from "next/link";
import { useVaultState, useCasinoState } from "@/hooks/use-vault";
import { Card, StatCard, Button, Pill } from "@/components/ui";
import { NavChart } from "@/components/nav-chart";
import {
  computeImpliedApr,
  lamportsToSol,
  navToFloat,
} from "@/lib/csol-sdk";

export default function HomePage() {
  const { state: vault, loading } = useVaultState(4000);
  const { state: casino } = useCasinoState(4000);

  const tvl = vault ? lamportsToSol(vault.totalSolDeposited) : 0;
  const nav = vault ? navToFloat(vault.navPerCsol) : 1;
  const apr = vault ? computeImpliedApr(vault) : 0;
  const csolSupply = vault ? lamportsToSol(vault.csolSupply) : 0;
  const dailyVolume = casino ? lamportsToSol(casino.totalWagered) : 0;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 py-8 sm:py-12 w-full">
      <section className="py-8 sm:py-12">
        <Pill status="brand">Solana · activity-backed</Pill>
        <h1 className="mt-4 text-4xl sm:text-5xl lg:text-6xl font-semibold tracking-tight leading-[1.05]">
          The yield-bearing SOL that earns from{" "}
          <span className="text-brand">application activity</span>.
        </h1>
        <p className="mt-5 max-w-2xl text-text-secondary text-base sm:text-lg leading-relaxed">
          cSOL converts every wager, swap, and settlement into NAV growth.
          Base staking yield plus application revenue — wrapped in a single,
          non-rebasing SOL asset.
        </p>
        <div className="mt-8 flex flex-col sm:flex-row gap-3">
          <Link href="/vault">
            <Button className="w-full sm:w-auto">Deposit SOL → mint cSOL</Button>
          </Link>
          <Link href="/casino">
            <Button variant="secondary" className="w-full sm:w-auto">
              Try the dice game
            </Button>
          </Link>
        </div>
      </section>

      <section className="mt-8">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-sm uppercase tracking-wider text-text-muted">
            Live protocol state
          </h2>
          {loading ? (
            <Pill status="warning">syncing…</Pill>
          ) : vault ? (
            <Pill status="success">on-chain</Pill>
          ) : (
            <Pill status="error">vault not initialized</Pill>
          )}
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <StatCard
            label="TVL"
            value={`${tvl.toFixed(3)} SOL`}
            hint={`${csolSupply.toFixed(3)} cSOL in circulation`}
          />
          <StatCard
            label="NAV per cSOL"
            value={nav.toFixed(9)}
            hint="non-rebasing · grows over time"
            status={nav > 1 ? "success" : undefined}
          />
          <StatCard
            label="Implied APR"
            value={`${apr.toFixed(2)}%`}
            hint="from activity revenue only"
            status="success"
          />
          <StatCard
            label="Activity Volume"
            value={`${dailyVolume.toFixed(3)} SOL`}
            hint="cumulative dice wagering"
          />
        </div>
      </section>

      {/* NAV history chart */}
      <section className="mt-8">
        <NavChart />
      </section>

      <section className="mt-12 sm:mt-16 grid sm:grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
        <Card>
          <div className="text-xs uppercase tracking-wider text-brand">
            01 · Deposit
          </div>
          <h3 className="mt-2 text-lg font-medium">SOL → cSOL</h3>
          <p className="mt-2 text-sm text-text-secondary leading-relaxed">
            Deposit SOL into the vault, receive cSOL at the current NAV. No
            lockups, no rebases.
          </p>
        </Card>
        <Card>
          <div className="text-xs uppercase tracking-wider text-brand">
            02 · Earn
          </div>
          <h3 className="mt-2 text-lg font-medium">Two yield layers</h3>
          <p className="mt-2 text-sm text-text-secondary leading-relaxed">
            <span className="text-text-primary">Base yield</span> from SOL
            staking. <span className="text-text-primary">Activity yield</span>{" "}
            from house edge and SDK fees.
          </p>
        </Card>
        <Card>
          <div className="text-xs uppercase tracking-wider text-brand">
            03 · Compose
          </div>
          <h3 className="mt-2 text-lg font-medium">Use cSOL anywhere</h3>
          <p className="mt-2 text-sm text-text-secondary leading-relaxed">
            Play games with cSOL while it earns. Future: DeFi collateral,
            payment rail, prediction markets.
          </p>
        </Card>
      </section>

      <section className="mt-16">
        <Card className="border-brand-muted/30 bg-brand-soft/30">
          <div className="flex items-start gap-4">
            <div className="size-10 rounded-lg bg-brand grid place-items-center text-text-button font-semibold shrink-0">
              ⇡
            </div>
            <div>
              <h3 className="font-medium">A new asset class on Solana</h3>
              <p className="mt-1.5 text-sm text-text-secondary leading-relaxed">
                mSOL / JitoSOL = <strong>validator-side</strong> SOL
                productivity. cSOL = <strong>application-side</strong> SOL
                productivity. The first SOL wrapper whose yield comes from
                economic usage, not just consensus.
              </p>
            </div>
          </div>
        </Card>
      </section>
    </div>
  );
}
