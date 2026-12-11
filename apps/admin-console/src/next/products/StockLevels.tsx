import {
  type LevelTarget,
  canReadStockLevels,
  canWriteStoreLevel,
  canWriteTenantLevel,
} from "@/catalog-core/stockLevelLogic";
import { type StockLevelsState, useStockLevels } from "@/catalog-core/useStockLevels";
import { type MessageKey, useT } from "@/i18n";
import type {
  ProductStockLevels,
  StoreStockLevel,
  TenantStockLevel,
} from "@/lib/stock-level-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import type { PanelFocus } from "../panel/usePanel";
import { fmtQty } from "../quantity";
import { ScrollRegion } from "../table";
import { useTodayCopy } from "../today/copy";
import { Panel, PanelSkeleton, ReadError } from "../today/parts";
import { Button } from "../ui";
import type { ProductsCopy } from "./copy";

/**
 * RT-1757 (RT-1745 W4) the product's stock levels on the VNext product page: the tenant level and
 * the store levels of the person's scope, exactly as the server holds them (exact decimal strings,
 * never reformatted), from ONE `consoleGetProductStockLevels` read made only for the roles the API
 * accepts. Set and remove open a sheet at `?panel=level-tenant` or `?panel=level-store:<id>`.
 * Controls follow the classic roles (RT-1064 TH-4): owner and tenant admin set the tenant level;
 * they and a store manager set a store's level (every listed store is in scope; the active store
 * can get one). Nothing is offered on a retired product. The API stays the authority.
 */

const LEVEL_TENANT_VALUE = "level-tenant";
const LEVEL_STORE_PREFIX = "level-store:";
const LEVELS_HEADING = "d-prod-levels-h";

/** The panel value of a level's sheet. */
export function levelPanelOf(target: LevelTarget): string {
  return target.kind === "tenant" ? LEVEL_TENANT_VALUE : `${LEVEL_STORE_PREFIX}${target.storeId}`;
}

/** The level a panel value names, or null when it names none (an empty store id included). */
export function levelTargetOf(value: string | null): LevelTarget | null {
  if (value === LEVEL_TENANT_VALUE) return { kind: "tenant" };
  if (!value?.startsWith(LEVEL_STORE_PREFIX)) return null;
  const storeId = value.slice(LEVEL_STORE_PREFIX.length);
  return storeId === "" ? null : { kind: "store", storeId };
}

/** A row's opener id; a store id in any spelling finds its row (ids are compared lower-case). */
const openerOf = (target: LevelTarget): string =>
  target.kind === "tenant"
    ? "d-level-open-tenant"
    : `d-level-open-s-${target.storeId.toLowerCase()}`;

/**
 * The page's focus map with the level panels added: a level panel's opener is its own row's
 * button, and the section heading when the row went away (a removed level). Store ids are open-
 * ended, so a level value is looked up on demand rather than listed.
 */
export function withLevelFocus(focus: PanelFocus): PanelFocus {
  return new Proxy(focus, {
    get(base, key) {
      if (typeof key !== "string" || key in base) return Reflect.get(base, key);
      const target = levelTargetOf(key);
      return target ? { opener: openerOf(target), fallback: LEVELS_HEADING } : undefined;
    },
  });
}

const sameId = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

export interface LevelPanels {
  state: StockLevelsState;
  readable: boolean;
  /** A level sheet this person may hold open (role only): its draft can come back. */
  renders: (value: string) => boolean;
  /**
   * A level sheet a link may open: the role and a product not retired. A store is checked once the
   * levels are read (`resolve`), so a link gets its history entry at once, as the other panels.
   */
  mayOpen: (value: string) => boolean;
  /**
   * The level a target names in this read, with the store id as the server spells it (a listed
   * level's, or the active store's); null for a store the page does not know.
   */
  resolve: (target: LevelTarget, levels: ProductStockLevels) => LevelTarget | null;
  tenantWritable: boolean;
  storeWritable: boolean;
}

