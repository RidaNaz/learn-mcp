/**
 * ReorderForm: list_low_stock as a form. The products that need ordering are
 * grouped by supplier (one purchase order goes to one supplier), each with the
 * suggested quantity to edit. "Create draft order" calls create_purchase_order
 * through the host with the user's own sign-in. It only makes a DRAFT: nothing
 * is ordered until someone submits and approves it.
 */
import { useEffect, useMemo, useState } from "react";
import type { PurchaseOrderCardData, StockPageData, StockRow } from "../../src/widget-data.ts";
import { Frame, callTool, useWidget } from "../shared/host.tsx";
import { STATUS_LABEL, money, orderLines } from "../shared/format.ts";

export function ReorderForm() {
  const state = useWidget<StockPageData>("Stockroom reorder form");
  const { app, data, input } = state;
  const [rows, setRows] = useState<StockRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [qty, setQty] = useState<Record<string, string>>({});
  const [made, setMade] = useState<Record<string, PurchaseOrderCardData>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setRows(data.rows);
    setCursor(data.next_cursor);
    setPicked(Object.fromEntries(data.rows.map((r) => [r.sku, true])));
    setQty(Object.fromEntries(data.rows.map((r) => [r.sku, String(r.reorder_quantity)])));
  }, [data]);

  const groups = useMemo(() => {
    const by = new Map<string, StockRow[]>();
    for (const r of rows) by.set(r.supplier, [...(by.get(r.supplier) ?? []), r]);
    return [...by.entries()];
  }, [rows]);

  async function more() {
    if (!app || !cursor || !data) return;
    setLoading(true);
    setError(null);
    const { limit, cursor: _old, ...filters } = input;
    const page = await callTool<StockPageData>(app, data.tool, { ...filters, limit: Number(limit ?? 10), cursor });
    setLoading(false);
    if (page.error || !page.data) return setError(page.error ?? "No more products came back.");
    const extra = page.data.rows;
    setRows((before) => [...before, ...extra]);
    setCursor(page.data.next_cursor);
    setPicked((before) => ({ ...before, ...Object.fromEntries(extra.map((r) => [r.sku, true])) }));
    setQty((before) => ({ ...before, ...Object.fromEntries(extra.map((r) => [r.sku, String(r.reorder_quantity)])) }));
  }

  async function create(supplier: string, rows: StockRow[]) {
    if (!app) return;
    const lines = orderLines(rows, picked, qty);
    if (lines.length === 0) return setError("Tick at least one product and give a whole-number quantity.");
    setBusy(supplier);
    setError(null);
    const r = await callTool<PurchaseOrderCardData>(app, "create_purchase_order", { lines });
    setBusy(null);
    if (r.error || !r.data) return setError(r.error ?? "The order couldn't be created.");
    setMade((m) => ({ ...m, [supplier]: r.data! }));
  }

  return (
    <Frame title="Products to reorder" state={state}>
      {data ? (
        groups.length === 0 ? (
          <p>Nothing needs reordering.</p>
        ) : (
          <>
            <p className="muted">
              Showing {rows.length} of {data.matching} product(s) at or below their reorder point. A draft is not an order until it is submitted and approved.
            </p>
            {groups.map(([supplier, rows]) => (
              <section key={supplier} className="group" aria-label={supplier}>
                <h2>
                  {supplier} · lead time {rows[0]!.lead_time_days} days
                </h2>
                <table>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.sku}>
                        <td>
                          <input type="checkbox" aria-label={`Order ${r.name}`} checked={!!picked[r.sku]} onChange={(e) => setPicked({ ...picked, [r.sku]: e.target.checked })} />
                        </td>
                        <td>
                          {r.name} <span className="muted">({r.sku})</span>
                        </td>
                        <td>
                          <span className={`badge ${r.status}`}>{STATUS_LABEL[r.status]}</span> {r.on_hand} in stock, {r.on_order} on order
                        </td>
                        <td className="num">
                          <input className="qty" inputMode="numeric" aria-label={`Quantity of ${r.name}`} value={qty[r.sku] ?? ""} onChange={(e) => setQty({ ...qty, [r.sku]: e.target.value })} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {made[supplier] ? (
                  <p className="ok" role="status">
                    Draft {made[supplier]!.order.ref} created, total {money(made[supplier]!.order.total, made[supplier]!.currency)}. Ask in the chat to submit it.
                  </p>
                ) : (
                  <div className="row">
                    <button type="button" className="primary" onClick={() => create(supplier, rows)} disabled={busy !== null}>
                      {busy === supplier ? "Creating…" : "Create draft order"}
                    </button>
                  </div>
                )}
              </section>
            ))}
            {error ? (
              <p className="error" role="alert">
                {error}
              </p>
            ) : null}
            {cursor ? (
              <div className="row">
                <button type="button" onClick={more} disabled={loading || busy !== null}>
                  {loading ? "Loading…" : "Show more products"}
                </button>
              </div>
            ) : null}
          </>
        )
      ) : null}
    </Frame>
  );
}
