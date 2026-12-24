import { TableScrollRegion } from "@/components/DataTableScroll";
import { type MessageKey, useT } from "@/i18n";
import type { PostingStatus } from "@/lib/purchasing-queries";
import { type PurchasingTab, TAB_KEY, postingNotLive } from "@/lib/purchasingLogic";
/**
 * RT-1693: the frame every purchasing document tab shares: the cost notice while posting is not
 * live, the toolbar with its one primary action, and the paged table (UX-10 states through
 * `ListFrame`). A store-scoped tab with no store chosen asks for one instead of reading.
 */
import { CostNotice, ListFrame } from "./PurchasingParts";
import type { PagedList } from "./usePurchasing";

export function DocumentSection<T extends { posting: { status: PostingStatus } }>({
  tab,
  list,
  noun,
  emptyKey,
  notice,
  filters,
  add,
  missingStore = false,
  columns,
  row,
  children,
}: Readonly<{
  tab: PurchasingTab;
  list: PagedList<T>;
  noun: MessageKey;
  emptyKey: MessageKey;
  /** Copy above the toolbar, about every row. */
  notice?: React.ReactNode;
  filters?: React.ReactNode;
  add: { label: MessageKey; onClick: () => void };
  missingStore?: boolean;
  columns: React.ReactNode;
  row: (doc: T) => React.ReactNode;
  children?: React.ReactNode;
}>): React.JSX.Element {
  const t = useT();
  const titleId = `purchasing-${tab}-title`;
  return (
    <section aria-labelledby={titleId}>
      <h2 id={titleId} className="sr-only">
        {t(TAB_KEY[tab])}
      </h2>
      <CostNotice show={postingNotLive(list.rows)} />
      {notice}
      <div className="purchasing__toolbar">
        {filters}
        <button type="button" className="btn-primary" disabled={missingStore} onClick={add.onClick}>
          {t(add.label)}
        </button>
      </div>
      {missingStore ? (
        <p className="content__sub">{t("purchasing.storePrompt")}</p>
      ) : (
        <ListFrame list={list} noun={t(noun)} emptyKey={emptyKey}>
          {(rows) => (
            <TableScrollRegion>
              {(captionId) => (
                <table className="data-table">
                  <caption id={captionId} className="data-table__caption">
                    {t(TAB_KEY[tab])}
                  </caption>
                  <thead>
                    <tr>{columns}</tr>
                  </thead>
                  <tbody>{rows.map(row)}</tbody>
                </table>
              )}
            </TableScrollRegion>
          )}
        </ListFrame>
      )}
      {children}
    </section>
  );
}
