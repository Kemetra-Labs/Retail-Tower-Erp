import type { Locale } from "@/i18n";
import { isUuid } from "@/stock-core/inventoryReadLogic";
import { useTodayCopy } from "../today/copy";
import { shortRef } from "../today/format";
import { ReadError } from "../today/parts";
import type { ScopeStores } from "../types";
import { CountSessionView } from "./CountSessionView";
import { CountStore } from "./CountStore";
import type { StockCopy } from "./copy";
import { useCountsCopy } from "./countsCopy";
import { Loading } from "./parts";
import "./counts.css";

/**
 * RT-1753 (W1) the count pages under Stock > Counts: a store's sessions (`/counts/:storeId`) and one
 * session (`/counts/:storeId/:sessionId`). They are offered where the current console's inventory
 * screens are (the shell's `/inventory` route), and only for a store in the caller's scope (the
 * page waits for that list, and says so when it cannot be read). A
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
  const today = useTodayCopy();
  if (!allowed.has("/inventory")) {
    return <Unavailable title={c.noAccessTitle} body={c.noAccessBody} />;
  }
  if (!isUuid(storeId) || (sessionId !== undefined && !isUuid(sessionId))) {
    return <Unavailable title={c.notAvailableTitle} body={c.notAvailableBody} />;
  }
  // The store must be in the caller's scope before anything is read or offered for it.
  if (stores.state === "loading") return <Loading c={s} height={160} />;
  if (stores.state === "error") {
    return (
      <section className="d-panel d-stock-pad">
        <ReadError c={today} retry={stores.retry} />
      </section>
    );
  }
  const row = stores.rows.find((r) => r.id === storeId);
  if (!row) return <Unavailable title={c.notAvailableTitle} body={c.notAvailableBody} />;
  const storeName = row.name ?? shortRef(storeId);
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
  // Keyed by store: the open-count attempt and the sheet draft belong to one store.
  return (
    <CountStore key={storeId} s={s} c={c} storeId={storeId} storeName={storeName} locale={locale} />
  );
}
