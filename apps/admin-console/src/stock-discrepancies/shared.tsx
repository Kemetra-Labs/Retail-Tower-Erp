/**
 * RT-178 shared pieces for the two stock discrepancy surfaces: the scope read
 * from RF-1's active context, the no-tenant prompt, and the "Load more" pager.
 */
import { Banner } from "@/components/Banner";
import { GatedButton } from "@/components/GatedButton";
import { SystemDetailNoAccess } from "@/components/SystemDetailNoAccess";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { useT } from "@/i18n";
import type { ScopeKey, StockDiscrepancyError } from "@/stock-core/useStockDiscrepancies";

export interface DiscrepancyScope {
  scope: ScopeKey;
  role: string | null;
  /** The active tenant's name, for the list band's scope line (RT-1017). */
  tenantName: string | null;
}

type ActiveContext = ReturnType<typeof useActiveContextValue>["context"];

function idOf(entity: { id?: string } | null | undefined): string | null {
  return entity?.id ?? null;
}

/** Pure projection of the active context onto the query scope, role and tenant name. */
export function scopeFromContext(context: ActiveContext): DiscrepancyScope {
  return {
    scope: { tenantId: idOf(context?.active_tenant), activeStoreId: idOf(context?.active_store) },
    role: roleCodeOf(context),
    tenantName: context?.active_tenant?.name ?? null,
  };
}

/** Active tenant + store (the query scope) and the active role, from context. */
export function useDiscrepancyScope(): DiscrepancyScope {
  return scopeFromContext(useActiveContextValue().context);
}

export function TenantScopePrompt(): React.JSX.Element {
  const t = useT();
  return (
    <div className="surface pl-scope pl-ops">
      <p className="content__sub">{t("stock.tenantPrompt")}</p>
    </div>
  );
}

/** The D10b no-access state inside the scoped Premium Living pair (RT-1708). */
export function ScopedSystemNoAccess(): React.JSX.Element {
  return (
    <div className="pl-scope pl-ops">
      <SystemDetailNoAccess />
    </div>
  );
}

export interface LoadMoreProps {
  hasMore: boolean;
  isFetching: boolean;
  /** The translated button label ("Load more items" / "Load more stores"). */
  label: string;
  onLoadMore: () => void;
}

export function LoadMoreButton({
  hasMore,
  isFetching,
  label,
  onLoadMore,
}: Readonly<LoadMoreProps>): React.JSX.Element | null {
  const t = useT();
  if (!hasMore) return null;
  return (
    <div>
      <GatedButton
        type="button"
        className="btn-secondary"
        onClick={onLoadMore}
        disabled={isFetching}
      >
        {isFetching ? t("common.loading") : label}
      </GatedButton>
    </div>
  );
}

export interface InlineErrorProps {
  error: StockDiscrepancyError | undefined;
  onRetry: () => void;
}

/** A failed "Load more" or re-read, under rows that stay on screen. */
export function InlineLoadError({
  error,
  onRetry,
}: Readonly<InlineErrorProps>): React.JSX.Element | null {
  const t = useT();
  if (!error) return null;
  return (
    <Banner
      variant="danger"
      message={t("stock.inlineError")}
      requestId={error.requestId}
      action={
        <GatedButton type="button" className="btn-secondary" onClick={onRetry}>
          {t("stock.retry")}
        </GatedButton>
      }
    />
  );
}
