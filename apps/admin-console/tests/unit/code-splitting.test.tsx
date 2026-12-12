import { readdirSync } from "node:fs";
import { join } from "node:path";
import { lazyPage } from "@/shell/lazyPage";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import { readSource } from "./source-scan";

/**
 * RT-962: the Console ships route by route. Screens load on demand behind the
 * existing loading state, and only the active locale's catalog is in the entry.
 */

/** Static value imports (`import { X } from "..."`), type-only imports excluded. */
function valueImports(src: string): string[] {
  return [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)";?$/gms)].map(
    (m) => m[1] ?? "",
  );
}

const routeFiles = readdirSync(join(process.cwd(), "src/shell"))
  .filter((f) => f.endsWith("Routes.tsx"))
  .map((f) => `src/shell/${f}`);

afterEach(cleanup);

describe("route-level code splitting (RT-962)", () => {
  test("route families import their screens with import(), never statically", () => {
    expect(routeFiles.length).toBeGreaterThan(10);
    const offenders = routeFiles.flatMap((file) =>
      valueImports(readSource(file))
        // RT-1708 phase 5: PlOpsPage is the few-line layout route (a div and an Outlet), not a screen.
        .filter(
          (spec) =>
            spec !== "react-router" &&
            spec !== "@/shell/lazyPage" &&
            spec !== "@/shell/PlOpsPage" &&
            // RT-1726: the landing gate wrapping Overview and Alerts is a few-line redirect component
            // (it renders its child or a <Navigate>), not a screen; the screens stay lazy.
            spec !== "@/shell/HomeRoute" &&
            // RT-1750: a retired classic address is a one-line <Navigate> to its VNext home.
            spec !== "@/shell/ClassicMoved" &&
            // RT-1717: the /next subtree's route error element; the entry already ships it.
            spec !== "@/observability/ShellRouteErrorFallback",
        )
        .map((spec) => `${file}: ${spec}`),
    );
    expect(offenders).toEqual([]);
    // RT-1750: a family whose every address is retired holds only ClassicMoved redirects, no screen.
    const redirectOnly = (src: string) =>
      valueImports(src).every((s) =>
        ["react-router", "@/shell/ClassicMoved", "@/shell/PlOpsPage"].includes(s),
      );
    for (const file of routeFiles) {
      const src = readSource(file);
      if (!redirectOnly(src)) expect(src, file).toMatch(/import\("@\//);
    }
    expect(routeFiles.filter((f) => redirectOnly(readSource(f))).sort()).toEqual([
      "src/shell/payerRoutes.tsx",
      "src/shell/redistributionRoutes.tsx",
      "src/shell/rf5Routes.tsx",
      "src/shell/rf6Routes.tsx",
      "src/shell/settingsRoutes.tsx",
      "src/shell/stockDiscrepancyRoutes.tsx",
      "src/shell/voucherRoutes.tsx",
    ]);
  });

  test("App.tsx eagerly imports only the shell, sign-in and error paths (its chunk loads with the catalog, RT-1774)", () => {
    const eager = valueImports(readSource("src/App.tsx")).filter((s) => s.startsWith("@/"));
    const allowed =
      /^@\/(auth\/AcceptInvitation|context\/|i18n|lib\/query|observability\/|shell\/|styles\/)/;
    expect(eager.filter((s) => !allowed.test(s))).toEqual([]);
  });

  test("the message catalogs are not statically imported by the lookup", () => {
    const src = readSource("src/i18n/translate.ts");
    expect(valueImports(src).filter((s) => /messages\/(ar|en)$/.test(s))).toEqual([]);
    const loader = readSource("src/i18n/catalogs.ts");
    expect(loader).toContain('import("./messages/ar")');
    expect(loader).toContain('import("./messages/en")');
  });

  test("a screen not yet loaded shows the loading state, then the page", async () => {
    let resolve: (m: { Screen: () => React.JSX.Element }) => void = () => undefined;
    const Page = lazyPage(
      () =>
        new Promise<{ Screen: () => React.JSX.Element }>((r) => {
          resolve = r;
        }),
      "Screen",
    );
    render(<Page />);
    expect(screen.getByText("Loading items…")).toBeTruthy();
    await act(async () => resolve({ Screen: () => <h1>Loaded screen</h1> }));
    expect(await screen.findByRole("heading", { name: "Loaded screen" })).toBeTruthy();
    expect(screen.queryByText("Loading items…")).toBeNull();
  });
});
