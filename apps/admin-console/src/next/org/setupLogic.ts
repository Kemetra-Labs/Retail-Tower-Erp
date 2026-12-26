import type { CatalogProduct } from "@/lib/catalog-queries";
import type { ErpnextWarehouseMapping } from "@/lib/erp-mapping-queries";
import type { ItemSetup } from "@/lib/item-setup-queries";
import type { Store } from "@/lib/useStoreList";
import type { TenantAccess } from "@/lib/useTenantAccess";
import type { TenantVatSetting } from "@/lib/vat-setting-queries";

/**
 * RTV-151 the shop setup checklist: what is done, what is next and what is optional, worked out from
 * the console's own reads. Nothing is stored: a step is done only while its read says so. A read that
 * failed, or that shows this person only part of the company, is "not checked here", never done and
 * never missing. Pure functions only.
 */
export type Read<T> = { kind: "loading" } | { kind: "failed" } | { kind: "ok"; data: T };

export interface SetupReads {
  access: Read<TenantAccess>;
  stores: Read<readonly Store[]>;
  vat: Read<TenantVatSetting>;
  warehouses: Read<readonly ErpnextWarehouseMapping[]>;
  /** The first page of active products; `ended` when it is the whole list. */
  products: Read<{ rows: readonly CatalogProduct[]; ended: boolean }>;
  items: Read<ItemSetup>;
  /** Whether at least one active till is paired. */
  till: Read<boolean>;
  /** People who still have access, this person included. */
  people: Read<number>;
}

export type StepId =
  | "activation"
  | "store"
  | "timezone"
  | "vat"
  | "warehouse"
  | "products"
  | "prices"
  | "items"
  | "till"
  | "team"
  | "cash"
  | "writeOffs"
  | "logo";

export type StepState = "loading" | "done" | "todo" | "optional" | "unchecked";

/** Why a step has its state, for the words under its title. `names` and `n` fill them in. */
export type StepNote =
  | "loading"
  | "done"
  | "failed"
  | "limited"
  | "optional"
  | "activationWait"
  | "activationAsked"
  | "activationFirst"
  | "storeFirst"
  | "zoneUtc"
  | "zoneUnknown"
  | "vatOff"
  | "vatNoErp"
  | "vatPending"
  | "vatFailed"
  | "warehouseMissing"
  | "productsFirst"
  | "pricesNone"
  | "pricesMissing"
  | "pricesPartly"
  | "itemsLeft"
  | "todo";

export interface Step {
  id: StepId;
  state: StepState;
  note: StepNote;
  names?: readonly string[];
  n?: number;
  /** Still to do, but not by the shop: Retail Tower or ERPNext has the next move. */
  waiting?: true;
  /** The store the step's link opens, when it is about one store. */
  storeId?: string;
}

type Verdict = Omit<Step, "id">;

const DONE: Verdict = { state: "done", note: "done" };
const TODO: Verdict = { state: "todo", note: "todo" };
const LIMITED: Verdict = { state: "unchecked", note: "limited" };

/** The step's verdict from its read; without an answer there is none to give. */
function from<T>(read: Read<T>, judge: (data: T) => Verdict): Verdict {
  if (read.kind === "loading") return { state: "loading", note: "loading" };
  if (read.kind === "failed") return { state: "unchecked", note: "failed" };
  return judge(read.data);
}

const activeOf = (stores: readonly Store[]): Store[] => stores.filter((s) => s.is_active !== false);

function activation(a: TenantAccess): Verdict {
  if (!a.restricted) return DONE;
  return {
    state: "todo",
    note: a.unlockRequested ? "activationAsked" : "activationWait",
    waiting: true,
  };
}

/** A new store starts on UTC, so UTC means nobody has set the shop's own zone yet. */
function timezone(stores: readonly Store[]): Verdict {
  const active = activeOf(stores);
  if (active.length === 0) return { state: "todo", note: "storeFirst" };
  const utc = active.filter((s) => s.timezone === "UTC" || s.timezone === "Etc/UTC");
  if (utc.length > 0) {
    return { state: "todo", note: "zoneUtc", names: utc.map((s) => s.name), storeId: utc[0]?.id };
  }
  return active.every((s) => s.timezone) ? DONE : { state: "unchecked", note: "zoneUnknown" };
}

/**
 * "Not registered" is also the starting value, so on its own it does not show that anyone chose it:
 * the step then says so instead of guessing. A choice is done once ERPNext has applied it.
 */
function vat(v: TenantVatSetting): Verdict {
  if (!v.vatRegistered && v.latestRevision === null) return { state: "unchecked", note: "vatOff" };
  switch (v.apply.status) {
    case "applied":
      return DONE;
    case "not_provisioned":
      return { state: "todo", note: "vatNoErp", waiting: true };
    case "pending":
      return { state: "todo", note: "vatPending", waiting: true };
    case "failed":
      return { state: "todo", note: "vatFailed" };
    default:
      return { state: "unchecked", note: "failed" };
  }
}

function warehouse(stores: readonly Store[], links: readonly ErpnextWarehouseMapping[]): Verdict {
  const active = activeOf(stores);
  if (active.length === 0) return { state: "todo", note: "storeFirst" };
  const linked = new Set(
    links.filter((m) => m.purpose === "stock" && !m.retired_at).map((m) => m.store_id),
  );
  const missing = active.filter((s) => !linked.has(s.id));
  if (missing.length === 0) return DONE;
  return { state: "todo", note: "warehouseMissing", names: missing.map((s) => s.name) };
}

