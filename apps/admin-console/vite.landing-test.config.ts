import { type Plugin, mergeConfig } from "vite";
import base from "./vite.config";

/**
 * RT-1750: a TEST-ONLY build that turns the automatic landing OFF, so the e2e journeys of classic
 * screens that still exist keep opening `/` on the classic console while those screens are retired
 * workspace by workspace. The shipped `LANDING_ROLES` holds every console role since the cutover
 * (owner go 2026-12-11), and the shipped build is what tests/e2e/vnext-landing-active.spec.ts runs
 * against on :4174. `PREVIEW_ROLES` is not touched. This build exists only for the main e2e web
 * server on :4173 (playwright.config.ts, output `dist-e2e`), it is never deployed, and it fails
 * loudly if `src/shell/landing.ts` drifts so it can no longer rewrite the list. Delete it with the
 * classic Overview (Today Step B, RT-1722).
 */
const SHIPPED = "export const LANDING_ROLES: ReadonlySet<string> = new Set(CONSOLE_ROLES);";
const TEST_ONLY = "export const LANDING_ROLES: ReadonlySet<string> = new Set();";

function landingOffForTest(): Plugin {
  return {
    name: "rt-landing-off-test-only",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]src[\\/]shell[\\/]landing\.ts$/.test(id)) return null;
      if (!code.includes(SHIPPED)) {
        throw new Error(
          "landing.ts no longer declares LANDING_ROLES as CONSOLE_ROLES; update this config",
        );
      }
      return { code: code.replace(SHIPPED, TEST_ONLY), map: null };
    },
  };
}

export default mergeConfig(base, { plugins: [landingOffForTest()] });
