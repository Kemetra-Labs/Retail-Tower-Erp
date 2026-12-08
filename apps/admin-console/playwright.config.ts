import { defineConfig, devices } from "@playwright/test";
import type { LocaleFixtures } from "./tests/e2e/fixtures";

// D-4: Playwright E2E. Runs against the built SPA preview server.
// C-5: no live Data-Pulse-2 — E2E drives the SPA with a mocked client.
// RT-399: every journey runs once per locale. The browser's own locale is set
// against the app locale (en-US for Arabic, ar-EG for English) to prove the
// device never picks the language (UX-12 "product locale beats device accident").
// RT-1717: the VNext preview is off in every committed build (owner decision 2026-12-05) and exists
// only in a build made with VITE_VNEXT_PREVIEW=on. The suite builds its own copy with it on, so the
// VNext journeys run against the same SPA as every other journey (the legacy ones are unchanged by
// it; the switched-off state is covered by tests/unit/vnext-next-area.test.tsx). It goes to its own
// folder, so a local run never leaves a preview-enabled build in the normal dist/.
process.env.VITE_VNEXT_PREVIEW = "on";

export default defineConfig<Pick<LocaleFixtures, "appLocale">>({
  testDir: "./tests/e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // RT-584: CI also writes a JSON report so flaky (retry-passed) tests can be
  // listed by .github/scripts/report-flaky-e2e.mjs instead of passing silently.
  reporter: process.env.CI
    ? [["github"], ["json", { outputFile: "playwright-report/e2e-results.json" }]]
    : "list",
  use: {
    baseURL: "http://localhost:4173",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium-ar",
      use: { ...devices["Desktop Chrome"], appLocale: "ar", locale: "en-US" },
    },
    {
      name: "chromium-en",
      use: { ...devices["Desktop Chrome"], appLocale: "en", locale: "ar-EG" },
    },
  ],
  // Boot the production preview so E2E proves the built SPA serves (A-12 smoke).
  // RT-1726: a second, test-only build on :4174 lists `owner` in LANDING_ROLES (see
  // vite.landing-test.config.ts) so the automatic landing is exercised in the real shell
  // (tests/e2e/vnext-landing-active.spec.ts) while the shipped list stays empty.
  webServer: [
    {
      command:
        "pnpm exec vite build --outDir dist-e2e --emptyOutDir && pnpm preview --outDir dist-e2e --port 4173",
      url: "http://localhost:4173",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command:
        "pnpm exec vite build --config vite.landing-test.config.ts --outDir dist-landing-e2e --emptyOutDir && pnpm preview --outDir dist-landing-e2e --port 4174",
      url: "http://localhost:4174",
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
