import { URL, fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig } from "vite";

/**
 * RT-1718: a preview-off build (`VITE_VNEXT_PREVIEW=off`, the RT-1750 rollback build) ships no VNext bytes. The compile-time switch in
 * `src/shell/nextRoutes.tsx` already makes the VNext routes dead code, but Rollup still resolves
 * (and loads the CSS and font files of) every `import()` it finds, even in a dead branch, so the
 * VNext fonts would still land in `dist/`. This swaps the two VNext entry points, as imported by
 * that one module, for a stub, so the VNext module graph is never built. The switch is read from
 * the resolved config (`config.env`), the very value Vite substitutes for `import.meta.env`
 * (process env, then the `.env*` files of `envDir`), so the plugin and `nextRoutes.tsx` cannot
 * disagree. It applies only to `vite build`: the dev server and vitest keep the real modules. The
 * stub throws if it is ever rendered, so a mismatch fails loudly instead of as a null component.
 */
function vnextPreviewGate(): Plugin {
  const STUB = "\0vnext-preview-off";
  let off = true;
  return {
    name: "rt-vnext-preview-gate",
    apply: "build",
    enforce: "pre",
    configResolved(config) {
      off = config.env.VITE_VNEXT_PREVIEW === "off";
    },
    resolveId(source, importer) {
      if (!off) return null;
      if (!importer || !/[\\/]shell[\\/]nextRoutes\.tsx$/.test(importer)) return null;
      // The alias plugin has already turned "@/..." into an absolute path by the time this runs.
      return /[\\/]src[\\/](shell[\\/]NextArea|next)$/.test(source) ? STUB : null;
    },
    load(id) {
      return id === STUB
        ? 'const stub = () => { throw new Error("VNext is stubbed out of a preview-off build"); }; export const NextArea = stub, WorkspacePage = stub, FoundationGallery = stub;'
        : null;
    },
  };
}

// D-1: React 19 + Vite 6, SPA mode (no SSR adapter).
export default defineConfig({
  plugins: [react(), vnextPreviewGate()],
  // RT-633: Sentry `release` / `version` = the release SHA12. Only the commit
  // id is baked in; the tunnel and env arrive at runtime (src/observability/).
  define: {
    __CONSOLE_RELEASE_SHA__: JSON.stringify(process.env.GITHUB_SHA ?? ""),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    // Plain SPA build; target evergreen browsers (C-1).
    target: "es2022",
    outDir: "dist",
    // RT-962: only JavaScript is split. The stylesheet stays one file loaded up
    // front, as before: screens share utility classes defined in other screens'
    // CSS (.table-scroll, .muted, .num), which a per-route split would drop.
    cssCodeSplit: false,
    // RT-1242: build the maps but leave out the `sourceMappingURL` comment, so the browser is never
    // pointed at one. The release workflow moves them out of dist/ (uploaded to Sentry only, never
    // archived or hosted); release-artifact.ts refuses a dist/ that still holds a `.map`.
    sourcemap: "hidden",
    rollupOptions: {
      output: {
        // RT-962: React and the router change only on a dependency bump, so they
        // ship as one long-cached vendor chunk beside the entry (routes and the
        // message catalogs are split by import() in src/).
        manualChunks(id) {
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/.test(id)) {
            return "react-vendor";
          }
          return undefined;
        },
      },
    },
  },
});
