"use client";

import { useBetHistory } from "@/hooks/use-bet-history";
import { Card, Pill } from "./ui";
import { lamportsToSol } from "@/lib/csol-sdk";

function shortAddr(addr: string) {
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

export function BetHistory() {
  const { bets, loading } = useBetHistory(4000);

  return (
    <Card>
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-medium">Recent bets</h3>
        <span className="text-xs text-text-muted">
          {loading ? "loading…" : `${bets.length} on-chain`}
        </span>
      </div>

      {bets.length === 0 ? (
        <div className="py-8 text-center text-sm text-text-muted">
          No bets yet. Be the first.
        </div>
      ) : (
        <div className="-mx-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs uppercase tracking-wider text-text-muted">
                <th className="text-left font-medium py-2 px-2">Player</th>
                <th className="text-left font-medium py-2 px-2">Pick</th>
                <th className="text-right font-medium py-2 px-2">Bet</th>
                <th className="text-right font-medium py-2 px-2">Max win</th>
                <th className="text-right font-medium py-2 px-2">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[color:var(--color-border-secondary)]/20">
              {bets.map((b) => (
                <tr key={b.pda} className="text-text-secondary">
                  <td className="py-2.5 px-2 font-mono text-xs">
                    {shortAddr(b.player)}
                  </td>
                  <td className="py-2.5 px-2">
                    <span className="text-text-primary font-medium">
                      {b.betOver ? "Over" : "Under"} {b.target}
                    </span>
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                    {lamportsToSol(b.betAmount).toFixed(4)}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono tabular-nums text-text-primary">
                    {lamportsToSol(b.maxPayout).toFixed(4)}
                  </td>
                  <td className="py-2.5 px-2 text-right">
                    {b.settled ? (
                      <Pill status="success">settled</Pill>
                    ) : (
                      <Pill status="warning">pending</Pill>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
