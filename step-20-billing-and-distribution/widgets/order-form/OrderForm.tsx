/**
 * OrderForm: a form for a new order, opened by open_order_form (step 9).
 *
 * open_order_form sends this company's customers and products. The user
 * picks a customer and products, and "Record order" calls create_order on our
 * server THROUGH THE HOST (callServerTool), with the user's own sign-in, so
 * the server checks the company, the customer, the products and the prices
 * again: the form's estimate is only a guide, and the server prices every line.
 *
 * create_order isn't idempotent (each call records one more order), so the
 * button is disabled while saving and the form locks after a success. The
 * model is told about the new order with updateModelContext.
 */
import { useMemo, useState } from "react";
import type { OrderDetailData, OrderFormData } from "../../src/widget-data.ts";
import { Frame, callTool, useWidget } from "../shared/host.tsx";
import { estimateTotal, pkr } from "../shared/format.ts";

interface Line {
  id: number;
  product: string;
  quantity: number;
}

let nextId = 1;
const emptyLine = (): Line => ({ id: nextId++, product: "", quantity: 1 });

export function OrderForm() {
  const state = useWidget<OrderFormData>("Stockroom order form");
  const { app, data } = state;
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([emptyLine()]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<OrderDetailData | null>(null);

  const prices = useMemo(() => new Map((data?.products ?? []).map((p) => [p.name, p.list_price])), [data]);
  const chosen = lines.filter((l) => l.product);
  const duplicate = new Set(chosen.map((l) => l.product)).size !== chosen.length;
  const badQuantity = chosen.some((l) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 10_000);
  const ready = !!customer && chosen.length > 0 && !duplicate && !badQuantity && !saving && !saved;

  const update = (id: number, change: Partial<Line>) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, ...change } : l)));

  async function submit() {
    if (!app || !ready) return;
    setSaving(true);
    setError(null);
    const result = await callTool<OrderDetailData>(app, "create_order", {
      customer,
      items: chosen.map((l) => ({ product: l.product, quantity: l.quantity })),
    });
    setSaving(false);
    if (result.error || !result.data) return setError(result.error ?? "The order wasn't saved.");
    setSaved(result.data);
    // The model didn't make this call, so tell it what happened (no visible message).
    await app
      .updateModelContext({
        content: [{ type: "text", text: `The user recorded order ${result.data.order_ref} for ${result.data.customer} in the order form: ${result.data.lines.length} line(s), ${pkr(result.data.total)}.` }],
      })
      .catch(() => undefined); // a host without this feature still shows the saved order
  }

  return (
    <Frame title="New order" state={state}>
      {data ? (
        saved ? (
          <div role="status">
            <p className="ok">
              Saved as <strong>{saved.order_ref}</strong> for {saved.customer}, {saved.ordered_at}: {pkr(saved.total)}.
            </p>
            <ul>
              {saved.lines.map((l) => (
                <li key={l.line_no}>
                  {l.quantity} × {l.product} at {pkr(l.unit_price)}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <p className="muted">Prices are today's list prices; the server prices every line when it saves the order.</p>
            {data.truncated ? <p className="muted">Showing the first {data.customers.length} customers and {data.products.length} products.</p> : null}
            <label htmlFor="customer">Customer</label>
            <select id="customer" value={customer} onChange={(e) => setCustomer(e.target.value)} required>
              <option value="">Choose a customer…</option>
              {data.customers.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name} ({c.city})
                </option>
              ))}
            </select>

            {lines.map((line, i) => (
              <div className="row" key={line.id}>
                <select className="grow" aria-label={`Product, line ${i + 1}`} value={line.product} onChange={(e) => update(line.id, { product: e.target.value })}>
                  <option value="">Choose a product…</option>
                  {data.products.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name} ({pkr(p.list_price)})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  step={1}
                  aria-label={`Quantity, line ${i + 1}`}
                  value={line.quantity}
                  onChange={(e) => update(line.id, { quantity: Number(e.target.value) })}
                  style={{ width: 80 }}
                />
                <button type="button" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => setLines((ls) => ls.filter((l) => l.id !== line.id))}>
                  ✕
                </button>
              </div>
            ))}
            <div className="row">
              <button type="button" disabled={lines.length >= 20} onClick={() => setLines((ls) => [...ls, emptyLine()])}>
                Add a line
              </button>
              <span className="grow" />
              <strong>Estimate: {pkr(estimateTotal(chosen, prices))}</strong>
            </div>
            {duplicate ? <p className="error">Each product may appear only once: add up its quantity in one line.</p> : null}
            {badQuantity ? <p className="error">Quantities are whole numbers from 1 to 10,000.</p> : null}
            {error ? <p className="error" role="alert">{error}</p> : null}
            <div className="row">
              <button type="submit" className="primary" disabled={!ready}>
                {saving ? "Saving…" : "Record order"}
              </button>
            </div>
          </form>
        )
      ) : null}
    </Frame>
  );
}

