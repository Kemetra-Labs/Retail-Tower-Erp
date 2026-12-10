import { useT } from "@/i18n";
import { type CountSession, requestCountRecount } from "@/lib/count-session-queries";
import type { KeyedAttempt } from "@/lib/write-outcome";
import type { DraftRef } from "../panel/draft";
import { ReasonSheet } from "./ReasonSheet";
import { NameOrRef } from "./countParts";
import type { CountsCopy } from "./countsCopy";
import { RECOUNT_PANEL } from "./countsLogic";

/**
 * RT-1754 (W2) send chosen products back for a recount (`?panel=count-recount`), on the classic
 * command: the products, what happens, and a required reason. The products and the reason are the
 * fingerprint (as classic), so a retry of the same intent replays the same key.
 */
export function RecountSheet({
  attempt,
  c,
  session,
  storeName,
  productIds,
  names,
  draft,
  onClose,
  onSent,
}: Readonly<{
  attempt: KeyedAttempt;
  c: CountsCopy;
  session: CountSession;
  storeName: string;
  productIds: readonly string[];
  names: ReadonlyMap<string, string>;
  draft: DraftRef;
  onClose: () => void;
  onSent: () => void;
}>): React.JSX.Element {
  const t = useT();
  const body = (reason: string) => ({ productIds: [...productIds], reason });
  return (
    <ReasonSheet
      attempt={attempt}
      c={c}
      draft={draft}
      panel={RECOUNT_PANEL}
      onClose={onClose}
      onDone={onSent}
      words={{
        title: c.recountTitle,
        subject: storeName,
        submit: t("counts.recount.action", { count: productIds.length }),
        label: t("counts.recount.reason"),
        missing: t("counts.recount.error.reason"),
        failed: c.recountFailed,
      }}
      intro={
        <>
          <p className="d-muted">{c.recountBody(storeName, productIds.length)}</p>
          <ul className="d-count-recountlist">
            {productIds.map((id) => (
              <li key={id}>
                <NameOrRef id={id} name={names.get(id)} />
              </li>
            ))}
          </ul>
        </>
      }
      fingerprint={(reason) => JSON.stringify(body(reason))}
      send={(reason, key) => requestCountRecount(session.storeId, session.id, body(reason), key)}
    />
  );
}
