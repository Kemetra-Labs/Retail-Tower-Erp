import { apiClient } from "@/generated/client";
import { loadCatalog, prefetchCatalogWhenIdle } from "@/i18n/catalogs";
import { getLocale } from "@/i18n/locale";
import { installRateLimitTracking } from "@/lib/rate-limit";
import { installRequestIdHeader } from "@/lib/request-id";
import { installSupportSessionExpiryTracking } from "@/lib/support-session-expiry";
import { telemetryConfigSource } from "@/observability/runtime-config";
import { startObservability } from "@/observability/sentry";
import { createRoot } from "react-dom/client";
import { boot } from "./boot";

// D-1: React 19 SPA bootstrap. No router/state lib yet — those are
// slice-003 decisions (foundation R-4/R-6).
const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element #root not found");
}

// RT-633: one X-Request-Id per Backend-Core call (contract RT-629 section 2).
installRequestIdHeader(apiClient);
// RT-621: every 429 feeds the shared Retry-After clock (banner, gates, retry).
installRateLimitTracking(apiClient);
// RT-781: a tenant call refused with 403 support_session_expired flips the page to the expired state.
installSupportSessionExpiryTracking(apiClient);

const root = createRoot(rootElement);

// RT-962 / RT-1774: the active locale's catalog and the App chunk are fetched
// together before the first render (boot.tsx); a failure shows a catalog-free
// retry state. The other catalog is prefetched when idle.
void boot({
  painted: getLocale(),
  loadCatalog,
  loadApp: () => import("./App").then((m) => m.App),
  prefetchWhenIdle: prefetchCatalogWhenIdle,
  render: (node) => root.render(node),
  reload: () => window.location.reload(),
});

// RT-633/RT-673: after the first render, never blocking it. The config comes
// from Backend-Core (204 or any failure keeps the Console inert);
// initObservability never throws.
void startObservability(telemetryConfigSource());
