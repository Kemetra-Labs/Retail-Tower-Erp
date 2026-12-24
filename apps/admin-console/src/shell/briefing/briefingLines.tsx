import { OutcomeView as SalesOutcomeView } from "@/ai-manager-sales/OutcomeView";
/**
 * RTV-67: the five questions of the morning summary, one per Ask, in the order a manager reads them.
 *
 * Each line reuses its Ask's own rules, request, classifier and answer view, so a figure on the
 * summary is exactly the one that Ask would show. Nothing here reads, adds or computes a figure.
 */
import {
  MANAGER_SALES_FEATURE_ID,
  managerSalesRoleOf,
} from "@/ai-manager-sales/managerSalesAccess";
import {
  type AskChoice,
  type AskControls,
  DEFAULT_CURRENCY,
  buildExplainRequest,
  classifyExplain,
  validateAsk,
} from "@/ai-manager-sales/managerSalesLogic";
import { CatalogOutcomeView } from "@/catalog-ask/CatalogAskPanel";
import {
  type CatalogChoice,
  type CatalogPage,
  type CatalogScope,
  MANAGER_CATALOG_FEATURE_ID,
  buildCatalogRequest,
  catalogAskRoleOf,
  catalogStoresOf,
  classifyCatalog,
} from "@/catalog-ask/catalogAskLogic";
import type { RawResult } from "@/components/ai-answer/outcome";
import type { ActiveContextValue } from "@/context/useActiveContext";
import type { Locale, MessageKey } from "@/i18n";
import { consoleExplainCatalogQuality } from "@/lib/ai-manager-catalog-queries";
import { consoleExplainOps } from "@/lib/ai-manager-ops-queries";
import { consoleExplainSales } from "@/lib/ai-manager-sales-queries";
import { consoleExplainShift } from "@/lib/ai-manager-shift-queries";
import { consoleExplainStock } from "@/lib/ai-manager-stock-queries";
import { compareCodeUnits } from "@/lib/compare";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { WRITE_TIMEOUT_MS, withTimeout } from "@/lib/writeTimeout";
import { OpsOutcomeView } from "@/sale-sync/ask/OpsAskPanel";
import {
  MANAGER_OPS_FEATURE_ID,
  type OpsPage,
  buildOpsRequest,
  classifyOps,
  opsAskRoleOf,
  opsStoreOf,
} from "@/sale-sync/ask/opsAskLogic";
import { addDays } from "@/sales-core/dailyLogic";
import { todayIn } from "@/sales-core/saleFilters";
import { ShiftOutcomeView } from "@/shift-closes/ask/ShiftAskPanel";
import {
  MANAGER_SHIFT_FEATURE_ID,
  type ShiftChoice,
  buildShiftRequest,
  classifyShift,
  shiftAskRoleOf,
  validateShiftAsk,
} from "@/shift-closes/ask/shiftAskLogic";
import { StockOutcomeView } from "@/stock-ask/StockAskPanel";
import {
  MANAGER_STOCK_FEATURE_ID,
  type StockAskPage,
  type StockScope,
  buildStockRequest,
  classifyStock,
  stockAskRoleOf,
  stockStoresOf,
} from "@/stock-ask/stockAskLogic";

type Context = ActiveContextValue["context"];
export type LineId = "sales" | "shifts" | "sync" | "stock" | "catalog";

/** What one question came back with. Only `answered` may read as checked. */
interface LineAnswer {
  answered: boolean;
  view: (onRetry: () => void) => React.JSX.Element;
}

/** `unread`: there is no answer to show, and none of the Ask's own messages fits. */
export type LineResult = LineAnswer | "unread";

interface LineDef {
  id: LineId;
  featureId: string;
  roleOf: (context: Context) => string | null;
  titleKey: MessageKey;
  questionKey: MessageKey;
}

