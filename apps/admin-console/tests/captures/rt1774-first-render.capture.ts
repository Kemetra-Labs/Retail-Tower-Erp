import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "../e2e/fixtures";
import { mockSignedOut } from "../e2e/signin-frame-measure";

/**
 * RT-1774 evidence only (throwaway branch, never merged): time to the first render on a
 * throttled network and CPU, on the production build served by the E2E preview server.
 * "First render" = the moment #root first gets a child (React's first commit). Also records
 * when the entry, the App chunk and the catalog chunk started and finished downloading, to show
 * whether the catalog and the App load one after the other or together.
 */

const OUT = process.env.CAPTURE_DIR ?? "playwright-report/captures";
const RUNS = 7;
const ROUTES = [
  { name: "signin", path: "/signin" },
  { name: "root", path: "/" },
] as const;

mkdirSync(OUT, { recursive: true });

function recordFirstRender(): void {
  const w = window as unknown as { __firstRender?: number };
  const obs = new MutationObserver(() => {
    const root = document.getElementById("root");
    if (root && root.childElementCount > 0 && w.__firstRender === undefined) {
      w.__firstRender = performance.now();
      obs.disconnect();
    }
  });
  obs.observe(document, { childList: true, subtree: true });
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? Number.NaN;
};

for (const route of ROUTES) {
  test(`RT-1774 first render: ${route.name}`, async ({ page, appLocale, browser }) => {
    test.setTimeout(300_000);
    const samples: Array<Record<string, number | string>> = [];
    for (let i = 0; i < RUNS; i++) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
      const p = await context.newPage();
      await p.addInitScript(
        (locale: string) => window.localStorage.setItem("rt.locale.v1:last", locale),
        appLocale,
      );
      await p.addInitScript(recordFirstRender);
      await mockSignedOut(p);
      const cdp = await context.newCDPSession(p);
      await cdp.send("Network.enable");
      await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
      // Roughly "Fast 3G" plus a 4x slower CPU.
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: 150,
        downloadThroughput: (1.6 * 1024 * 1024) / 8,
        uploadThroughput: (750 * 1024) / 8,
      });
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      if (i === 0) await context.tracing.start({ screenshots: true, snapshots: false });
      await p.goto(route.path, { waitUntil: "load" });
      await p.waitForFunction(
        () => (window as unknown as { __firstRender?: number }).__firstRender !== undefined,
        undefined,
        { timeout: 120_000 },
      );
      const s = await p.evaluate(() => {
        const fr = (window as unknown as { __firstRender: number }).__firstRender;
        const res = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
        const pick = (re: RegExp) => res.find((r) => re.test(r.name.split("/").pop() ?? ""));
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        const out: Record<string, number | string> = {
          firstRender: Math.round(fr),
          domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
        };
        const chunks: Array<[string, RegExp]> = [
          ["entry", /^index-.*\.js$/],
          ["app", /^App-.*\.js$/],
          ["catalogAr", /^ar-.*\.js$/],
          ["catalogEn", /^en-.*\.js$/],
        ];
        for (const [k, re] of chunks) {
          const r = pick(re);
          if (r) {
            out[`${k}Start`] = Math.round(r.startTime);
            out[`${k}End`] = Math.round(r.responseEnd);
          }
        }
        return out;
      });
      if (i === 0) {
        await context.tracing.stop({
          path: join(OUT, `RT-1774__${route.name}__${appLocale}__trace.zip`),
        });
      }
      samples.push(s);
      console.log(
        `RT-1774-FIRST-RENDER ${JSON.stringify({ route: route.name, locale: appLocale, run: i, ...s })}`,
      );
      await context.close();
    }
    const fr = samples.map((s) => Number(s.firstRender));
    const summary = {
      route: route.name,
      locale: appLocale,
      runs: RUNS,
      firstRenderMedianMs: median(fr),
      firstRenderMinMs: Math.min(...fr),
      firstRenderMaxMs: Math.max(...fr),
      samples,
    };
    console.log(`RT-1774-SUMMARY ${JSON.stringify({ ...summary, samples: undefined })}`);
    writeFileSync(
      join(OUT, `RT-1774__${route.name}__${appLocale}__first-render.json`),
      JSON.stringify(summary, null, 2),
    );
    void page;
  });
}
