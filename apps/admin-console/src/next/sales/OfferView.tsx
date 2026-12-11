import { type Locale, type MessageKey, useT } from "@/i18n";
import type { Offer } from "@/lib/offer-queries";
import { type OfferAccess, type OfferActions, offerAccess, offerActions } from "@/lib/offerLogic";
import { type OfferNotice, type OfferOutcome, noticeOf } from "@/lib/offerOutcomes";
import { type OfferReadError, useOffer, useOfferWrites } from "@/lib/useOffers";
import { useRateLimit } from "@/lib/useRateLimit";
import type { SaleScope } from "@/sales-core/useSales";
import { isUuid } from "@/stock-core/inventoryReadLogic";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { useFocusAfterMove } from "../panel/useFocusAfterMove";
import { usePanel } from "../panel/usePanel";
import { dateTimeYearLabel } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStoreRow } from "../types";
import { Button, ConfirmDialog } from "../ui";
import { useStoreAccess } from "../useStoreAccess";
import { LoadingPanel } from "../workspace";
import { OfferPauseSheet } from "./OfferPauseSheet";
import { OfferStatePill, OfferStores, Schedule, useOwnStoresOnly } from "./Offers";
import { OFFER_PAUSE_PANEL, classicOfferPath, offerName, offersPath } from "./offersLogic";
import { BackLink, Facts, NoticeLine, ViewHead } from "./writeParts";
import "./writes.css";

/**
 * RT-1763 (W9) one offer in VNext (`/next/sales/offers/:offerId`), read from the server
 * (`consoleGetOffer`): state, the published version a till applies, schedule, stores, the draft,
 * and the pauses with their reasons. The lifecycle is classic's (`offerActions`, the server
 * re-checks each): Pause in the side sheet; Resume, End and Archive after a confirm naming the
 * offer and what the step does; a paused store resumes on its own line. Every write is keyed by
 * `useOfferWrites`, held by this page: an unclear answer keeps the confirm (or the sheet) and a
 * retry resends the same key. Edit opens the classic editor (D2).
 */

const READ_KEYS: Record<OfferReadError["kind"], MessageKey> = {
  session: "offers.error.session",
  forbidden: "offers.error.forbidden",
  notFound: "offers.page.notFound",
  generic: "offers.page.loadFailed",
};

const STATE_H = "d-offer-state-h";
const PAUSE = "d-offer-pause";

type Confirming = "resume" | "end" | "archive";

const CONFIRM: Record<
  Confirming,
  { open: MessageKey; prompt: MessageKey; ok: MessageKey; done: MessageKey }
> = {
  resume: {
    open: "offers.resume.open",
    prompt: "offers.resume.prompt",
    ok: "offers.resume.confirm",
    done: "offers.resume.done",
  },
  end: {
    open: "offers.end.open",
    prompt: "offers.end.prompt",
    ok: "offers.end.confirm",
    done: "offers.end.done",
  },
  archive: {
    open: "offers.archive.open",
    prompt: "offers.archive.prompt",
    ok: "offers.archive.confirm",
    done: "offers.archive.done",
  },
};