export const LINES: readonly LineDef[] = [
  {
    id: "sales",
    featureId: MANAGER_SALES_FEATURE_ID,
    roleOf: managerSalesRoleOf,
    titleKey: "briefing.line.sales",
    questionKey: "briefing.question.sales",
  },
  {
    id: "shifts",
    featureId: MANAGER_SHIFT_FEATURE_ID,
    roleOf: shiftAskRoleOf,
    titleKey: "briefing.line.shifts",
    questionKey: "briefing.question.shifts",
  },
  {
    id: "sync",
    featureId: MANAGER_OPS_FEATURE_ID,
    roleOf: opsAskRoleOf,
    titleKey: "briefing.line.sync",
    questionKey: "aiManagerOps.chip.OPS01",
  },
  {
    id: "stock",
    featureId: MANAGER_STOCK_FEATURE_ID,
    roleOf: stockAskRoleOf,
    titleKey: "briefing.line.stock",
    questionKey: "aiManagerStock.chip.ST02",
  },
  {
    id: "catalog",
    featureId: MANAGER_CATALOG_FEATURE_ID,
    roleOf: catalogAskRoleOf,
    titleKey: "briefing.line.catalog",
    questionKey: "aiManagerCatalog.chip.C03",
  },
];

export interface BriefingStore {
  id: string;
  name?: string;
  timezone?: string | null;
}

/** The scope Today is on, as the Ask panels read it. */
export interface BriefingScope {
  role: string;
  /** The store Today shows, or null for every store of the member. */
  activeStoreId: string | null;
  tenantWide: boolean;
  grant: readonly string[];
  /** The stores the member may ask about. */
  stores: readonly BriefingStore[];
  locale: Locale;
}

/** A line's question: where to act on it, and how to ask it. `ask` is null when a store is needed first. */
export interface LineQuestion {
  href: string;
  ask: (() => Promise<LineResult>) | null;
}

/**
 * One request with a fresh key, built when it is sent: a page left open overnight asks about the
 * right day. A request that threw before any status, or stayed unanswered, is a plain error, so one
 * slow part never holds back the others.
 */
function question<Q, O extends { kind: string }>(
  send: (request: Q, idempotencyKey: string) => Promise<RawResult>,
  requestNow: () => Q | null,
  classify: (result: RawResult, sent: Q) => O,
  View: (outcome: O | { kind: "error" }, onRetry: () => void) => React.JSX.Element,
): () => Promise<LineResult> {
  return async () => {
    const request = requestNow();
    if (request === null) return "unread";
    const outcome = await withTimeout(
      () => send(request, newIdempotencyKey()),
      WRITE_TIMEOUT_MS,
    ).then(
      (result) => classify(result, request),
      () => ({ kind: "error" }) as const,
    );
    return { answered: outcome.kind === "answer", view: (onRetry) => View(outcome, onRetry) };
  };
}

/**
 * The last day that is over in every store asked about, each in its own time zone. Null when the
 * store list or a zone could not be read: a guessed zone would ask about the wrong day.
 */
export function lastFullDay(
  stores: readonly BriefingStore[],
  now: Date = new Date(),
): string | null {
  const todays = stores
    .flatMap((s) => (s.timezone ? todayIn(s.timezone, now) : []))
    .sort(compareCodeUnits);
  const earliest = todays[0];
  return earliest === undefined || todays.length < stores.length ? null : addDays(earliest, -1);
}

/** The stores Today shows. A selected store stays named when the store list could not be read. */
function inScope({ activeStoreId, stores }: BriefingScope): readonly BriefingStore[] {
  if (activeStoreId === null) return stores;
  return [stores.find((s) => s.id === activeStoreId) ?? { id: activeStoreId }];
}

function salesQuestion(scope: BriefingScope): LineQuestion {
  const choice: AskChoice = { kind: "template", templateId: "T-01" };
  const requestNow = () => {
    const day = lastFullDay(inScope(scope));
    if (day === null) return null;
    const controls: AskControls = {
      allStores: scope.activeStoreId === null,
      pickedStoreIds: scope.activeStoreId === null ? [] : [scope.activeStoreId],
      from: day,
      to: day,
      currency: DEFAULT_CURRENCY,
      locale: scope.locale,
    };
    return Object.keys(validateAsk(controls, choice, scope.stores)).length === 0
      ? buildExplainRequest(controls, choice, scope.tenantWide, scope.stores)
      : null;
  };
  return {
    href: "/next/sales/day",
    ask: question(consoleExplainSales, requestNow, classifyExplain, (outcome, onRetry) => (
      <SalesOutcomeView
        outcome={outcome}
        role={scope.role}
        stores={scope.stores}
        onRetry={onRetry}
      />
    )),
  };
}

