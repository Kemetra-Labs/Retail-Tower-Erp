/**
 * RT-1774 (PERF-AC-02): the Console's first render. The active locale's catalog
 * (the one the RT-399 pre-paint script chose) and the App chunk are fetched at
 * the same time, so the first render waits for the slower of the two instead of
 * for one after the other. If either can't be fetched, a catalog-free retry
 * state (BootFailed) shows instead of message keys (RT-962). Once the Console is
 * up, the other locale's catalog is prefetched when the browser is idle, so a
 * later language switch also works offline.
 *
 * Kept free of `document` and `createRoot`, so tests/unit/boot.test.tsx can
 * drive it with injected loaders; main.tsx wires the real ones.
 */
import type { Locale } from "@/i18n/locale";
import { AppErrorBoundary } from "@/observability/AppErrorBoundary";
import { BootFailed } from "@/shell/BootFailed";
import { type ComponentType, type ReactNode, StrictMode } from "react";

export interface BootDeps {
  /** The locale the pre-paint script painted. */
  readonly painted: Locale;
  /** Fetch one locale's catalog (catalogs.ts `loadCatalog`). */
  readonly loadCatalog: (locale: Locale) => Promise<void>;
  /** Fetch the App chunk (`import("./App")`). */
  readonly loadApp: () => Promise<ComponentType>;
  /** Fetch the other locale's catalog when idle (catalogs.ts `prefetchCatalogWhenIdle`). */
  readonly prefetchWhenIdle: (locale: Locale) => void;
  readonly render: (node: ReactNode) => void;
  /** Retry after a failed boot. A failed import() stays failed for the page, so it reloads. */
  readonly reload: () => void;
}

function otherLocale(locale: Locale): Locale {
  return locale === "ar" ? "en" : "ar";
}

/** Start both fetches in this tick; render once both are in. Resolves when the boot settles. */
export function boot(deps: BootDeps): Promise<void> {
  const { painted } = deps;
  const failed = (error: unknown): void => {
    // An App chunk that fails to evaluate is a code defect, not only a network one: keep a trace.
    console.error("[boot] first render failed", error);
    deps.render(<BootFailed locale={painted} onRetry={deps.reload} />);
  };
  return Promise.all([deps.loadCatalog(painted), deps.loadApp()])
    .then(([, App]) => {
      deps.render(
        <StrictMode>
          <AppErrorBoundary>
            <App />
          </AppErrorBoundary>
        </StrictMode>,
      );
      // The Console is up: a prefetch that cannot even be scheduled must not replace it.
      try {
        deps.prefetchWhenIdle(otherLocale(painted));
      } catch (error: unknown) {
        console.error("[boot] other-locale prefetch not scheduled", error);
      }
    })
    .catch(failed);
}
