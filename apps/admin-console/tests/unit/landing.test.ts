import {
  LANDING_ROLES,
  NEXT_DENIED_STATE,
  PREVIEW_ROLES,
  audienceOf,
  isNextDenied,
  landingFor,
  vnextAdmits,
} from "@/shell/landing";
import { describe, expect, test } from "vitest";

/**
 * RT-1726 (RT-1725 C3/C4): the landing resolver. Two questions kept apart: who `/next` ADMITS
 * (PREVIEW_ROLES) and who `/` and `/alerts` SEND there (LANDING_ROLES); both hold the console roles
 * since the RT-1750 cutover. The loop guard is the shared shape: nobody is sent to `/next` unless it admits
 * them, and a denied hop carries a marker so a path is never longer than two hops.
 */
const ctx = (role: string | null, admin = false) => ({
  user: { is_platform_admin: admin },
  active_tenant: { id: "t1" },
  active_role_code: role,
});

const ROLES = [
  "owner",
  "tenant_admin",
  "store_manager",
  "store_staff",
  "cashier",
  "accountant",
  "auditor",
  "mystery_role",
] as const;
const CONTEXTS: ReadonlyArray<readonly [string, ReturnType<typeof ctx>]> = [
  ...ROLES.map((r) => [r, ctx(r)] as const),
  ["platform admin member (owner)", ctx("owner", true)],
  ["platform admin member (cashier)", ctx("cashier", true)],
  ["platform admin, not a member", ctx(null, true)],
  ["no role", ctx(null)],
];

const CONSOLE = ["owner", "tenant_admin", "store_manager"] as const;
const isConsole = (r: string | null) => (CONSOLE as readonly (string | null)[]).includes(r);
/** The console role a context renders with: a platform admin inside an organization is an owner. */
const consoleRole = (c: ReturnType<typeof ctx>) =>
  c.user.is_platform_admin ? "owner" : c.active_role_code;

describe("shipped cutover (RT-1750): every console role is admitted and lands on /next", () => {
  test("LANDING_ROLES and PREVIEW_ROLES are the three console roles", () => {
    expect([...LANDING_ROLES]).toEqual([...CONSOLE]);
    expect([...PREVIEW_ROLES]).toEqual([...CONSOLE]);
  });

  test.each(CONTEXTS)("%s: /next when VNext is built in and Today serves the role", (_n, c) => {
    const want = isConsole(consoleRole(c)) ? "/next" : "/";
    expect(landingFor(c, { previewBuild: true })).toBe(want);
    expect(landingFor(c)).toBe(want);
    expect(landingFor(c, { previewBuild: false })).toBe("/");
  });
});

describe("admission is separate from landing", () => {
  test("only a console role is admitted, and only when VNext is built in", () => {
    for (const r of ROLES) {
      expect(vnextAdmits(ctx(r), true), r).toBe(isConsole(r));
      expect(vnextAdmits(ctx(r), false), r).toBe(false);
    }
  });

  test("a platform admin inside an organization is admitted as the owner the classic console shows (RT-1750)", () => {
    expect(vnextAdmits(ctx(null, true), true)).toBe(true);
    expect(vnextAdmits(ctx("cashier", true), true)).toBe(true);
    expect(audienceOf(ctx(null, true))).toBe("owner");
    expect(vnextAdmits(ctx("owner", true), true)).toBe(true);
    expect(vnextAdmits(ctx(null, true), false)).toBe(false);
  });

  test("a platform admin with no organization open has no role and is not admitted", () => {
    const outside = {
      user: { is_platform_admin: true },
      active_tenant: null,
      active_role_code: null,
    };
    expect(audienceOf(outside)).toBeNull();
    expect(vnextAdmits(outside, true)).toBe(false);
    expect(landingFor(outside, { previewBuild: true })).toBe("/");
  });

  test("being admitted does not move the landing when the role is not listed", () => {
    expect(vnextAdmits(ctx("owner"), true)).toBe(true);
    expect(landingFor(ctx("owner"), { previewBuild: true, landingRoles: new Set() })).toBe("/");
  });

  test("nothing is admitted, or sent, without a context", () => {
    expect(vnextAdmits(null, true)).toBe(false);
    expect(landingFor(undefined, { previewBuild: true, landingRoles: new Set(ROLES) })).toBe("/");
  });
});

