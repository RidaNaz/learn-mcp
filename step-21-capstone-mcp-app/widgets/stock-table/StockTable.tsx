/**
 * StockTable: get_stock_levels and find_products as a table.
 *
 * "Show more" calls the SAME tool the model used, with the same filters and
 * the sealed next_cursor, through the host with the user's own sign-in, so
 * the server checks the company on that call too. Names come from the
 * database and are rendered by React as text, never as HTML.
 */
import { useEffect, useState } from "react";
import type { StockPageData, StockRow } from "../../src/widget-data.ts";
import { Frame, callTool, useWidget } from "../shared/host.tsx";
import { STATUS_LABEL } from "../shared/format.ts";

export function StockTable() {
  const state = useWidget<StockPageData>("Stockroom stock table");
  const { app, data, input } = state;
  const [rows, setRows] = useState<StockRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setRows(data.rows);
    setCursor(data.next_cursor);
  }, [data]);

  async function more() {
    if (!app || !cursor || !data) return;
    setLoading(true);
    setError(null);
    const { limit, cursor: _old, ...filters } = input;
    const page = await callTool<StockPageData>(app, data.tool, { ...filters, limit: Number(limit ?? 10), cursor });
    setLoading(false);
    if (page.error || !page.data) return setError(page.error ?? "No more rows came back.");
    setRows((before) => [...before, ...page.data!.rows]);
    setCursor(page.data.next_cursor);
  }

  return (
    <Frame title={data?.title ?? "Stock levels"} state={state}>
      {data ? (
        <>
          <p className="muted">
            Showing {rows.length} of {data.matching}
          </p>
          {rows.length === 0 ? (
            <p>Nothing matches in your company.</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Product</th>
                    <th className="num">On hand</th>
                    <th className="num">On order</th>
                    <th className="num">Reorder at</th>
                    <th>Status</th>
                    <th>Supplier</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.sku}>
                      <td>{r.sku}</td>
                      <td>{r.name}</td>
                      <td className="num">
                        {r.on_hand} {r.unit}
                      </td>
                      <td className="num">{r.on_order}</td>
                      <td className="num">{r.reorder_point}</td>
                      <td>
                        <span className={`badge ${r.status}`}>{STATUS_LABEL[r.status]}</span>
                      </td>
                      <td>{r.supplier}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
          {cursor ? (
            <div className="row">
              <button type="button" onClick={more} disabled={loading}>
                {loading ? "Loading…" : "Show more"}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </Frame>
  );
}
