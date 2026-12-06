import { URL, fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { type Plugin, defineConfig, loadEnv } from "vite";

/**
 * RT-1718: a preview-off build ships no VNext bytes. The compile-time switch in
 * `src/shell/nextRoutes.tsx` already makes the VNext routes dead code, but Rollup still resolves
 * (and loads the CSS and font files of) every `import()` it finds, even in a dead branch, so the
 * VNext fonts would still land in `dist/`. This swaps the two VNext entry points, as imported by
 * that one module, for an empty stub, so the VNext module graph is never built. The switch is read
 * the way Vite reads `import.meta.env` (process env first, then `.env*` files), and only for
 * `vite build`: the dev server and vitest keep the real modules.
 */
function vnextPreviewGate(): Plugin {
  const STUB = "\0vnext-preview-off";
  return {
    name: "rt-vnext-preview-gate",
    apply: "build",
    enforce: "pre",
    resolveId(source, importer) {
      if (!importer || !/[\\/]shell[\\/]nextRoutes\.tsx$/.test(importer)) return null;
      // The alias plugin has already turned "@/..." into an absolute path by the time this runs.
      return /[\\/]src[\\/](shell[\\/]NextArea|next)$/.test(source) ? STUB : null;
    },
    load(id) {
      return id === STUB
        ? "export const NextArea = null, WorkspacePage = null, FoundationGallery = null;"
        : null;
    },
  };
}

// D-1: React 19 + Vite 6, SPA mode (no SSR adapter).
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    ...(loadEnv(mode, process.cwd(), "VITE_").VITE_VNEXT_PREVIEW === "on"
      ? []
      : [vnextPreviewGate()]),
  ],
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
}));
