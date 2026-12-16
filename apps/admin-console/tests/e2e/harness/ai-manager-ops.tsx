import { ActiveContextProvider } from "@/context/ActiveContextProvider";
import { DocumentLocale } from "@/i18n";
import { registerCatalog } from "@/i18n/catalogs";
import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import { createQueryClient } from "@/lib/query";
import { OpsAskPanel } from "@/sale-sync/ask/OpsAskPanel";
import type { OpsPage } from "@/sale-sync/ask/opsAskLogic";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/components/ai-answer/ai-answer.css";
import "@/styles/tokens.css";
import "@/styles/controls.css";
import "@/styles/a11y.css";

registerCatalog("ar", ar);
registerCatalog("en", en);

/**
 * RT-1850 e2e harness: the sync-doctor Ask panel mounted on its own, with the availability decision
 * taken out (the mount's entitlement gate is covered by unit tests). It imports the real panel, the
 * real generated client and the app's own stylesheets, so the mocked API (Playwright routes) and axe
 * see what a screen would render. Never shipped: build.ts bundles it into a temp directory for the
 * Playwright run only. `?sale=1` mounts it as on a sale's page; otherwise as on the Books sync page
 * with every store (`?scoped=1`: a store-scoped caller).
 */
const STORE = "0190f000-0000-7000-8000-0000000000a1";
/** The viewer's membership role (a prop, not an ARIA role). */
const ROLE = "owner";
const SALE = "0190f000-0000-7000-8000-000000005a1e";

function Harness(): React.JSX.Element {
  const params = new URLSearchParams(window.location.search);
  const page: OpsPage =
    params.get("sale") === "1"
      ? { kind: "sale", saleRef: SALE, storeId: STORE }
      : { kind: "sync", storeId: "", valid: true };
  return (
    <QueryClientProvider client={createQueryClient()}>
      {/* RT-1852: the Ask hooks confirm the tenant against the session (build.ts answers it). */}
      <ActiveContextProvider>
        <DocumentLocale />
        <h1>Sync</h1>
        <OpsAskPanel page={page} tenantWide={params.get("scoped") !== "1"} role={ROLE} />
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
