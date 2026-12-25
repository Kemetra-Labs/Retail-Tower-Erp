import {
  type Read,
  type SetupReads,
  type StepId,
  neededSteps,
  nextStep,
  optionalSteps,
  stepLink,
} from "@/next/org/setupLogic";
import { describe, expect, test } from "vitest";

/**
 * RTV-151 the setup checklist's rules: a step is done only when its own read proves it; a read that
 * failed or that shows part of the company is "unchecked", never done and never missing.
 */
const ok = <T>(data: unknown): Read<T> => ({ kind: "ok", data: data as T });
const FAILED = { kind: "failed" } as const;
const LOADING = { kind: "loading" } as const;

const store = (id: string, over = {}) => ({
  id,
  code: id,
  name: `Store ${id}`,
  timezone: "Africa/Cairo",
  is_active: true,
  ...over,
});
const link = (store_id: string, over = {}) => ({
  store_id,
  purpose: "stock",
  retired_at: null,
  ...over,
});
const product = (price: string | null) => ({
  defaultPrice: price === null ? null : { amount: price, currencyCode: "EGP" },
});
const counts = (over = {}) => ({
  counts: { waiting: 0, ready: 0, suggested: 0, linked: 0, needsDecision: 0, ...over },
});
const vat = (vatRegistered: boolean, status: string, changed = true) => ({
  vatRegistered,
  latestRevision: changed ? { revisionId: "v1" } : null,
  apply: { status },
});

/** Every step done. */
const READY: SetupReads = {
  access: ok({ restricted: false, unlockRequested: false }),
  stores: ok([store("a"), store("b")]),
  vat: ok(vat(true, "applied")),
  warehouses: ok([link("a"), link("b")]),
  products: ok({ rows: [product("5.00")], ended: true }),
  items: ok(counts({ linked: 1 })),
  till: ok(true),
  people: ok(2),
};
const EMPTY: SetupReads = {
  access: ok({ restricted: true, unlockRequested: false }),
  stores: ok([]),
  vat: ok(vat(false, "not_provisioned", false)),
  warehouses: ok([]),
  products: ok({ rows: [], ended: true }),
  items: ok(counts()),
  till: ok(false),
  people: ok(1),
};

const step = (id: StepId, over: Partial<SetupReads>, limited = false) => {
  const reads = { ...READY, ...over };
  const found = [...neededSteps(reads, limited), ...optionalSteps(reads)].find((s) => s.id === id);
  if (!found) throw new Error(id);
  return found;
};
const statesOf = (reads: SetupReads, limited = false) =>
  neededSteps(reads, limited).map((s) => s.state);

