/**
 * RTV-91: what a failed opening batch needs next. The next step in words, the
 * check of what ERPNext holds, the failed parts (each can be sent again once its
 * cause is fixed there) and the documents a person must deal with in ERPNext.
 * Nothing here is judged: every state is `recovery`'s, and Retail Tower never
 * cancels a document in ERPNext. A tenant_admin sees the same without actions.
 */
import { Banner } from "@/components/Banner";
import { DataTableScroll } from "@/components/DataTableScroll";
import { GatedButton } from "@/components/GatedButton";
import { formatDateTime, formatNumber, useT } from "@/i18n";
import type { BooksCutover, BooksCutoverRecovery } from "@/lib/books-cutover-queries";
import {
  askedTooEarly,
  canLook,
  canSendAgain,
  documentAdviceKey,
  documentStateKey,
  isOver,
  lookFailureKey,
  lookMissed,
  nextStepKey,
  partNotice,
  reasonKey,
  recoveryOf,
  showsEarlierDoubt,
} from "./openingRecovery";
import {
  type OpeningLook,
  type OpeningPartRepair,
  useOpeningLook,
  useOpeningPartRepair,
} from "./useOpeningRecovery";

type StoreNames = ReadonlyMap<string, string>;

function StoreName({ id, storeNames }: Readonly<{ id: string; storeNames: StoreNames }>) {
  return <bdi dir="auto">{storeNames.get(id) ?? id}</bdi>;
}

function LookNote({
  look,
  recovery,
}: Readonly<{ look: OpeningLook; recovery: BooksCutoverRecovery }>) {
  const t = useT();
  if (look.awaited) {
    return (
      <Banner
        variant="info"
        message={t(
          askedTooEarly(look.awaited, recovery)
            ? "booksCutover.look.awaitedTooEarly"
            : "booksCutover.look.awaited",
        )}
      />
    );
  }
  // A check that ended since answers more than a press whose own answer was lost.
  const failure = look.request && !look.ended ? lookFailureKey(look.request) : undefined;
  if (failure) {
    const requestId =
      look.request && "requestId" in look.request ? look.request.requestId : undefined;
    return <Banner variant="danger" message={t(failure)} requestId={requestId} />;
  }
  if (look.lost) return <Banner variant="warning" message={t("booksCutover.look.lost")} />;
  // Another session's check may count since: then this one's miss says nothing any more.
  const missed = look.ended?.missed && lookMissed(look.ended.requestedAt, recovery);
  if (missed && canLook(recovery)) {
    return <Banner variant="warning" message={t("booksCutover.look.missed")} />;
  }
  return null;
}

function LookAction({
  tenantId,
  recovery,
}: Readonly<{ tenantId: string; recovery: BooksCutoverRecovery }>) {
  const t = useT();
  const look = useOpeningLook(tenantId);
  return (
    <>
      <LookNote look={look} recovery={recovery} />
      {canLook(recovery) ? (
        <div className="books-cutover__look">
          <GatedButton
            type="button"
            className={recovery.blockedBy === null ? "btn-secondary" : "btn-primary"}
            busy={look.asking || look.awaited !== undefined}
            onClick={look.ask}
          >
            {t("booksCutover.look.ask")}
          </GatedButton>
        </div>
      ) : null}
    </>
  );
}

function Figures({ recovery }: Readonly<{ recovery: BooksCutoverRecovery }>) {
  const t = useT();
  if (!recovery.lookedAt) return null;
  return (
    <ul className="books-cutover__facts" data-testid="books-cutover-look-facts">
      <li>{t("booksCutover.look.lookedAt", { at: formatDateTime(recovery.lookedAt) })}</li>
      {recovery.keptPartCount > 0 ? (
        <>
          <li>{t("booksCutover.look.kept", { count: recovery.keptPartCount })}</li>
          <li>{t("booksCutover.look.keptWrong")}</li>
        </>
      ) : null}
      {recovery.gonePartCount > 0 ? (
        <li>{t("booksCutover.look.gone", { count: recovery.gonePartCount })}</li>
      ) : null}
    </ul>
  );
}

function ListedOf({ listed, total }: Readonly<{ listed: number; total: number }>) {
  const t = useT();
  if (listed >= total) return null;
  return (
    <p className="books-cutover__read">
      {t("booksCutover.recovery.listed", {
        listed: formatNumber(listed),
        total: formatNumber(total),
      })}
    </p>
  );
}

