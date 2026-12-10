import type { Locale } from "@/i18n";
import { isUuid } from "@/stock-core/inventoryReadLogic";
import { shortRef } from "../today/format";
import type { ScopeStores } from "../types";
import { CountSessionView } from "./CountSessionView";
import { CountStore } from "./CountStore";
import type { StockCopy } from "./copy";
import { useCountsCopy } from "./countsCopy";
import "./counts.css";

/**
 * RT-1753 (W1) the count pages under Stock > Counts: a store's sessions (`/counts/:storeId`) and one
 * session (`/counts/:storeId/:sessionId`). They are offered where the current console's inventory
 * screens are (the shell's `/inventory` route), and only for a store in the caller's scope. A
 * malformed id is never sent (it would be a contract 400) and reads as not available, as classic.
 */
function Unavailable({ title, body }: Readonly<{ title: string; body: string }>) {
  return (
    <section className="d-panel">
      <div className="d-empty">
        <h3>{title}</h3>
        <p>{body}</p>
      </div>
    </section>
  );
}

export function CountRoutes({
  s,
  storeId,
  sessionId,
  stores,
  allowed,
  locale,
}: Readonly<{
  s: StockCopy;
  storeId: string;
  sessionId: string | undefined;
  stores: ScopeStores;
  allowed: ReadonlySet<string>;
  locale: Locale;
}>): React.JSX.Element {
  const c = useCountsCopy();
  if (!allowed.has("/inventory")) {
    return <Unavailable title={c.noAccessTitle} body={c.noAccessBody} />;
  }
  const row = stores.rows.find((r) => r.id === storeId);
  const outOfScope = stores.state === "ready" && !row;
  if (!isUuid(storeId) || (sessionId !== undefined && !isUuid(sessionId)) || outOfScope) {
    return <Unavailable title={c.notAvailableTitle} body={c.notAvailableBody} />;
  }
  const storeName = row?.name ?? shortRef(storeId);
  if (sessionId) {
    return (
      <CountSessionView
        s={s}
        c={c}
        target={{ storeId, sessionId }}
        storeName={storeName}
        locale={locale}
      />
    );
  }
  return <CountStore s={s} c={c} storeId={storeId} storeName={storeName} locale={locale} />;
}