describe("needed steps", () => {
  test("a finished shop is all done, with nothing next", () => {
    expect(new Set(statesOf(READY))).toEqual(new Set(["done"]));
    expect(nextStep(neededSteps(READY, false))).toBeUndefined();
  });

  test("a new shop: nothing is done, and the next step is the shop's own first one", () => {
    const steps = neededSteps(EMPTY, false);
    expect(steps.map((s) => s.state)).not.toContain("done");
    expect(steps[0]).toMatchObject({ id: "activation", state: "todo" });
    expect(nextStep(steps)?.id).toBe("store");
  });

  test("a failed read is never done or missing, for every read", () => {
    const failed = Object.fromEntries(Object.keys(READY).map((k) => [k, FAILED]));
    const steps = neededSteps(failed as unknown as SetupReads, false);
    expect(steps.every((s) => s.state === "unchecked" && s.note === "failed")).toBe(true);
    expect(step("team", { people: FAILED }).state).toBe("unchecked");
  });

  test("no step is called next while a read is still on its way", () => {
    const steps = neededSteps({ ...EMPTY, access: LOADING }, false);
    expect(steps[0]?.state).toBe("loading");
    expect(nextStep(steps)).toBeUndefined();
  });

  test("a member of some stores is not told about tills or item setup, whatever was read", () => {
    for (const reads of [READY, EMPTY]) {
      const limited = neededSteps(reads, true).filter((s) => s.id === "items" || s.id === "till");
      expect(limited.map((s) => [s.state, s.note])).toEqual([
        ["unchecked", "limited"],
        ["unchecked", "limited"],
      ]);
    }
  });

  test("steps that wait on Retail Tower or ERPNext stay open but are never called next", () => {
    const over = {
      access: EMPTY.access,
      till: EMPTY.till,
      vat: ok<never>(vat(true, "pending")),
      products: ok<never>({ rows: [product(null)], ended: true }),
    };
    expect(step("till", over)).toMatchObject({ state: "todo", note: "activationFirst" });
    expect(step("till", { till: EMPTY.till }).waiting).toBeUndefined();
    expect(nextStep(neededSteps({ ...READY, ...over }, false))).toBeUndefined();
    const unlinked = { ...READY, ...over, warehouses: EMPTY.warehouses };
    expect(nextStep(neededSteps(unlinked, false))?.id).toBe("warehouse");
  });

  test("activation says whether it was asked for", () => {
    const asked = ok<{ restricted: boolean; unlockRequested: boolean }>({
      restricted: true,
      unlockRequested: true,
    });
    expect(step("activation", { access: asked }).note).toBe("activationAsked");
    expect(step("activation", { access: EMPTY.access }).note).toBe("activationWait");
  });

  test("a store on the starting zone is named; a suspended store does not count", () => {
    const stores = ok<never[]>([store("a"), store("b", { timezone: "UTC" })]);
    expect(step("timezone", { stores })).toMatchObject({
      state: "todo",
      names: ["Store b"],
      storeId: "b",
    });
    const closed = ok<never[]>([store("a"), store("b", { timezone: "UTC", is_active: false })]);
    expect(step("timezone", { stores: closed }).state).toBe("done");
    expect(step("warehouse", { stores: closed, warehouses: ok([link("a")]) }).state).toBe("done");
    const unknown = ok<never[]>([store("a", { timezone: undefined })]);
    expect(step("timezone", { stores: unknown }).state).toBe("unchecked");
    const onlyClosed = ok<never[]>([store("a", { is_active: false })]);
    expect(step("store", { stores: onlyClosed }).state).toBe("todo");
  });

  test("VAT: the starting value is not taken for a choice; a choice is done once applied", () => {
    const of = (v: unknown) => {
      const { state, note } = step("vat", { vat: ok(v) });
      return [state, note];
    };
    expect(of(vat(false, "applied", false))).toEqual(["unchecked", "vatOff"]);
    expect(of(vat(false, "applied"))).toEqual(["done", "done"]);
    expect(of(vat(true, "pending"))).toEqual(["todo", "vatPending"]);
    expect(of(vat(true, "failed"))).toEqual(["todo", "vatFailed"]);
    expect(of(vat(true, "not_provisioned"))).toEqual(["todo", "vatNoErp"]);
    expect(of(vat(true, "something_new"))).toEqual(["unchecked", "failed"]);
  });

  test("warehouse: every active store needs a live stock link", () => {
    const warehouses = ok<never[]>([
      link("a"),
      link("b", { purpose: "returns" }),
      link("b", { retired_at: "2026-12-01T00:00:00Z" }),
    ]);
    expect(step("warehouse", { warehouses })).toMatchObject({ state: "todo", names: ["Store b"] });
    expect(step("warehouse", { stores: FAILED }).state).toBe("unchecked");
  });

  test("prices: only a whole list with a price on each product is done", () => {
    const of = (rows: unknown[], ended: boolean) => {
      const { state, note, n } = step("prices", { products: ok({ rows, ended }) });
      return [state, note, n];
    };
    expect(of([product("5.00"), product(null)], true)).toEqual(["todo", "pricesMissing", 1]);
    expect(of([product(null)], true)).toEqual(["todo", "pricesNone", undefined]);
    expect(of([product("5.00")], false)).toEqual(["unchecked", "pricesPartly", 1]);
    expect(of([], true)).toEqual(["todo", "productsFirst", undefined]);
  });

  test("items: any product still open keeps the step open", () => {
    const items = ok<never>(counts({ linked: 9, needsDecision: 1, waiting: 2 }));
    expect(step("items", { items })).toMatchObject({ state: "todo", n: 3 });
    const creating = (over: object) =>
      step("items", { items: ok<never>({ mode: "create", ...counts(over) }) }).waiting;
    expect(creating({ ready: 1, waiting: 2 })).toBe(true);
    expect(creating({ ready: 1, suggested: 1 })).toBeUndefined();
    expect(step("items", { items: EMPTY.items }).note).toBe("productsFirst");
  });
});

describe("optional steps and links", () => {
  test("optional steps are optional; the team is done once a second person has access", () => {
    expect(optionalSteps(EMPTY).map((s) => s.state)).toEqual(Array(4).fill("optional"));
    expect(step("team", { people: ok(2) }).state).toBe("done");
  });

  test("a link needs its console destination, and opens the store it is about", () => {
    const all = new Set(["/stores", "/erp-connection"]);
    const zone = step("timezone", { stores: ok([store("b", { timezone: "UTC" })]) });
    expect(stepLink(zone, all, false)).toBe("/next/network/stores/b");
    expect(stepLink(zone, all, true)).toBe("/next/network/stores");
    expect(stepLink(zone, new Set(), false)).toBeNull();
    const items = step("items", {});
    expect(stepLink(items, all, false)).toBe("/next/books/setup");
    expect(stepLink(items, all, true)).toBeNull();
    expect(stepLink(step("activation", {}), all, false)).toBeNull();
  });
});
