/**
 * OrdersTable: the list_orders result as a table (step 9).
 *
 * Two ways it calls our server back through the host (callServerTool):
 *   - "Show more" asks list_orders for the next page, with the SAME filters
 *     the model used (from ontoolinput) and the sealed next_cursor;
 *   - clicking an order asks get_order for its lines.
 * Both run with the user's own sign-in, so the server checks the company on
 * every call, exactly as when the model calls them. Text from the database
 * is rendered by React as text, never as HTML.
 */
import { Fragment, useEffect, useState } from "react";
import type { OrderDetailData, OrderRow, OrdersPage } from "../../src/widget-data.ts";
import { Frame, callTool, useWidget } from "../shared/host.tsx";
import { pkr } from "../shared/format.ts";

/** The list_orders filters to repeat on the next page (never the cursor or limit). */
const FILTERS = ["from", "to", "customer", "product"] as const;

export function OrdersTable() {
  const state = useWidget<OrdersPage>("Stockroom orders table");
  const { app, data, input } = state;
  const [rows, setRows] = useState<OrderRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, OrderDetailData | string>>({});
  const [error, setError] = useState<string | null>(null);

  // A new result from the model replaces the table.
  useEffect(() => {
    if (!data) return;
    setRows(data.orders);
    setCursor(data.next_cursor);
    setOpen(null);
  }, [data]);

  async function showMore() {
    if (!app || !cursor) return;
    setLoadingMore(true);
    setError(null);
    const args: Record<string, unknown> = { cursor, limit: Number(input.limit ?? 10) };
    for (const key of FILTERS) if (input[key] !== undefined) args[key] = input[key];
    const page = await callTool<OrdersPage>(app, "list_orders", args);
    setLoadingMore(false);
    if (page.error || !page.data) return setError(page.error ?? "No more orders came back.");
    setRows((before) => [...before, ...page.data!.orders]);
    setCursor(page.data.next_cursor);
  }

  async function toggle(ref: string) {
    if (open === ref) return setOpen(null);
    setOpen(ref);
    if (!app || details[ref]) return;
    const order = await callTool<OrderDetailData>(app, "get_order", { order_ref: ref });
    setDetails((d) => ({ ...d, [ref]: order.data ?? order.error ?? "This order couldn't be loaded." }));
  }

  const matching = data?.matching ?? 0;
  const filters = FILTERS.filter((k) => input[k] !== undefined).map((k) => `${k}: ${String(input[k])}`);

  return (
    <Frame title="Orders" state={state}>
      <p className="muted">
        {rows.length} of {matching} matching order{matching === 1 ? "" : "s"}, newest first
        {filters.length ? ` (${filters.join(", ")})` : ""}. Click an order to see its lines.
      </p>
      {rows.length === 0 ? (
        <p>No orders match.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Date</th>
                <th scope="col">Customer</th>
                <th scope="col">City</th>
                <th scope="col" className="num">Units</th>
                <th scope="col" className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((o) => (
                <Fragment key={o.order_ref}>
                  <tr
                    className="clickable"
                    tabIndex={0}
                    aria-expanded={open === o.order_ref}
                    onClick={() => toggle(o.order_ref)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle(o.order_ref))}
                  >
                    <td>{o.order_ref}</td>
                    <td>{o.ordered_at}</td>
                    <td>{o.customer}</td>
                    <td>{o.city}</td>
                    <td className="num">{o.units}</td>
                    <td className="num">{pkr(o.total)}</td>
                  </tr>
                  {open === o.order_ref ? (
                    <tr className="detail">
                      <td colSpan={6}>
                        <OrderLines detail={details[o.order_ref]} />
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error ? <p className="error" role="alert">{error}</p> : null}
      {cursor ? (
        <div className="row">
          <button onClick={showMore} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Show more"}
          </button>
        </div>
      ) : null}
    </Frame>
  );
}

function OrderLines({ detail }: { detail: OrderDetailData | string | undefined }) {
  if (detail === undefined) return <span className="muted">Loading the order…</span>;
  if (typeof detail === "string") return <span className="error">{detail}</span>;
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Product</th>
          <th scope="col" className="num">Qty</th>
          <th scope="col" className="num">Unit price</th>
          <th scope="col" className="num">Line total</th>
        </tr>
      </thead>
      <tbody>
        {detail.lines.map((l) => (
          <tr key={l.line_no}>
            <td>{l.product}</td>
            <td className="num">{l.quantity}</td>
            <td className="num">{pkr(l.unit_price)}</td>
            <td className="num">{pkr(l.line_total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

