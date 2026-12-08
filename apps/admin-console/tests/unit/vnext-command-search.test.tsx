import { setLocale } from "@/i18n/locale";
import { tFor } from "@/i18n/react";
import { copyFor } from "@/next/copy";
import { CommandSearch } from "@/next/frame/CommandSearch";
import { ShellProvider } from "@/next/frame/context";
import type { VNextAdapter } from "@/next/types";
import { OverlayRootProvider } from "@/next/ui";
import { visibleWorkspaces } from "@/next/workspaces";
import { navigatorNav } from "@/shell/nav-model";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";

/**
 * RT-1726 (RT-1725 C1): Ctrl K groups its list as Quick actions, Workspaces, Screens, and offers each
 * legacy quick action only where the role's existing nav gate already allows it (no new gate).
 */
const QUICK = ["/sales-daily", "/sales-needing-repair", "/catalog/products", "/operators"];
const [DAILY, REPAIR, PRODUCTS, OPERATORS] = QUICK;

/** The visible nav label of a path, as the palette shows it (the real labels, not retyped ones). */
function labelOf(path: string | undefined, locale: "en" | "ar" = "en"): string {
  const t = tFor(locale);
  const e = navigatorNav("owner", {})
    .flatMap((g) => g.entries)
    .find((x) => x.to === path);
  if (!e) throw new Error(`no nav entry for ${path}`);
  return t(e.label);
}
const labelsOf = (paths: Array<string | undefined>) => paths.map((p) => labelOf(p));

function adapterFor(role: string | null, locale: "en" | "ar" = "en"): VNextAdapter {
  const t = tFor(locale);
  const destinations = navigatorNav(role, {}).flatMap((g) =>
    g.entries.map((e) => ({ label: t(e.label), to: e.to })),
  );
  return {
    userId: "u1",
    userName: "Salma",
    userInitial: "S",
    roleLabel: "",
    tenantName: "Delta",
    scope: { storeId: null, storeName: null, kind: "tenant", limited: false, accessCount: null },
    allowedPaths: new Set(destinations.map((d) => d.to)),
    destinations,
    useStores: () => ({ rows: [], state: "ready", retry: () => {} }),
    changeScope: async () => true,
    signOut: async () => {},
    supportBar: null,
    banners: null,
    renderSurface: (s) => s,
    salesAsk: null,
  };
}

function open(role: string | null, locale: "en" | "ar" = "en") {
  const adapter = adapterFor(role, locale);
  const root = document.createElement("div");
  document.body.append(root);
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <OverlayRootProvider value={root}>
        <ShellProvider
          value={{
            adapter,
            workspaces: visibleWorkspaces(adapter.allowedPaths),
            pickScope: async () => true,
          }}
        >
          <CommandSearch onClose={onClose} />
        </ShellProvider>
      </OverlayRootProvider>
    </MemoryRouter>,
  );
  return { dialog: within(root), root, onClose };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  setLocale("en");
});

/** The group headings and the rows under each, in display order. */
function layout(root: HTMLElement): Array<[string, string[]]> {
  const out: Array<[string, string[]]> = [];
  for (const el of root.querySelectorAll(".d-cmd__list > *")) {
    if (el.classList.contains("d-pop__h")) out.push([el.textContent ?? "", []]);
    else out[out.length - 1]?.[1].push(el.textContent ?? "");
  }
  return out;
}

describe("sections", () => {
  test("an empty query shows Quick actions, Workspaces, Screens in that order", () => {
    const c = copyFor("en");
    const { root } = open("owner");
    const groups = layout(root);
    expect(groups.map(([h]) => h)).toEqual([c.cmdQuick, c.cmdSpaces, c.cmdScreens]);
    expect(groups[0]?.[1]).toEqual(labelsOf(QUICK));
    expect(groups[1]?.[1]).toContain("Today");
  });

  test("a quick action is not repeated under Screens", () => {
    const { root } = open("owner");
    const screens = layout(root).find(([h]) => h === copyFor("en").cmdScreens)?.[1] ?? [];
    for (const label of labelsOf(QUICK)) {
      expect(screens, label).not.toContain(label);
    }
    expect(screens.length).toBeGreaterThan(0);
  });

  test("typing filters across the groups, keeps headings only for groups with hits, then Go to", () => {
    const { root, dialog } = open("owner");
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "sales" } });
    const groups = layout(root);
    expect(groups[0]?.[0]).toBe(copyFor("en").cmdQuick);
    expect(groups[0]?.[1]).toEqual(labelsOf([DAILY, REPAIR]));
    expect(groups.some(([h]) => h === copyFor("en").cmdScreens)).toBe(true);
    const last = groups.at(-1);
    expect(last?.[1].at(-1)).toBe("Go to: sales");
  });

  test("a query with no group hit hides that group's heading", () => {
    const { root, dialog } = open("owner");
    fireEvent.change(dialog.getByRole("textbox"), { target: { value: "audit" } });
    const headings = layout(root).map(([h]) => h);
    expect(headings).not.toContain(copyFor("en").cmdQuick);
  });

  test("Arabic headings are the frozen section names", () => {
    setLocale("ar");
    const c = copyFor("ar");
    const { root } = open("owner", "ar");
    expect(layout(root).map(([h]) => h)).toEqual([c.cmdQuick, c.cmdSpaces, c.cmdScreens]);
    expect([c.cmdQuick, c.cmdSpaces, c.cmdScreens]).toEqual([
      "إجراءات سريعة",
      "مساحات العمل",
      "الشاشات",
    ]);
  });
});

describe("quick actions per role equal the legacy Overview gates (O8 parity)", () => {
  const cases: Array<[string | null, Array<string | undefined>]> = [
    ["owner", [DAILY, REPAIR, PRODUCTS, OPERATORS]],
    ["tenant_admin", [DAILY, REPAIR, PRODUCTS, OPERATORS]],
    ["store_manager", [DAILY, PRODUCTS, OPERATORS]],
    ["store_staff", [OPERATORS]],
    ["cashier", [OPERATORS]],
    [null, [OPERATORS]],
  ];
  test.each(cases)("%s", (role, paths) => {
    const labels = labelsOf(paths);
    const { root } = open(role);
    const quick = layout(root).find(([h]) => h === copyFor("en").cmdQuick)?.[1];
    expect(quick).toEqual(labels);
  });

  test("the quick actions are exactly the paths of the four legacy actions", () => {
    const owner = navigatorNav("owner", {}).flatMap((g) => g.entries.map((e) => e.to));
    for (const to of QUICK) expect(owner).toContain(to);
  });
});
