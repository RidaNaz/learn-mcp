/**
 * PurchaseOrderCard: one purchase order with its lines, and the NEXT step as
 * a button: Submit (draft), Approve (submitted), Receive everything (approved).
 *
 * The buttons call the same tools the model has, through the host with the
 * user's own sign-in, so the server applies the same rules (who may approve,
 * the approval limit) and its refusal is shown here in words. Cancelling has
 * no button on purpose: it needs the user's typed confirmation, so it is asked
 * for in the chat. Notes and names are rendered as text, never as HTML.
 */
import { useEffect, useState } from "react";
import type { PurchaseOrderCardData } from "../../src/widget-data.ts";
import { Frame, callTool, useWidget } from "../shared/host.tsx";
import { PO_LABEL, money } from "../shared/format.ts";

const NEXT = {
  draft: { tool: "submit_purchase_order", label: "Submit for approval" },
  submitted: { tool: "approve_purchase_order", label: "Approve" },
  approved: { tool: "receive_delivery", label: "Receive everything outstanding" },
} as const;

export function PurchaseOrderCard() {
  const state = useWidget<PurchaseOrderCardData>("Stockroom purchase order");
  const { app, data } = state;
  const [card, setCard] = useState<PurchaseOrderCardData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (data) setCard(data);
  }, [data]);

  const order = card?.order;
  const next = order && order.status in NEXT ? NEXT[order.status as keyof typeof NEXT] : null;

  async function advance() {
    if (!app || !order || !next) return;
    setBusy(true);
    setError(null);
    const r = await callTool<PurchaseOrderCardData>(app, next.tool, { ref: order.ref });
    setBusy(false);
    if (r.error || !r.data) return setError(r.error ?? "Nothing came back.");
    setCard(r.data);
  }

  return (
    <Frame title={order ? `${order.ref}: ${PO_LABEL[order.status]}` : "Purchase order"} state={state}>
      {order ? (
        <>
          <p className="muted">
            Supplier {order.supplier} · lead time {order.lead_time_days} days · created {order.created_at.slice(0, 10)}
          </p>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Product</th>
                  <th className="num">Qty</th>
                  <th className="num">Received</th>
                  <th className="num">Unit cost</th>
                  <th className="num">Total</th>
                </tr>
              </thead>
              <tbody>
                {order.lines.map((l) => (
                  <tr key={l.sku}>
                    <td>{l.sku}</td>
                    <td>{l.name}</td>
                    <td className="num">
                      {l.quantity} {l.unit}
                    </td>
                    <td className="num">{l.received_quantity}</td>
                    <td className="num">{money(l.unit_cost, card?.currency)}</td>
                    <td className="num">{money(l.line_total, card?.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="total">Total {money(order.total, card?.currency)}</p>
          {order.notes ? <p className="muted">Note: {order.notes}</p> : null}
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          {next ? (
            <div className="row">
              <button type="button" className="primary" onClick={advance} disabled={busy}>
                {busy ? "Working…" : next.label}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </Frame>
  );
}
