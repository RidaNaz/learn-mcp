/**
 * The one entry point of the widget bundle (step 9). All the widgets share
 * one script, so React and the ext-apps SDK are in the Worker once, not three
 * times. Each ui:// page is that script plus <div id="root" data-widget="…">,
 * which says which widget to show (src/widgets.ts builds the pages).
 */
import type { ReactNode } from "react";
import { mount } from "./shared/host.tsx";
import { StockTable } from "./stock-table/StockTable.tsx";
import { ReorderForm } from "./reorder-form/ReorderForm.tsx";
import { PurchaseOrderCard } from "./purchase-order-card/PurchaseOrderCard.tsx";
import { KpiCards } from "./kpi-cards/KpiCards.tsx";

const WIDGETS: Record<string, () => ReactNode> = {
  "stock-table": () => <StockTable />,
  "reorder-form": () => <ReorderForm />,
  "purchase-order-card": () => <PurchaseOrderCard />,
  "kpi-cards": () => <KpiCards />,
};

const name = document.getElementById("root")?.dataset.widget ?? "";
const widget = WIDGETS[name];
if (widget) mount(widget());
else document.body.textContent = `Unknown widget "${name}".`;
