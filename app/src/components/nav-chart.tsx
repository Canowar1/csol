"use client";

import dynamic from "next/dynamic";
import { useMemo } from "react";
import { useNavHistory } from "@/hooks/use-nav-history";
import { Card } from "./ui";

const ResponsiveContainer = dynamic(
  () => import("recharts").then((m) => m.ResponsiveContainer),
  { ssr: false }
);
const AreaChart = dynamic(() => import("recharts").then((m) => m.AreaChart), { ssr: false });
const Area = dynamic(() => import("recharts").then((m) => m.Area), { ssr: false });
const XAxis = dynamic(() => import("recharts").then((m) => m.XAxis), { ssr: false });
const YAxis = dynamic(() => import("recharts").then((m) => m.YAxis), { ssr: false });
const Tooltip = dynamic(() => import("recharts").then((m) => m.Tooltip), { ssr: false });
const CartesianGrid = dynamic(
  () => import("recharts").then((m) => m.CartesianGrid),
  { ssr: false }
);

export function NavChart() {
  const history = useNavHistory();

  const data = useMemo(
    () =>
      history.map((p) => ({
        time: p.t * 1000,
        nav: p.nav,
      })),
    [history]
  );

  const navStart = data[0]?.nav ?? 1;
  const navEnd = data[data.length - 1]?.nav ?? 1;
  const delta = ((navEnd - navStart) / navStart) * 100;

  return (
    <Card className="p-5">
      <div className="flex items-center justify-between mb-4">
        <div>
          <div className="text-xs uppercase tracking-wider text-text-muted">
            NAV per cSOL · 7d
          </div>
          <div className="mt-1 flex items-baseline gap-3">
            <span className="text-2xl font-semibold tabular-nums">
              {navEnd.toFixed(9)}
            </span>
            {data.length > 1 && (
              <span
                className={
                  "text-sm font-medium tabular-nums " +
                  (delta >= 0 ? "text-success" : "text-error")
                }
              >
                {delta >= 0 ? "+" : ""}
                {delta.toFixed(4)}%
              </span>
            )}
          </div>
        </div>
        {data.length < 2 && (
          <span className="text-xs text-text-muted">
            collecting data points…
          </span>
        )}
      </div>

      <div className="h-48 -mx-3 -mb-2">
        {data.length > 1 ? (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data} margin={{ top: 4, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="navFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#11B2BA" stopOpacity={0.4} />
                  <stop offset="100%" stopColor="#11B2BA" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#445371" strokeOpacity={0.15} strokeDasharray="2 4" vertical={false} />
              <XAxis
                dataKey="time"
                type="number"
                domain={["dataMin", "dataMax"]}
                scale="time"
                tickFormatter={(v) =>
                  new Date(v).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                }
                stroke="#7D7F82"
                fontSize={11}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                domain={["dataMin - 0.0000001", "dataMax + 0.0000001"]}
                tickFormatter={(v) => v.toFixed(7)}
                stroke="#7D7F82"
                fontSize={11}
                width={80}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                contentStyle={{
                  background: "var(--color-bg-tertiary)",
                  border: "1px solid var(--color-border-secondary)",
                  borderRadius: 8,
                  fontSize: 12,
                }}
                labelFormatter={(v) => new Date(v as number).toLocaleString()}
                formatter={(v) => [(v as number).toFixed(9), "NAV"]}
              />
              <Area
                type="monotone"
                dataKey="nav"
                stroke="#11B2BA"
                strokeWidth={2}
                fill="url(#navFill)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="h-full grid place-items-center text-text-muted text-sm">
            NAV history will appear here after a few polls.
          </div>
        )}
      </div>
    </Card>
  );
}