/** The levels read and which level sheets this person may open. */
export function useLevelPanels(
  tenantId: string | null,
  role: string | null,
  activeStoreId: string | null,
  productId: string,
  retired: boolean,
): LevelPanels {
  const readable = canReadStockLevels(role) && tenantId !== null;
  const state = useStockLevels(tenantId, activeStoreId, productId, readable);
  const tenantWritable = readable && canWriteTenantLevel(role);
  const storeWritable = readable && canWriteStoreLevel(role);
  const renders = (value: string): boolean => {
    const target = levelTargetOf(value);
    if (!target) return false;
    return target.kind === "tenant" ? tenantWritable : storeWritable;
  };
  return {
    state,
    readable,
    renders,
    mayOpen: (value) => !retired && renders(value),
    resolve: (target, levels) => {
      if (target.kind === "tenant") return target;
      const listed = levels.storeLevels.find((l) => sameId(l.storeId, target.storeId));
      const storeId =
        listed?.storeId ?? (sameId(target.storeId, activeStoreId) ? activeStoreId : null);
      return storeId ? { kind: "store", storeId } : null;
    },
    tenantWritable: tenantWritable && !retired,
    storeWritable: storeWritable && !retired,
  };
}

/** A level's two values, LTR-isolated, exactly as stored. */
function Values({
  level,
  none,
}: Readonly<{ level: TenantStockLevel | StoreStockLevel | null; none: string }>) {
  const critical = level?.criticalLevel ?? null;
  return (
    <>
      <td>
        {level ? (
          <bdi dir="ltr" className="d-mono">
            {fmtQty(level.reorderLevel)}
          </bdi>
        ) : (
          <span className="d-muted">{none}</span>
        )}
      </td>
      <td>
        {critical === null ? (
          <span className="d-muted">{none}</span>
        ) : (
          <bdi dir="ltr" className="d-mono">
            {fmtQty(critical)}
          </bdi>
        )}
      </td>
    </>
  );
}

/**
 * A level's opener. In a table row it shows the short word (the row already names the level) and is
 * named in full, so the table stays narrow at 390px; the full name begins with the short word.
 */
function Opener({
  target,
  label,
  short,
  onOpen,
}: Readonly<{
  target: LevelTarget;
  label: string;
  short?: string;
  onOpen: (target: LevelTarget) => void;
}>) {
  return (
    <Button
      size="sm"
      id={openerOf(target)}
      aria-haspopup="dialog"
      aria-label={short ? label : undefined}
      onClick={() => onOpen(target)}
    >
      {short ?? label}
    </Button>
  );
}

interface SectionProps {
  c: ProductsCopy;
  panels: LevelPanels;
  activeStoreId: string | null;
  retired: boolean;
  storeName: (id: string) => string;
  onOpen: (target: LevelTarget) => void;
}

