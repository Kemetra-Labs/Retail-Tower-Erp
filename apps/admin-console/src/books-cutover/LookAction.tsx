/**
 * RTV-91, RTV-92: the check of what ERPNext holds, for a failed opening batch and
 * for a first opening whose conditions only ERPNext can answer. One press asks;
 * the answer is only ever read from the cutover itself.
 */
import { Banner } from "@/components/Banner";
import { GatedButton } from "@/components/GatedButton";
import { useT } from "@/i18n";
import type { BooksCutover } from "@/lib/books-cutover-queries";
import {
  askedTooEarly,
  lookFailureKey,
  lookHelps,
  lookUnanswered,
  recoveryOf,
  sendBlockKey,
} from "./openingRecovery";
import { type OpeningLook, useOpeningLook } from "./useOpeningRecovery";

function LookNote({ look, cutover }: Readonly<{ look: OpeningLook; cutover: BooksCutover }>) {
  const t = useT();
  const recovery = recoveryOf(cutover);
  if (look.awaited) {
    return (
      <Banner
        variant="info"
        message={t(
          recovery && askedTooEarly(look.awaited, recovery)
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
  const missed = look.ended?.missed && lookUnanswered(look.ended.requestedAt, cutover);
  if (missed && lookHelps(cutover)) {
    return <Banner variant="warning" message={t("booksCutover.look.missed")} />;
  }
  return null;
}

export function LookAction({
  tenantId,
  cutover,
}: Readonly<{ tenantId: string; cutover: BooksCutover }>) {
  const t = useT();
  const look = useOpeningLook(tenantId);
  return (
    <>
      <LookNote look={look} cutover={cutover} />
      {lookHelps(cutover) ? (
        <div className="books-cutover__look">
          <GatedButton
            type="button"
            className={sendBlockKey(cutover) ? "btn-primary" : "btn-secondary"}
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
