import { ActiveContextProvider } from "@/context/ActiveContextProvider";
import { DocumentLocale } from "@/i18n";
import { registerCatalog } from "@/i18n/catalogs";
import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import { createQueryClient } from "@/lib/query";
import { StockAskPanel } from "@/stock-ask/StockAskPanel";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import "@/components/ai-answer/ai-answer.css";
import "@/styles/tokens.css";
import "@/styles/controls.css";
import "@/styles/a11y.css";

registerCatalog("ar", ar);
registerCatalog("en", en);

/**
 * RTV-64 e2e harness: the stock Ask panel mounted on its own, with the availability decision
 * taken out (the mount's role and entitlement gates are covered by unit tests). It imports the real
 * panel, the real generated client and the app's stylesheets, so the mocked API (Playwright routes)
 * and axe see what a screen would render. Never shipped.
 */
const STORE = "0190f000-0000-7000-8000-0000000000a1";
/** The viewer's membership role (a prop, not an ARIA role). */
const ROLE = "owner";

function Harness(): React.JSX.Element {
  return (
    <QueryClientProvider client={createQueryClient()}>
      <ActiveContextProvider>
        <MemoryRouter>
          <DocumentLocale />
          <h1>Stock</h1>
          <StockAskPanel
            page={{ storeId: null, productId: null }}
            scope={{ onlyStoreId: null, activeStoreId: null, tenantWide: true, grant: [] }}
            role={ROLE}
            storeNames={new Map([[STORE, "Nasr City"]])}
          />
        </MemoryRouter>
      </ActiveContextProvider>
    </QueryClientProvider>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("Root element #root not found");
createRoot(root).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
