import { type Plugin, mergeConfig } from "vite";
import base from "./vite.config";

/**
 * RT-1726: a TEST-ONLY build that turns the automatic landing on, so the redirect can be exercised in
 * the real shell without changing what ships. The shipped `LANDING_ROLES` stays empty (owner decision
 * 2026-12-06: preview admission and landing activation are separate, and landing stays off until the
 * owner approves it); `PREVIEW_ROLES` is not touched. This build exists only for the e2e web server
 * on :4174 (playwright.config.ts, output `dist-landing-e2e`), it is never deployed, and it fails
 * loudly if `src/shell/landing.ts` drifts so it can no longer rewrite the empty list.
 */
const SHIPPED = "export const LANDING_ROLES: ReadonlySet<string> = new Set();";
const TEST_ONLY = 'export const LANDING_ROLES: ReadonlySet<string> = new Set(["owner"]);';

function landingOwnerForTest(): Plugin {
  return {
    name: "rt-landing-owner-test-only",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]src[\\/]shell[\\/]landing\.ts$/.test(id)) return null;
      if (!code.includes(SHIPPED)) {
        throw new Error("landing.ts no longer declares an empty LANDING_ROLES; update this config");
      }
      return { code: code.replace(SHIPPED, TEST_ONLY), map: null };
    },
  };
}

export default mergeConfig(base, { plugins: [landingOwnerForTest()] });