/** Only the first page is read, so a clean page of a longer list is not proof about the rest. */
function prices(p: { rows: readonly CatalogProduct[]; ended: boolean }): Verdict {
  if (p.rows.length === 0) return { state: "todo", note: "productsFirst" };
  const missing = p.rows.filter((r) => r.defaultPrice === null).length;
  // The server refuses a first price while the shop has none: Retail Tower loads those.
  if (missing === p.rows.length) return { state: "todo", note: "pricesNone", waiting: true };
  if (missing > 0) return { state: "todo", note: "pricesMissing", n: missing };
  return p.ended ? DONE : { state: "unchecked", note: "pricesPartly", n: p.rows.length };
}

/** Once creating is approved, the Connector and ERPNext finish every product that needs no decision. */
function items({ mode, counts }: ItemSetup): Verdict {
  const forPeople = counts.suggested + counts.needsDecision;
  const left = counts.waiting + counts.ready + forPeople;
  if (left > 0) {
    const open: Verdict = { state: "todo", note: "itemsLeft", n: left };
    return mode === "create" && forPeople === 0 ? { ...open, waiting: true } : open;
  }
  return counts.linked > 0 ? DONE : { state: "todo", note: "productsFirst" };
}

/** Pairing is refused until the organization is activated, so an unpaired till waits for that. */
function till(paired: boolean, access: Read<TenantAccess>): Verdict {
  if (paired) return DONE;
  return access.kind === "ok" && access.data.restricted
    ? { state: "todo", note: "activationFirst", waiting: true }
    : TODO;
}

/** Two reads as one: failed when either failed, loading while either is. */
function both<A, B>(a: Read<A>, b: Read<B>): Read<[A, B]> {
  if (a.kind === "failed" || b.kind === "failed") return { kind: "failed" };
  if (a.kind === "loading" || b.kind === "loading") return { kind: "loading" };
  return { kind: "ok", data: [a.data, b.data] };
}

/**
 * The steps a shop needs before it sells, in working order. `limited`: the server narrows the tills
 * and refuses item setup for a member of some stores, so those two are not judged for them.
 */
export function neededSteps(r: SetupReads, limited: boolean): Step[] {
  return [
    { id: "activation", ...from(r.access, activation) },
    { id: "store", ...from(r.stores, (s) => (activeOf(s).length > 0 ? DONE : TODO)) },
    { id: "timezone", ...from(r.stores, timezone) },
    { id: "vat", ...from(r.vat, vat) },
    { id: "warehouse", ...from(both(r.stores, r.warehouses), ([s, w]) => warehouse(s, w)) },
    { id: "products", ...from(r.products, (p) => (p.rows.length > 0 ? DONE : TODO)) },
    { id: "prices", ...from(r.products, prices) },
    { id: "items", ...(limited ? LIMITED : from(r.items, items)) },
    { id: "till", ...(limited ? LIMITED : from(r.till, (paired) => till(paired, r.access))) },
  ];
}

/** Good to have; none of them stops the shop. The settings are links only: their reads are audited. */
export function optionalSteps(r: SetupReads): Step[] {
  const optional: Verdict = { state: "optional", note: "optional" };
  return [
    { id: "team", ...from(r.people, (n) => (n > 1 ? DONE : optional)) },
    { id: "cash", ...optional },
    { id: "writeOffs", ...optional },
    { id: "logo", ...optional },
  ];
}

/** The first step the shop itself can act on. */
export function nextStep(steps: readonly Step[]): Step | undefined {
  // While a read is on its way an earlier step may still turn out to be the next one.
  if (steps.some((s) => s.state === "loading")) return undefined;
  return steps.find((s) => s.state === "todo" && !s.waiting);
}

export const countOf = (steps: readonly Step[], state: StepState): number =>
  steps.filter((s) => s.state === state).length;

/** Each step's screen, and the console destination that must be open to this person for a link. */
const TARGETS: Partial<Record<StepId, readonly [to: string, needs: string]>> = {
  store: ["/next/network/stores", "/stores"],
  timezone: ["/next/network/stores", "/stores"],
  vat: ["/next/org/tax", "/settings"],
  warehouse: ["/next/books/links", "/erp-connection"],
  products: ["/catalog/import", "/catalog/import"],
  prices: ["/next/products", "/catalog/products"],
  items: ["/next/books/setup", "/erp-connection"],
  till: ["/next/network/pairing", "/devices"],
  team: ["/next/network/team", "/operators"],
  cash: ["/next/org/cash-policy", "/settings"],
  writeOffs: ["/next/org/write-offs", "/settings"],
  logo: ["/next/org/brand", "/settings"],
};

export function stepLink(step: Step, allowed: ReadonlySet<string>, limited: boolean) {
  const target = TARGETS[step.id];
  if (!target || !allowed.has(target[1])) return null;
  // Books does not offer Item setup to a member limited to some stores.
  if (step.id === "items" && limited) return null;
  // The store list names every store, but a store outside this person's access does not open.
  return step.storeId && !limited ? `${target[0]}/${encodeURIComponent(step.storeId)}` : target[0];
}
