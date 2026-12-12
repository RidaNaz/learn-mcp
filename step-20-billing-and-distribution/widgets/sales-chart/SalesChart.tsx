/**
 * SalesChart: the get_sales_summary result as a bar chart (step 9).
 *
 * By month: vertical bars in time order. By product or customer: horizontal
 * bars, ranked. Drawn as plain SVG, with no chart library, to keep the page
 * small. The same numbers are in a table under the chart for screen readers
 * and anyone who wants the exact figures.
 */
import type { SalesSummary } from "../../src/widget-data.ts";
import { Frame, useWidget } from "../shared/host.tsx";
import { chartBars, niceMax, pkr, pkrShort, type ChartBar } from "../shared/format.ts";

export function SalesChart() {
  const state = useWidget<SalesSummary>("Stockroom sales chart");
  const summary = state.data;
  const bars = summary ? chartBars(summary) : [];
  const by = summary?.group_by ?? "month";

  return (
    <Frame title={`Sales by ${by}`} state={state}>
      {summary ? (
        <>
          <p className="muted">
            {summary.period.from} to {summary.period.to}: {summary.totals.orders} orders, {pkr(summary.totals.revenue)} in all.
          </p>
          {summary.projection?.length ? (
            <p className="muted">Dashed bars are a projection from the trend of your own earlier months, not a promise.</p>
          ) : null}
          {bars.length === 0 ? (
            <p>No sales in this period.</p>
          ) : by === "month" ? (
            <Columns bars={bars} />
          ) : (
            <Rows bars={bars} />
          )}
          {bars.length ? (
            <details>
              <summary>Show the numbers</summary>
              <table>
                <thead>
                  <tr>
                    <th scope="col">{by}</th>
                    <th scope="col" className="num">Revenue</th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {bars.map((b) => (
                    <tr key={b.label}>
                      <td>{b.label}</td>
                      <td className="num">{pkr(b.value)}</td>
                      <td>{b.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          ) : null}
        </>
      ) : null}
    </Frame>
  );
}

const W = 560;

/** Vertical bars, one per month, oldest on the left. */
function Columns({ bars }: { bars: ChartBar[] }) {
  const H = 220, left = 44, bottom = 28, top = 10;
  const max = niceMax(Math.max(...bars.map((b) => b.value)));
  const slot = (W - left) / bars.length;
  const y = (v: number) => top + (H - top - bottom) * (1 - v / max);
  const ticks = [0, max / 2, max];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Revenue by month, ${bars[0]!.label} to ${bars.at(-1)!.label}${bars.some((b) => b.projected) ? ", the last months projected" : ""}`}>
      {ticks.map((t) => (
        <g key={t}>
          <line className="axis" x1={left} x2={W} y1={y(t)} y2={y(t)} />
          <text x={left - 6} y={y(t) + 4} textAnchor="end">{pkrShort(t)}</text>
        </g>
      ))}
      {bars.map((b, i) => (
        <g key={b.label}>
          <rect className={b.projected ? "bar projected" : "bar"} x={left + i * slot + slot * 0.15} width={slot * 0.7} y={y(b.value)} height={Math.max(0, y(0) - y(b.value))} rx={2}>
            <title>{`${b.label}: ${pkr(b.value)} (${b.detail})`}</title>
          </rect>
          {/* With many months, label every other one so they don't overlap. */}
          {bars.length <= 12 || i % 2 === 0 ? (
            <text x={left + i * slot + slot / 2} y={H - 10} textAnchor="middle">{b.label.slice(2)}</text>
          ) : null}
        </g>
      ))}
    </svg>
  );
}

/** Horizontal bars, ranked, for products or customers (their names are long). */
function Rows({ bars }: { bars: ChartBar[] }) {
  const rowH = 24, labelW = 170, valueW = 64;
  const H = bars.length * rowH + 4;
  const max = niceMax(Math.max(...bars.map((b) => b.value)));
  const x = (v: number) => ((W - labelW - valueW) * v) / max;
  const short = (s: string) => (s.length > 26 ? `${s.slice(0, 25)}…` : s);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Revenue ranked, highest first: ${bars.length} rows`}>
      {bars.map((b, i) => (
        <g key={b.label} transform={`translate(0, ${i * rowH})`}>
          <text x={labelW - 8} y={16} textAnchor="end">{short(b.label)}</text>
          <rect className="bar" x={labelW} y={4} height={rowH - 8} width={Math.max(1, x(b.value))} rx={2}>
            <title>{`${b.label}: ${pkr(b.value)} (${b.detail})`}</title>
          </rect>
          <text x={labelW + x(b.value) + 6} y={16}>{pkrShort(b.value)}</text>
        </g>
      ))}
    </svg>
  );
}

