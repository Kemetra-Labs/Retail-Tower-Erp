/**
 * RTV-56: where the catalog Ask panel is mounted (the VNext Products workspace, and the classic
 * import screens of one batch).
 *
 * OPTIONAL_DEGRADE, like the other Ask panels: when it is off, unavailable or crashing, the page
 * must be unaffected. So:
 *  - the role gate decides first: a role without the panel renders nothing and sends nothing;
 *  - then the server's AI entitlements read must say `ai.manager_catalog.ask_explain` is available
 *    (production grants no AI feature today, so the panel stays hidden there until a gated grant);
 *  - everything the panel does sits inside an error boundary that shows one quiet line and never
 *    reaches the page around it.
 */
import "@/components/ai-answer/ai-answer.css";
import { AskBoundary } from "@/components/ai-answer/AnswerLists";
import { askAccessOf } from "@/components/ai-answer/askAccess";
import { useAiFeatureAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useT } from "@/i18n";
import { CatalogAskPanel } from "./CatalogAskPanel";
import {
  type CatalogAskRole,
  type CatalogPage,
  type CatalogScope,
  MANAGER_CATALOG_FEATURE_ID,
  catalogAskRoleOf,
  catalogChipsFor,
} from "./catalogAskLogic";

export interface CatalogAskMountProps {
  page: CatalogPage;
  /**
   * Store names by id, for the answer's store cells. A hook, so the store list is read only when
   * the panel is really shown.
   */
  useStoreNames?: () => ReadonlyMap<string, string>;
  /** Show the panel behind a closed "Ask about the catalog" line, for a page led by a long list. */
  collapsed?: boolean;
  /** Overrides the server's availability answer (tests only); when given, nothing is read. */
  enabled?: boolean;
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const useNoNames = () => NO_NAMES;

function Body({
  tenantId,
  role,
  page,
  useStoreNames,
}: Readonly<{
  tenantId: string;
  role: CatalogAskRole;
  page: CatalogPage;
  useStoreNames: () => ReadonlyMap<string, string>;
}>): React.JSX.Element {
  const { context } = useActiveContextValue();
  const storeNames = useStoreNames();
  const access = askAccessOf(context, tenantId);
  const scope: CatalogScope = {
    activeStoreId: context?.active_store?.id ?? null,
    tenantWide: access.tenantWide,
    grant: access.membership?.accessible_store_ids ?? [],
  };
  // The scope is part of the key: a changed scope drops the answer that belonged to the old one.
  const key = `${tenantId}:${scope.activeStoreId}:${page.kind === "import" ? page.batchId : ""}`;
  return (
    <CatalogAskPanel key={key} page={page} scope={scope} role={role} storeNames={storeNames} />
  );
}

export function CatalogAskMount({
  page,
  useStoreNames = useNoNames,
  collapsed = false,
  enabled,
}: Readonly<CatalogAskMountProps>): React.JSX.Element | null {
  const t = useT();
  const { context } = useActiveContextValue();
  const role = catalogAskRoleOf(context);
  const tenantId = context?.active_tenant?.id ?? null;
  const offered = role !== null && catalogChipsFor(page, role).length > 0;
  const available = useAiFeatureAvailable(
    tenantId,
    enabled === undefined && offered,
    MANAGER_CATALOG_FEATURE_ID,
    "manager-catalog-availability",
  );
  if (!(enabled ?? available) || !offered || role === null || tenantId === null) return null;
  const body = (
    <AskBoundary crashedKey="aiManagerCatalog.crashed">
      <Body tenantId={tenantId} role={role} page={page} useStoreNames={useStoreNames} />
    </AskBoundary>
  );
  if (!collapsed) return body;
  return (
    <details className="ams-disclosure">
      <summary>{t("aiManagerCatalog.title")}</summary>
      {body}
    </details>
  );
}