function Pauses({
  offer,
  stores,
  locale,
  canResume,
  busy,
  onResume,
}: Readonly<{
  offer: Offer;
  stores: readonly ScopeStoreRow[];
  locale: Locale;
  canResume: boolean;
  busy: boolean;
  onResume: (storeId: string) => void;
}>) {
  const t = useT();
  if (!offer.pause && offer.pausedStores.length === 0) return null;
  const nameOf = (id: string) => stores.find((s) => s.id === id)?.name ?? id;
  return (
    <section className="d-sw-body" aria-label={t("offers.facts.pauses")}>
      <h3 className="d-sw-title">{t("offers.facts.pauses")}</h3>
      {offer.pause ? (
        <p>
          <strong>{t("offers.facts.wholePause")}</strong> ·{" "}
          <span className="d-tnum">{dateTimeYearLabel(offer.pause.pausedAt, locale)}</span> ·{" "}
          <bdi dir="auto">{offer.pause.reason}</bdi>
        </p>
      ) : null}
      {offer.pausedStores.length > 0 ? (
        <ul className="d-sw-list">
          {offer.pausedStores.map((p) => (
            <li key={p.storeId}>
              <span>
                <bdi dir="auto">{nameOf(p.storeId)}</bdi> ·{" "}
                <span className="d-tnum">{dateTimeYearLabel(p.pausedAt, locale)}</span> ·{" "}
                <bdi dir="auto">{p.reason}</bdi>
              </span>
              {canResume ? (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => onResume(p.storeId)}
                  aria-label={t("offers.facts.resumeStoreLabel", { name: nameOf(p.storeId) })}
                >
                  {t("offers.facts.resumeStore")}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function OfferFacts({
  offer,
  stores,
  locale,
}: Readonly<{ offer: Offer; stores: readonly ScopeStoreRow[]; locale: Locale }>) {
  const t = useT();
  const current = offer.currentVersion;
  const when = (at: string) => <span className="d-tnum">{dateTimeYearLabel(at, locale)}</span>;
  return (
    <Facts
      rows={[
        [
          t("offers.facts.published"),
          current ? (
            <span key="v">
              {t("offers.facts.version", { version: current.version })} ·{" "}
              {when(current.publishedAt)}
            </span>
          ) : (
            t("offers.facts.neverPublished")
          ),
        ],
        current
          ? [
              t("offers.facts.schedule"),
              <Schedule key="s" schedule={current.definition.schedule} />,
            ]
          : null,
        current
          ? [
              t("offers.facts.stores"),
              <OfferStores
                key="st"
                scope={current.definition.storeScope}
                stores={stores}
                locale={locale}
              />,
            ]
          : null,
        [
          t("offers.facts.draft"),
          offer.draft
            ? t("offers.facts.draftRevision", { revision: offer.draft.draftRevision })
            : t("offers.facts.noDraft"),
        ],
        offer.endedAt ? [t("offers.facts.endedAt"), when(offer.endedAt)] : null,
        offer.archivedAt ? [t("offers.facts.archivedAt"), when(offer.archivedAt)] : null,
      ]}
    />
  );
}

/** The page when the offer cannot be read; a cancel or pause answer already known stays above. */
function ReadFailed({
  error,
  notice,
  retry,
}: Readonly<{
  error: OfferReadError | undefined;
  notice: OfferNotice | undefined;
  retry: () => void;
}>) {
  const t = useT();
  const kind = error?.kind ?? "generic";
  return (
    <section className="d-panel d-sw-pad">
      {notice ? <NoticeLine messageKey={notice.messageKey} requestId={notice.requestId} /> : null}
      <NoticeLine
        messageKey={READ_KEYS[kind]}
        requestId={error?.requestId}
        retry={kind === "generic" ? retry : undefined}
        retryLabel={t("catalog.picker.retry")}
      />
    </section>
  );
}

/** The lifecycle buttons this caller is offered (`offerActions`), and Edit in the classic editor. */
function Actions({
  offerId,
  actions,
  disabled,
  onPause,
  onStep,
}: Readonly<{
  offerId: string;
  actions: OfferActions;
  disabled: boolean;
  onPause: () => void;
  onStep: (step: Confirming) => void;
}>) {
  const t = useT();
  const steps = (["resume", "end", "archive"] as const).filter((s) => actions[s]);
  if (!(actions.edit || actions.pause || steps.length > 0)) return null;
  return (
    <div className="d-sw-actions">
      {actions.pause ? (
        <Button id={PAUSE} disabled={disabled} onClick={onPause}>
          {t("offers.pause.open")}
        </Button>
      ) : null}
      {steps.map((s) => (
        <Button
          key={s}
          variant={s === "resume" ? "secondary" : "danger"}
          disabled={disabled}
          onClick={() => onStep(s)}
        >
          {t(CONFIRM[s].open)}
        </Button>
      ))}
      {actions.edit ? (
        <Link className="d-btn" to={classicOfferPath(offerId)}>
          {t("offers.next.edit")}
        </Link>
      ) : null}
    </div>
  );
}

/** Which write is in flight: a confirmed step, or one store's resume. */
type Busy = Confirming | { store: string } | null;

function Body({
  scope,
  offerId,
  locale,
}: Readonly<{ scope: SaleScope; offerId: string; locale: Locale }>) {
  const t = useT();
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const { offer, isLoading, error, reload } = useOffer(scope.tenantId, offerId);
  // Held here, not in a sheet or a confirm: an unclear answer's key outlives both.
  const writes = useOfferWrites(scope.tenantId);
  const access: OfferAccess = offerAccess(scope.role, useStoreAccess());
  const ownOnly = useOwnStoresOnly(scope.role);
  const waiting = useRateLimit().active;
  const toast = useToast();
  const [notice, setNotice] = useState<OfferNotice | undefined>();
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const shows = (v: string) => v === OFFER_PAUSE_PANEL;
  const focus = useMemo(() => ({ [OFFER_PAUSE_PANEL]: { opener: PAUSE, fallback: STATE_H } }), []);
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  useFocusAfterMove(offer?.state ?? "", PAUSE, STATE_H);

  if (isLoading) return <LoadingPanel label={t("common.loading")} height={200} />;
  if (error || !offer) {
    return <ReadFailed error={error} notice={notice} retry={() => void reload()} />;
  }

  const name = offerName(offer.draft?.definition ?? offer.currentVersion?.definition, locale);
  const actions = offerActions(offer, access);
  // Only a success is a toast; anything else stays on the page, with its request id.
  const answered = (outcome: OfferOutcome<Offer>, done: MessageKey) => {
    const n = noticeOf(outcome, done);
    if (outcome.kind === "ok") {
      setNotice(undefined);
      toast.note(t(done));
    } else setNotice(n);
  };
  const confirm = async (): Promise<void> => {
    if (!confirming || busy) return;
    const step = confirming;
    setBusy(step);
    let outcome: OfferOutcome<Offer>;
    if (step === "resume") outcome = await writes.resume(offer.offerId, {});
    else if (step === "end") outcome = await writes.end(offer.offerId);
    else outcome = await writes.archive(offer.offerId);
    setBusy(null);
    answered(outcome, CONFIRM[step].done);
    // A terminal answer closes the confirm; an unclear one keeps it so the same key can retry.
    if (outcome.kind !== "failed" || !outcome.keepKey) setConfirming(null);
  };
  const resumeStore = async (storeId: string): Promise<void> => {
    if (busy) return;
    setBusy({ store: storeId });
    const outcome = await writes.resume(offer.offerId, { storeIds: [storeId] });
    setBusy(null);
    answered(outcome, "offers.resume.done");
  };
  return (
    <>
      <Panel id={STATE_H} title={name} aside={<OfferStatePill state={offer.state} />}>
        <div className="d-sw-body">
          {notice ? (
            <NoticeLine messageKey={notice.messageKey} requestId={notice.requestId} />
          ) : null}
          <OfferFacts offer={offer} stores={stores.rows} locale={locale} />
          {ownOnly ? <p className="d-muted">{t("offers.facts.ownStoresNote")}</p> : null}
          <Actions
            offerId={offer.offerId}
            actions={actions}
            disabled={busy !== null || waiting}
            onPause={() => panel.open(OFFER_PAUSE_PANEL)}
            onStep={(step) => {
              // A new confirm starts without the last answer's words.
              setNotice(undefined);
              setConfirming(step);
            }}
          />
        </div>
        <Pauses
          offer={offer}
          stores={stores.rows}
          locale={locale}
          canResume={actions.resume}
          busy={busy !== null || waiting}
          onResume={(id) => void resumeStore(id)}
        />
      </Panel>
      {confirming ? (
        <ConfirmDialog
          title={t(CONFIRM[confirming].ok)}
          body={
            <>
              <p>
                <bdi dir="auto">{name}</bdi>
              </p>
              <p>{t(CONFIRM[confirming].prompt)}</p>
              {/* An unclear answer keeps the confirm: say why here, where the retry is. */}
              {notice && busy === null ? (
                <NoticeLine messageKey={notice.messageKey} requestId={notice.requestId} />
              ) : null}
            </>
          }
          confirmLabel={t(CONFIRM[confirming].ok)}
          cancelLabel={t("offers.lifecycle.keep")}
          destructive={confirming !== "resume"}
          busy={busy === confirming}
          confirmDisabled={waiting}
          onConfirm={() => void confirm()}
          onCancel={() => {
            if (!busy) setConfirming(null);
          }}
        />
      ) : null}
      {panel.panel === OFFER_PAUSE_PANEL && actions.pause ? (
        <OfferPauseSheet
          offer={offer}
          name={name}
          access={access}
          stores={stores}
          draft={draft}
          panel={OFFER_PAUSE_PANEL}
          pause={(body) => writes.pause(offer.offerId, body)}
          onClose={panel.close}
          onPaused={() => {
            panel.close();
            setNotice(undefined);
            toast.note(t("offers.pause.done"));
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}

export function OfferView({
  scope,
  offerId,
  locale,
}: Readonly<{ scope: SaleScope; offerId: string; locale: Locale }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <BackLink to={offersPath()} label={t("offers.page.back")} />
      <ViewHead title={t("offers.list.title")} />
      {isUuid(offerId) ? (
        // A new offer is a new set of writes: no key, notice or confirm carries over.
        <Body key={offerId} scope={scope} offerId={offerId} locale={locale} />
      ) : (
        <section className="d-panel">
          <div className="d-empty">
            <h3>{t("offers.page.notFound")}</h3>
          </div>
        </section>
      )}
    </>
  );
}
