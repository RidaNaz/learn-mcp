/**
 * DataTable: any ranked or filtered list as a table (step 19).
 *
 * The tool says which columns to show and how (text, PKR, number, date), so
 * one widget serves "top products", "customers who went quiet" and every other
 * list question. Compared with OrdersTable it has no paging or order lines:
 * these results are short, ranked lists. Cells come from the database and are
 * rendered by React as text, never as HTML.
 */
import type { DataTableData } from "../../src/widget-data.ts";
import { Frame, useWidget } from "../shared/host.tsx";
import { formatCell } from "../shared/format.ts";

export function DataTable() {
  const state = useWidget<DataTableData>("Stockroom data table");
  const data = state.data;

  return (
    <Frame title={data?.title ?? "Results"} state={state}>
      {data ? (
        <>
          <p className="muted">
            {data.rows.length} row{data.rows.length === 1 ? "" : "s"}
            {data.period ? `, ${data.period.from} to ${data.period.to}` : ""}
          </p>
          {data.rows.length === 0 ? (
            <p>Nothing matches.</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {data.columns.map((c) => (
                      <th key={c.key} scope="col" className={c.kind === "pkr" || c.kind === "number" ? "num" : undefined}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((row, i) => (
                    <tr key={i}>
                      {data.columns.map((c) => (
                        <td key={c.key} className={c.kind === "pkr" || c.kind === "number" ? "num" : undefined}>
                          {formatCell(row[c.key], c.kind)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </Frame>
  );
}
