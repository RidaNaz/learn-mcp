/**
 * KpiCards: a row of headline numbers (step 19).
 *
 * The model picks this screen for "how did we do?" questions: a few figures,
 * each with its change against the period before. It draws only what the tool
 * returned, so a card the tool left out is simply not shown. Names and notes
 * come from the database and are rendered by React as text, never as HTML.
 */
import type { KpiCardsData } from "../../src/widget-data.ts";
import { Frame, useWidget } from "../shared/host.tsx";
import { changeLabel, kpiValue } from "../shared/format.ts";

export function KpiCards() {
  const state = useWidget<KpiCardsData>("Stockroom KPI cards");
  const data = state.data;

  return (
    <Frame title={data?.title ?? "Key figures"} state={state}>
      {data ? (
        <>
          {data.period ? (
            <p className="muted">
              {data.period.from} to {data.period.to}
            </p>
          ) : null}
          {data.cards.length === 0 ? (
            <p>Nothing to show for this period.</p>
          ) : (
            <div className="kpis">
              {data.cards.map((c) => {
                const change = changeLabel(c.change_pct);
                return (
                  <section key={c.label} className="kpi" aria-label={c.label}>
                    <h2>{c.label}</h2>
                    <p className="kpi-value">{kpiValue(c)}</p>
                    {c.unit === "text" || c.change_pct === undefined ? null : <p className={`kpi-change ${change.tone}`}>{change.text}</p>}
                    {c.note ? <p className="muted">{c.note}</p> : null}
                  </section>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </Frame>
  );
}
