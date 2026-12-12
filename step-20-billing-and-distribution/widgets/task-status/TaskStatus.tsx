/**
 * TaskStatus: a sales report's progress, then the finished report (step 14).
 *
 * It shows for generate_sales_report. The tool's result names the report;
 * the widget then calls get_report_status through the host every few seconds
 * (with the user's own sign-in, so the server checks the company each time)
 * until the report is built or has ended. The progress bar comes from the
 * Workflow step the report is on, never from a timer. A long report that
 * waits for confirmation shows Run and Cancel buttons (confirm_sales_report).
 * The same tools work in apps without MCP tasks, so this widget does too.
 */
import { useEffect, useState } from "react";
import { Frame, callTool, useWidget } from "../shared/host.tsx";
import { pkr, reportProgress } from "../shared/format.ts";

interface ReportEntry {
  report_id: string;
  from_month: string;
  to_month: string;
  as_of: string;
  order_count: number | null;
  state: string;
  current_step: string;
  reason: string | null;
  next_step: string;
  started_by_you: boolean;
  summary: {
    orders: number;
    revenue: number;
    by_month: Array<{ month: string; orders: number; revenue: number }>;
    top_products: Array<{ name: string; revenue: number }>;
    top_customers: Array<{ name: string; revenue: number }>;
  } | null;
}

/** States after which nothing changes by itself any more. */
const SETTLED = new Set(["awaiting_approval", "published", "refused", "expired", "failed", "cancelled"]);
const POLL_MS = 4000;

export function TaskStatus() {
  const state = useWidget<{ report_id?: string }>("Stockroom report status");
  const reportId = state.data?.report_id;
  const [report, setReport] = useState<ReportEntry | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!state.app) return;
    const app = state.app;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      // Without an ID (an app that ran the tool as a task), the latest report is the one just started.
      const { data, error: failed } = await callTool<{ reports: ReportEntry[] }>(app, "get_report_status", reportId ? { report_id: reportId } : {});
      if (stop) return;
      if (failed) setError(failed);
      const latest = data?.reports[0] ?? null;
      if (latest) {
        setReport(latest);
        setError(null);
      }
      if (!latest || !SETTLED.has(latest.state)) timer = setTimeout(poll, POLL_MS);
    };
    if (!state.waiting && !state.error) void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [state.app, state.waiting, state.error, reportId]);

  async function answer(confirm: boolean) {
    if (!state.app || !report) return;
    setBusy(true);
    const { error: failed } = await callTool(state.app, "confirm_sales_report", { report_id: report.report_id, confirm });
    setBusy(false);
    if (failed) setError(failed);
    else setReport({ ...report, state: confirm ? "running" : "cancelled", current_step: confirm ? "confirmed" : "cancelled", reason: confirm ? null : "Cancelled: you chose not to run this report." });
  }

  const progress = report ? reportProgress(report) : null;
  return (
    <Frame title="Sales report" state={state}>
      {!report && !error ? <p className="muted">Starting the report…</p> : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
      {report && progress ? (
        <>
          <p className="muted">
            {report.from_month} to {report.to_month} (orders up to {report.as_of}): <strong>{report.state.replace("_", " ")}</strong>
          </p>
          <progress max={progress.total} value={progress.done} aria-label="Report progress" style={{ width: "100%" }} />
          <p className="muted">{progress.label}</p>
          {report.state === "awaiting_confirmation" && report.started_by_you ? (
            <div className="row">
              <span className="grow">
                This report covers more than 12 months ({report.order_count ?? "?"} orders). Run it?
              </span>
              <button type="button" disabled={busy} onClick={() => void answer(true)}>Run it</button>
              <button type="button" disabled={busy} onClick={() => void answer(false)}>Cancel</button>
            </div>
          ) : null}
          {report.reason ? <p className={report.state === "cancelled" ? "muted" : "error"}>{report.reason}</p> : null}
          {report.summary ? (
            <>
              <p className="ok">
                {report.summary.orders} orders, {pkr(report.summary.revenue)} in all.
              </p>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Month</th>
                    <th scope="col" className="num">Orders</th>
                    <th scope="col" className="num">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {report.summary.by_month.map((m) => (
                    <tr key={m.month}>
                      <td>{m.month}</td>
                      <td className="num">{m.orders}</td>
                      <td className="num">{pkr(m.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="muted">Top products: {report.summary.top_products.slice(0, 3).map((p) => `${p.name} (${pkr(p.revenue)})`).join(", ")}</p>
              <p className="muted">Top customers: {report.summary.top_customers.slice(0, 3).map((c) => `${c.name} (${pkr(c.revenue)})`).join(", ")}</p>
            </>
          ) : null}
          <p className="muted">{report.next_step}</p>
        </>
      ) : null}
    </Frame>
  );
}
