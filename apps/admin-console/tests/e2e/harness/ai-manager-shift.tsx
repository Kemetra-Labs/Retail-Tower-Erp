import { ActiveContextProvider } from "@/context/ActiveContextProvider";
import { DocumentLocale } from "@/i18n";
import { registerCatalog } from "@/i18n/catalogs";
import { ar } from "@/i18n/messages/ar";
import { en } from "@/i18n/messages/en";
import { createQueryClient } from "@/lib/query";
import { ShiftAskPanel } from "@/shift-closes/ask/ShiftAskPanel";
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
 * RT-1849 e2e harness: the Shift & Cash Ask panel mounted on its own, with the availability
 * decision taken out (the mount's entitlement gate is covered by unit tests). It imports the real
 * panel, the real generated client and the app's own stylesheets, so the mocked API (Playwright
 * routes) and axe see what a screen would render. Never shipped: build.ts bundles it into a temp
 * directory for the Playwright run only. `?role=` picks the viewer's role; `?shift=1` mounts it as
 * on a close's page.
 */
const STORES = [
  { id: "0190f000-0000-7000-8000-0000000000a1", name: "Maadi" },
  { id: "0190f000-0000-7000-8000-0000000000b2", name: "Nasr City" },
];
const SHIFT = { shiftId: "0190f000-0000-7000-8000-00000000c105", storeId: STORES[0].id };

function Harness(): React.JSX.Element {
  const params = new URLSearchParams(window.location.search);
  const role = params.get("role") ?? "owner";
  return (
    <QueryClientProvider client={createQueryClient()}>
      {/* RT-1852: the Ask hooks confirm the tenant against the session (build.ts answers it). */}
      <ActiveContextProvider>
        <DocumentLocale />
        <h1>Shift closes</h1>
        <ShiftAskPanel
          stores={STORES}
          tenantWide={role !== "store_manager"}
          role={role}
          shift={params.get("shift") === "1" ? SHIFT : null}
        />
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
