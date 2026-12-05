import { WORKSPACES, type WorkspaceId, visibleWorkspaces, workspacePath } from "@/next/workspaces";
import { navigatorNav, tenantNav } from "@/shell/nav-model";
import { describe, expect, test } from "vitest";

/**
 * RT-1717: VNext adds no permission logic. A workspace is offered only when one of the console
 * screens it replaces is one the role can already open (the existing nav model). These tests pin
 * that derivation for each role and the invariant behind it.
 */
const allowed = (role: string, platformAdmin = false): Set<string> =>
  new Set(navigatorNav(role, { platformAdmin }).flatMap((g) => g.entries.map((e) => e.to)));
const idsFor = (role: string): WorkspaceId[] => visibleWorkspaces(allowed(role)).map((w) => w.id);

describe("workspace visibility follows the existing nav model", () => {
  test("eight workspaces, Today first, Organization last", () => {
    expect(WORKSPACES.map((w) => w.id)).toEqual([
      "today",
      "sales",
      "products",
      "stock",
      "books",
      "network",
      "insights",
      "org",
    ]);
  });

  test("owner is offered all eight", () => {
    expect(idsFor("owner")).toHaveLength(8);
  });

  test("store_manager does not get Organization or Books (the nav model hides their screens)", () => {
    const ids = idsFor("store_manager");
    expect(ids).toContain("today");
    expect(ids).toContain("sales");
    expect(ids).not.toContain("org");
    expect(ids).not.toContain("books");
  });

  test("Today is offered even to a role with no other screen", () => {
    expect(visibleWorkspaces(new Set()).map((w) => w.id)).toEqual(["today"]);
  });

  test.each(["owner", "tenant_admin", "store_manager", "cashier", "viewer"])(
    "a workspace beyond Today appears only if the role can open a screen it replaces (%s)",
    (role) => {
      const paths = allowed(role);
      for (const w of visibleWorkspaces(paths)) {
        if (w.id === "today") continue;
        expect(w.replaces.some((p) => paths.has(p))).toBe(true);
      }
    },
  );

  test("every screen a workspace claims to replace exists in the nav model", () => {
    const known = new Set(
      navigatorNav("owner", {
        platformAdmin: true,
        hasTrackedProducts: true,
        trackedSellingOn: true,
      }).flatMap((g) => g.entries.map((e) => e.to)),
    );
    const sidebar = new Set(tenantNav("owner").flatMap((g) => g.entries.map((e) => e.to)));
    const unknown = WORKSPACES.flatMap((w) => w.replaces).filter((p) => !known.has(p));
    expect(unknown).toEqual([]);
    expect(sidebar.size).toBeGreaterThan(0);
  });

  test("paths: Today is /next, others /next/<id>", () => {
    expect(workspacePath("today")).toBe("/next");
    expect(workspacePath("books")).toBe("/next/books");
  });
});