describe("when every role is listed for landing", () => {
  const everyone = new Set<string>(ROLES);
  const target = (c: ReturnType<typeof ctx>, previewBuild: boolean, landingRoles = everyone) =>
    landingFor(c, { previewBuild, landingRoles, previewRoles: new Set(["owner"]) });

  test("a listed owner lands on /next in a preview build and on / otherwise", () => {
    expect(target(ctx("owner"), true)).toBe("/next");
    expect(target(ctx("owner"), false)).toBe("/");
    expect(target(ctx("owner"), true, new Set())).toBe("/");
  });

  test("listing a role that /next does not admit never sends it there (the shared predicate)", () => {
    for (const r of ROLES.filter((x) => x !== "owner")) {
      expect(target(ctx(r), true), r).toBe("/");
    }
    expect(target(ctx("cashier"), true)).toBe("/");
  });

  test("even if the preview audience is widened, a role that cannot open Today stays legacy", () => {
    const wide = new Set<string>(ROLES);
    for (const r of ["store_staff", "cashier", "accountant", "auditor", "mystery_role"]) {
      expect(
        landingFor(ctx(r), { previewBuild: true, previewRoles: wide, landingRoles: wide }),
        r,
      ).toBe("/");
    }
    for (const r of ["owner", "tenant_admin", "store_manager"]) {
      expect(
        landingFor(ctx(r), { previewBuild: true, previewRoles: wide, landingRoles: wide }),
        r,
      ).toBe("/next");
    }
  });
});

/**
 * Walks `/` the way the router does: the landing gate redirects to `/next` when it resolves there and
 * no marker is present; `/next` renders when admitted and otherwise redirects to `/` with the marker.
 */
function hops(
  c: ReturnType<typeof ctx>,
  options: {
    previewBuild: boolean;
    landingRoles: ReadonlySet<string>;
    previewRoles: ReadonlySet<string>;
  },
): number {
  let at: "/" | "/next" = "/";
  let state: unknown = null;
  let n = 0;
  for (let i = 0; i < 10; i++) {
    if (at === "/") {
      if (!isNextDenied(state) && landingFor(c, options) === "/next") {
        at = "/next";
        n++;
        continue;
      }
      return n;
    }
    if (vnextAdmits(c, options.previewBuild, options.previewRoles)) return n;
    at = "/";
    state = NEXT_DENIED_STATE;
    n++;
  }
  return Number.POSITIVE_INFINITY;
}

describe("loop guard: every role x flag x configuration is at most two hops", () => {
  const sets: Array<[string, ReadonlySet<string>]> = [
    ["empty", new Set()],
    ["owner", new Set(["owner"])],
    ["everyone", new Set(ROLES)],
  ];
  for (const [previewName, previewRoles] of sets) {
    for (const [landingName, landingRoles] of sets) {
      test(`preview audience ${previewName}, landing roles ${landingName}`, () => {
        for (const previewBuild of [true, false]) {
          for (const [name, c] of CONTEXTS) {
            expect(hops(c, { previewBuild, landingRoles, previewRoles }), name).toBeLessThanOrEqual(
              2,
            );
          }
        }
      });
    }
  }

  test("a denied hop is recognised only by the marker", () => {
    expect(isNextDenied(NEXT_DENIED_STATE)).toBe(true);
    expect(isNextDenied(null)).toBe(false);
    expect(isNextDenied(undefined)).toBe(false);
    expect(isNextDenied({ from: "elsewhere" })).toBe(false);
  });
});
