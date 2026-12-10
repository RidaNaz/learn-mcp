/**
 * The one entry point of the widget bundle (step 9). All the widgets share
 * one script, so React and the ext-apps SDK are in the Worker once, not three
 * times. Each ui:// page is that script plus <div id="root" data-widget="…">,
 * which says which widget to show (src/widgets.ts builds the pages).
 */
import type { ReactNode } from "react";
import { mount } from "./shared/host.tsx";
import { OrdersTable } from "./orders-table/OrdersTable.tsx";
import { SalesChart } from "./sales-chart/SalesChart.tsx";
import { OrderForm } from "./order-form/OrderForm.tsx";
import { KpiCards } from "./kpi-cards/KpiCards.tsx";
import { DataTable } from "./data-table/DataTable.tsx";
import { TaskStatus } from "./task-status/TaskStatus.tsx";

const WIDGETS: Record<string, () => ReactNode> = {
  "orders-table": () => <OrdersTable />,
  "sales-chart": () => <SalesChart />,
  "order-form": () => <OrderForm />,
  "task-status": () => <TaskStatus />,
  "kpi-cards": () => <KpiCards />,
  "data-table": () => <DataTable />,
};

const name = document.getElementById("root")?.dataset.widget ?? "";
const widget = WIDGETS[name];
if (widget) mount(widget());
else document.body.textContent = `Unknown widget "${name}".`;