function shiftQuestion(scope: BriefingScope): LineQuestion {
  const choice: ShiftChoice = { kind: "template", templateId: "T-S3" };
  // This question takes named stores only, 20 at most: with more, one store has to be selected.
  const controls = {
    pickedStoreIds: inScope(scope).map((s) => s.id),
    day: "yesterday",
    date: "",
    locale: scope.locale,
  } as const;
  const errors = validateShiftAsk(controls, choice, null, scope.tenantWide);
  return {
    href: "/shift-closes",
    ask:
      Object.keys(errors).length === 0
        ? question(
            consoleExplainShift,
            () => buildShiftRequest(controls, choice, null),
            classifyShift,
            (outcome, onRetry) => (
              <ShiftOutcomeView
                outcome={outcome}
                role={scope.role}
                stores={scope.stores}
                shift={null}
                onRetry={onRetry}
              />
            ),
          )
        : null,
  };
}

function syncQuestion(scope: BriefingScope): LineQuestion {
  const page: OpsPage = { kind: "sync", storeId: scope.activeStoreId ?? "", valid: true };
  const storeId = opsStoreOf(page, scope.tenantWide);
  const store = scope.activeStoreId;
  return {
    href: store ? `/next/books/sync?store=${encodeURIComponent(store)}` : "/next/books/sync",
    ask:
      storeId === undefined
        ? null
        : question(
            consoleExplainOps,
            () =>
              buildOpsRequest(
                page,
                { kind: "template", templateId: "OPS-01" },
                storeId,
                scope.locale,
                null,
              ),
            classifyOps,
            (outcome, onRetry) => (
              <OpsOutcomeView
                outcome={outcome}
                pageKind="sync"
                role={scope.role}
                onRetry={onRetry}
              />
            ),
          ),
  };
}

const namesOf = (scope: BriefingScope) =>
  new Map(scope.stores.map((s) => [s.id, s.name ?? s.id] as const));

function stockQuestion(scope: BriefingScope): LineQuestion {
  const page: StockAskPage = { storeId: null, productId: null };
  const stockScope: StockScope = { ...scope, onlyStoreId: null };
  const stores = stockStoresOf(page, stockScope);
  return {
    href: "/next/stock/reorder",
    ask:
      stores === undefined
        ? null
        : question(
            consoleExplainStock,
            () =>
              buildStockRequest(
                page,
                { kind: "template", templateId: "ST-02" },
                stores,
                scope.locale,
              ),
            classifyStock,
            (outcome, onRetry) => (
              <StockOutcomeView
                outcome={outcome}
                role={scope.role}
                storeNames={namesOf(scope)}
                onRetry={onRetry}
              />
            ),
          ),
  };
}

function catalogQuestion(scope: BriefingScope): LineQuestion {
  const page: CatalogPage = { kind: "products" };
  const catalogScope: CatalogScope = scope;
  const choice: CatalogChoice = { kind: "template", templateId: "C-03" };
  const stores = catalogStoresOf(catalogScope);
  return {
    href: "/next/products/unmatched",
    ask:
      stores === undefined
        ? null
        : question(
            consoleExplainCatalogQuality,
            () => buildCatalogRequest(page, choice, stores, scope.locale, { from: "", to: "" }),
            classifyCatalog,
            (outcome, onRetry) => (
              <CatalogOutcomeView
                outcome={outcome}
                role={scope.role}
                storeNames={namesOf(scope)}
                onRetry={onRetry}
              />
            ),
          ),
  };
}

const QUESTIONS: Readonly<Record<LineId, (scope: BriefingScope) => LineQuestion>> = {
  sales: salesQuestion,
  shifts: shiftQuestion,
  sync: syncQuestion,
  stock: stockQuestion,
  catalog: catalogQuestion,
};

export const questionOf = (id: LineId, scope: BriefingScope): LineQuestion => QUESTIONS[id](scope);
