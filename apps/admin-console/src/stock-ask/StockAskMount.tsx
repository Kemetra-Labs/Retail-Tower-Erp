/**
 * RTV-64: where the stock Ask panel is mounted (the VNext Stock workspace: Low stock, Reorder and On
 * hand), behind a closed "Ask about stock" line.
 *
 * OPTIONAL_DEGRADE, like the other Ask panels: when it is off, unavailable or crashing, the page
 * must be unaffected. So the role gate decides first and sends nothing; then the server's AI
 * entitlements read must say `ai.manager_stock.ask_explain` is available (production grants no AI
 * feature today, so the panel stays hidden there until a gated grant); and everything the panel does
 * sits inside an error boundary that never reaches the page around it.
 */
import "@/components/ai-answer/ai-answer.css";
import { AskBoundary } from "@/components/ai-answer/AnswerLists";
import { AskDisclosure } from "@/components/ai-answer/AskParts";
import { askAccessOf } from "@/components/ai-answer/askAccess";
import { useAiFeatureAvailable } from "@/components/ai-answer/useAiFeatureAvailable";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { StockAskPanel } from "./StockAskPanel";
import { MANAGER_STOCK_FEATURE_ID, type StockAskPage, stockAskRoleOf } from "./stockAskLogic";

export interface StockAskMountProps {
  page: StockAskPage;
  /** Store names by id. A hook, so the store list is read only when the panel is really shown. */
  useStoreNames: () => ReadonlyMap<string, string>;
  /** Behind a closed "Ask about stock" line (a page led by a list), or open (the Ask sheet). */
  collapsed?: boolean;
  /** The server's availability answer, from a caller that has read it; when given, nothing is read. */
  enabled?: boolean;
}

function Body({
  tenantId,
  role,
  page,
  useStoreNames,
}: Readonly<
  Pick<StockAskMountProps, "page" | "useStoreNames"> & { tenantId: string; role: string }
>): React.JSX.Element {
  const { context } = useActiveContextValue();
  const storeNames = useStoreNames();
  const { membership, tenantWide, onlyStoreId } = askAccessOf(context, tenantId);
  const activeStoreId = context?.active_store?.id ?? null;
  const grant = membership?.accessible_store_ids ?? [];
  return (
    <StockAskPanel
      // A changed scope or product drops the answer that belonged to the old one.
      key={`${tenantId}:${activeStoreId}:${page.storeId}:${page.productId}`}
      page={page}
      scope={{ onlyStoreId, activeStoreId, tenantWide, grant }}
      role={role}
      storeNames={storeNames}
    />
  );
}

export function StockAskMount({
  page,
  useStoreNames,
  collapsed = true,
  enabled,
}: Readonly<StockAskMountProps>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const role = stockAskRoleOf(context);
  const tenantId = context?.active_tenant?.id ?? null;
  const available = useAiFeatureAvailable(
    tenantId,
    enabled === undefined && role !== null,
    MANAGER_STOCK_FEATURE_ID,
    "manager-stock-availability",
  );
  if (!(enabled ?? available) || role === null || tenantId === null) return null;
  return (
    <AskDisclosure collapsed={collapsed} titleKey="aiManagerStock.title">
      <AskBoundary crashedKey="aiManagerStock.crashed">
        <Body tenantId={tenantId} role={role} page={page} useStoreNames={useStoreNames} />
      </AskBoundary>
    </AskDisclosure>
  );
}