function LevelTable({
  c,
  levels,
  panels,
  storeName,
  onOpen,
}: Readonly<Omit<SectionProps, "activeStoreId" | "retired"> & { levels: ProductStockLevels }>) {
  const t = useT();
  const none = t("catalog.stockLevels.value.noCritical");
  const actions = panels.tenantWritable || panels.storeWritable;
  const title = t("catalog.stockLevels.title");
  return (
    <ScrollRegion caption={title}>
      <table className="d-table">
        <caption className="d-sr">{title}</caption>
        <thead>
          <tr>
            <th>{c.idStore}</th>
            <th>{t("catalog.stockLevels.field.reorder")}</th>
            <th>{t("catalog.stockLevels.field.critical")}</th>
            {actions ? (
              <th>
                <span className="d-sr">{t("catalog.identifier.col.actions")}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="d-prod-wrap">{t("catalog.stockLevels.tenant.heading")}</td>
            <Values level={levels.tenantLevel} none={none} />
            {actions ? (
              <td className="d-prod-rowact">
                {panels.tenantWritable && levels.tenantLevel ? (
                  <Opener
                    target={{ kind: "tenant" }}
                    label={t("catalog.stockLevels.action.changeTenant")}
                    short={c.changeStore}
                    onOpen={onOpen}
                  />
                ) : null}
              </td>
            ) : null}
          </tr>
          {levels.storeLevels.map((level) => (
            <tr key={level.storeId}>
              <td className="d-prod-wrap">
                <bdi>{storeName(level.storeId)}</bdi>
              </td>
              <Values level={level} none={none} />
              {actions ? (
                <td className="d-prod-rowact">
                  {panels.storeWritable ? (
                    <Opener
                      target={{ kind: "store", storeId: level.storeId }}
                      label={t("catalog.stockLevels.action.changeStore", {
                        store: storeName(level.storeId),
                      })}
                      short={c.changeStore}
                      onOpen={onOpen}
                    />
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** What follows the table: the active store's opener, and what the person cannot do and why. */
function Notes({
  levels,
  panels,
  activeStoreId,
  retired,
  storeName,
  onOpen,
}: Readonly<Omit<SectionProps, "c"> & { levels: ProductStockLevels }>) {
  const t = useT();
  const lines: MessageKey[] = [];
  if (!levels.tenantLevel) lines.push("catalog.stockLevels.tenant.none");
  if (levels.storeLevels.length === 0) lines.push("catalog.stockLevels.stores.empty");
  if (retired) lines.push("catalog.stockLevels.retiredNote");
  else if (panels.storeWritable && !activeStoreId) lines.push("catalog.stockLevels.chooseStore");
  const activeHas = levels.storeLevels.some((l) => sameId(l.storeId, activeStoreId));
  return (
    <div className="d-prod-pad d-prod-levelnotes">
      {lines.map((key) => (
        <p key={key} className="d-muted">
          {t(key)}
        </p>
      ))}
      {panels.tenantWritable && !levels.tenantLevel ? (
        <Opener
          target={{ kind: "tenant" }}
          label={t("catalog.stockLevels.action.setTenant")}
          onOpen={onOpen}
        />
      ) : null}
      {panels.storeWritable && activeStoreId && !activeHas ? (
        <Opener
          target={{ kind: "store", storeId: activeStoreId }}
          label={t("catalog.stockLevels.action.setStore", { store: storeName(activeStoreId) })}
          onOpen={onOpen}
        />
      ) : null}
    </div>
  );
}

function Unread({ c, state }: Readonly<{ c: ProductsCopy; state: StockLevelsState }>) {
  const t = useT();
  const today = useTodayCopy();
  const rate = useRateLimit();
  const error = state.error;
  if (!error) return null;
  if (error.kind === "not-found") {
    return <p className="d-muted d-prod-pad">{t("catalog.stockLevels.unavailable")}</p>;
  }
  if (rate.active) return <p className="d-muted d-prod-pad">{c.rateLimited}</p>;
  return (
    <div className="d-prod-pad">
      <ReadError c={today} requestId={error.requestId} retry={state.retry} />
    </div>
  );
}

/** The stock levels section; nothing (and no read) for a role the API refuses. */
export function StockLevelsSection(p: Readonly<SectionProps>): React.JSX.Element | null {
  const t = useT();
  const { state } = p.panels;
  if (!p.panels.readable) return null;
  const levels = state.levels;
  let body: React.ReactNode;
  if (state.isLoading) {
    body = <PanelSkeleton height={96} label={t("catalog.stockLevels.loadingNoun")} />;
  } else if (levels) {
    body = (
      <>
        <LevelTable {...p} levels={levels} />
        <Notes {...p} levels={levels} />
      </>
    );
  } else {
    body = <Unread c={p.c} state={state} />;
  }
  return (
    <Panel id={LEVELS_HEADING} title={t("catalog.stockLevels.title")}>
      <p className="d-muted d-prod-pad">{t("catalog.stockLevels.sub")}</p>
      {body}
    </Panel>
  );
}