function FailedParts({
  recovery,
  batchId,
  storeNames,
  repair,
}: Readonly<{
  recovery: BooksCutoverRecovery;
  batchId: string | null;
  storeNames: StoreNames;
  repair: OpeningPartRepair | undefined;
}>) {
  const t = useT();
  return (
    <>
      <h4 id="books-cutover-parts-title">{t("booksCutover.part.caption")}</h4>
      <DataTableScroll captionId="books-cutover-parts-title">
        <table
          className="data-table"
          aria-labelledby="books-cutover-parts-title"
          data-testid="books-cutover-failed-parts"
        >
          <thead>
            <tr>
              <th scope="col">{t("booksCutover.part.part")}</th>
              <th scope="col">{t("booksCutover.part.reason")}</th>
              {repair ? <th scope="col">{t("booksCutover.part.action")}</th> : null}
            </tr>
          </thead>
          <tbody>
            {recovery.failedParts.map((p) => (
              <tr key={p.workItemRef} className="data-table__row data-table__row--static">
                <td id={`part-${p.workItemRef}`}>
                  {p.storeId ? (
                    <>
                      {t("booksCutover.part.stock")}{" "}
                      <StoreName id={p.storeId} storeNames={storeNames} />
                    </>
                  ) : (
                    t("booksCutover.part.ledger")
                  )}
                </td>
                <td>
                  {t(reasonKey(p.failureCode))}
                  {p.failureCode ? (
                    <>
                      {" "}
                      <bdi dir="ltr">({p.failureCode})</bdi>
                    </>
                  ) : null}
                </td>
                {repair ? (
                  <td>
                    {canSendAgain(p, recovery) ? (
                      <GatedButton
                        type="button"
                        id={`send-${p.workItemRef}`}
                        className="btn-secondary"
                        aria-labelledby={`send-${p.workItemRef} part-${p.workItemRef}`}
                        busy={repair.pending === p.workItemRef}
                        disabled={repair.pending !== undefined && repair.pending !== p.workItemRef}
                        onClick={() =>
                          repair.send({
                            workItemRef: p.workItemRef,
                            batchId,
                            lastChangedAt: recovery.lastChangedAt,
                          })
                        }
                      >
                        {t("booksCutover.part.send")}
                      </GatedButton>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </DataTableScroll>
      <ListedOf listed={recovery.failedParts.length} total={recovery.failedPartCount} />
    </>
  );
}

function Documents({
  recovery,
  storeNames,
}: Readonly<{ recovery: BooksCutoverRecovery; storeNames: StoreNames }>) {
  const t = useT();
  if (recovery.documents.length === 0) return null;
  return (
    <>
      <h4 id="books-cutover-documents-title">{t("booksCutover.document.caption")}</h4>
      <DataTableScroll captionId="books-cutover-documents-title">
        <table
          className="data-table"
          aria-labelledby="books-cutover-documents-title"
          data-testid="books-cutover-documents"
        >
          <thead>
            <tr>
              <th scope="col">{t("booksCutover.document.document")}</th>
              <th scope="col">{t("booksCutover.document.state")}</th>
              <th scope="col">{t("booksCutover.document.todo")}</th>
            </tr>
          </thead>
          <tbody>
            {recovery.documents.map((d) => {
              const state = documentStateKey(d.state);
              return (
                <tr
                  key={`${d.doctype}|${d.name}`}
                  className="data-table__row data-table__row--static"
                >
                  <td>
                    <bdi dir="ltr">
                      {d.doctype} {d.name}
                    </bdi>
                    {d.storeId ? (
                      <>
                        {" "}
                        <StoreName id={d.storeId} storeNames={storeNames} />
                      </>
                    ) : null}
                  </td>
                  <td>{state ? t(state) : <bdi dir="ltr">{d.state}</bdi>}</td>
                  <td>{t(documentAdviceKey(d, recovery))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </DataTableScroll>
      <ListedOf listed={recovery.documents.length} total={recovery.documentCount} />
    </>
  );
}

function PartNotice({
  repair,
  cutover,
}: Readonly<{ repair: OpeningPartRepair; cutover: BooksCutover }>) {
  const t = useT();
  const { sent, pending } = repair;
  if (!sent || pending !== undefined || isOver(sent, cutover)) return null;
  const { variant, key } = partNotice(sent.answer);
  const requestId = "requestId" in sent.answer ? sent.answer.requestId : undefined;
  return (
    <>
      <Banner variant={variant} message={t(key)} requestId={requestId} />
      {showsEarlierDoubt(sent.answer, sent.earlierUnknown) ? (
        <Banner variant="warning" message={t("booksCutover.part.earlierUnknown")} />
      ) : null}
    </>
  );
}

/**
 * Mounted for every status, so the answer to "send this part again" stays on
 * screen after the batch stops being `failed`, or is replaced.
 */
export function RecoveryArea({
  cutover,
  tenantId,
  storeNames,
  manage,
  onAnswered,
}: Readonly<{
  cutover: BooksCutover;
  tenantId: string;
  storeNames: StoreNames;
  manage: boolean;
  onAnswered: () => void;
}>) {
  const t = useT();
  const repair = useOpeningPartRepair(tenantId, onAnswered);
  const recovery = recoveryOf(cutover);
  const notice = <PartNotice repair={repair} cutover={cutover} />;
  if (!recovery) return notice;
  return (
    <section
      className="books-cutover__recovery"
      aria-labelledby="books-cutover-recovery-title"
      data-testid="books-cutover-recovery"
    >
      <h3 id="books-cutover-recovery-title" className="surface__section-title">
        {t("booksCutover.recovery.title")}
      </h3>
      {notice}
      <p data-testid="books-cutover-next">
        <strong>{t("booksCutover.recovery.nextLabel")}</strong> {t(nextStepKey(recovery))}
      </p>
      <Figures recovery={recovery} />
      {manage ? <LookAction tenantId={tenantId} recovery={recovery} /> : null}
      <Documents recovery={recovery} storeNames={storeNames} />
      <p>{t("booksCutover.recovery.ways")}</p>
      <FailedParts
        recovery={recovery}
        batchId={cutover.latestBatchId}
        storeNames={storeNames}
        repair={manage ? repair : undefined}
      />
    </section>
  );
}
