import type { CatalogScope } from "@/catalog-core/useCatalog";
import { useLocale, useT } from "@/i18n";
import { type ReviewQueueItem, resolutionActionKey } from "@/lib/unknown-items-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import {
  useUnknownItemDismiss,
  useUnknownItemInspect,
  useUnknownItemReopen,
} from "@/lib/useUnknownItemQueries";
import { useState } from "react";
import { Link } from "react-router";
import { useShell } from "../frame/context";
import { allowedLink } from "../links";
import { dateTimeLabel } from "../today/format";
import { Button, ConfirmDialog } from "../ui";
import { InspectorFrame } from "./InspectorFrame";
import { LinkSheet } from "./UnmatchedLink";
import type { ProductsCopy } from "./copy";
import { Loading } from "./parts";
import { CLASSIC_UNMATCHED, canCreateFromUnmatched } from "./unmatchedLogic";
import {
  EntryStatus,
  type Failure,
  FailureLine,
  FailureOf,
  Identifier,
  typeLabel,
  useStoreName,
} from "./unmatchedParts";

/**
 * RT-1742 (S4) the contextual inspector of one unmatched barcode: the entry as `GET …/{id}` serves
 * it (deep-linkable as `?sel=`), and its actions by state, as the classic drawer offers them (VG-5):
 * a pending entry can be linked to a product or dismissed; a dismissed one can be reopened. Create
 * from the barcode stays on the current console, for owner and organization admin only (S4-D1
 * option A). Each write is one command, never retried on its own; a 409 reads the entry again.
 */
interface Props {
  c: ProductsCopy;
  id: string;
  scope: CatalogScope;
  onClose: () => void;
  /** Show another entry (reopen answers with a new pending entry). */
  onOpen: (id: string) => void;
  say: (text: string) => void;
}

function Facts({ c, item }: Readonly<{ c: ProductsCopy; item: ReviewQueueItem }>) {
  const t = useT();
  const locale = useLocale();
  const storeName = useStoreName(c);
  const action = resolutionActionKey(item.resolution_action);
  return (
    <dl className="d-kv">
      <dt>{t("unknownItems.field.identifier")}</dt>
      <dd>
        <Identifier value={item.identifier_value} />
      </dd>
      <dt>{t("unknownItems.field.identifierType")}</dt>
      <dd>{typeLabel(t, item.identifier_type)}</dd>
      <dt>{t("unknownItems.field.store")}</dt>
      <dd>
        <bdi>{storeName(item.store_id)}</bdi>
      </dd>
      <dt>{t("unknownItems.field.source")}</dt>
      <dd>
        {item.source_system ? (
          <Identifier value={item.source_system} />
        ) : (
          <span className="d-muted">{c.uNoSource}</span>
        )}
      </dd>
      <dt>{t("unknownItems.field.encounteredAt")}</dt>
      <dd>
        <span className="d-tnum">{dateTimeLabel(item.encountered_at, locale)}</span>
      </dd>
      <dt>{t("unknownItems.field.status")}</dt>
      <dd>
        <EntryStatus status={item.resolution_status} />
      </dd>
      {action ? (
        <>
          <dt>{t("unknownItems.field.resolutionAction")}</dt>
          <dd>{t(action)}</dd>
        </>
      ) : null}
      {item.resolved_at ? (
        <>
          <dt>{t("unknownItems.field.resolvedAt")}</dt>
          <dd>
            <span className="d-tnum">{dateTimeLabel(item.resolved_at, locale)}</span>
          </dd>
        </>
      ) : null}
    </dl>
  );
}

/** Dismiss one pending entry behind a confirm that states the consequence. */
function DismissAction({
  c,
  item,
  tenantId,
  onDone,
  onSettled,
}: Readonly<{
  c: ProductsCopy;
  item: ReviewQueueItem;
  tenantId: string | null;
  onDone: () => void;
  onSettled: () => void;
}>) {
  const t = useT();
  const dismiss = useUnknownItemDismiss(tenantId);
  const waiting = useRateLimit().active;
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  async function confirm(): Promise<void> {
    if (dismiss.isPending || waiting) return;
    setFailure(null);
    try {
      const res = await dismiss.mutateAsync(item.id);
      if (res.ok) {
        setOpen(false);
        onDone();
      } else if (res.render.kind === "already-reconciled") {
        setOpen(false);
        onSettled();
      } else {
        setFailure({ kind: "render", render: res.render });
      }
    } catch {
      setFailure({ kind: "server" });
    }
  }

  return (
    <>
      <Button
        variant="quiet"
        onClick={() => {
          setFailure(null);
          setOpen(true);
        }}
      >
        {c.uDismissOne}
      </Button>
      {open ? (
        <ConfirmDialog
          title={c.uDismissTitle}
          body={
            <>
              <p>
                {typeLabel(t, item.identifier_type)} <Identifier value={item.identifier_value} />
              </p>
              <p>{c.uConsequence}</p>
              <p>{c.uReopenable}</p>
              <FailureOf failure={failure} />
            </>
          }
          confirmLabel={c.uDismissOne}
          cancelLabel={c.cancel}
          destructive
          busy={dismiss.isPending}
          confirmDisabled={waiting}
          // A dismiss in flight is held: the dialog stays until it answers.
          onCancel={() => !dismiss.isPending && setOpen(false)}
          onConfirm={() => void confirm()}
        />
      ) : null}
    </>
  );
}

/** Reopen a dismissed entry (keyed). The server answers with a new pending entry, shown next. */
function ReopenAction({
  c,
  item,
  scope,
  onReopened,
  onSettled,
  onBusy,
}: Readonly<{
  c: ProductsCopy;
  item: ReviewQueueItem;
  scope: CatalogScope;
  onReopened: (next: ReviewQueueItem) => void;
  onSettled: () => void;
  /** Holds the inspector open while the reopen is in flight (its answer opens the new entry). */
  onBusy: (busy: boolean) => void;
}>) {
  const t = useT();
  const reopen = useUnknownItemReopen(scope.tenantId);
  const waiting = useRateLimit().active;
  const [failure, setFailure] = useState<Failure | null>(null);
  const forbidden =
    failure?.kind === "render" &&
    failure.render.messageKey === "unknownItems.errors.reopenForbidden";

  async function run(): Promise<void> {
    if (reopen.isPending || waiting) return;
    setFailure(null);
    onBusy(true);
    try {
      const res = await reopen.mutateAsync(item.id);
      if (res.ok) onReopened(res.value);
      else if (res.render.kind === "already-reconciled") onSettled();
      else setFailure({ kind: "render", render: res.render });
    } catch {
      setFailure({ kind: "server" });
    } finally {
      onBusy(false);
    }
  }

  return (
    <div className="d-stack">
      <FailureOf failure={failure} />
      {forbidden && scope.activeStoreId ? (
        <p className="d-muted d-prod-note">{c.uReopenScopeHint}</p>
      ) : null}
      <p className="d-muted d-prod-note">{t("unknownItems.reopen.hint")}</p>
      <Button
        variant="primary"
        onClick={() => void run()}
        disabled={waiting || reopen.isPending}
        aria-busy={reopen.isPending || undefined}
      >
        {t("unknownItems.reopen.action")}
      </Button>
    </div>
  );
}

function PendingActions({
  c,
  item,
  scope,
  say,
  onSettled,
}: Readonly<{
  c: ProductsCopy;
  item: ReviewQueueItem;
  scope: CatalogScope;
  say: (text: string) => void;
  onSettled: () => void;
}>) {
  const t = useT();
  const { adapter } = useShell();
  const [linking, setLinking] = useState(false);
  const waiting = useRateLimit().active;
  const create = canCreateFromUnmatched(scope.role)
    ? allowedLink(CLASSIC_UNMATCHED, adapter.allowedPaths)
    : null;
  return (
    <>
      <Button
        id="d-prod-unm-link"
        variant="primary"
        disabled={waiting}
        onClick={() => setLinking(true)}
      >
        {t("unknownItems.link.action")}
      </Button>
      <DismissAction
        c={c}
        item={item}
        tenantId={scope.tenantId}
        onDone={() => say(c.uDismissed)}
        onSettled={onSettled}
      />
      {create ? (
        <Link className="d-btn d-btn--text" to={create}>
          {c.uCreateClassic}
        </Link>
      ) : null}
      {linking ? (
        <LinkSheet
          c={c}
          item={item}
          tenantId={scope.tenantId}
          onClose={() => setLinking(false)}
          onLinked={() => {
            setLinking(false);
            say(c.uLinked);
          }}
          onSettled={() => {
            setLinking(false);
            onSettled();
          }}
        />
      ) : null}
    </>
  );
}

/** The item read failed before any answer (network): the shared generic words, with Retry. */
const READ_FAILED = { kind: "generic", messageKey: "errors.generic" } as const;

export function UnmatchedInspector({ c, id, scope, onClose, onOpen, say }: Readonly<Props>) {
  const { result, isLoading, failed, retry } = useUnknownItemInspect(id);
  const [settled, setSettled] = useState(false);
  const [busy, setBusy] = useState(false);
  const item = result?.kind === "item" ? result.item : undefined;
  const error = result?.kind === "error" ? result.render : undefined;
  const onSettled = () => setSettled(true);
  let footer: React.ReactNode = null;
  if (item?.resolution_status === "pending") {
    footer = <PendingActions c={c} item={item} scope={scope} say={say} onSettled={onSettled} />;
  } else if (item?.resolution_status === "dismissed") {
    footer = (
      <ReopenAction
        c={c}
        item={item}
        scope={scope}
        onSettled={onSettled}
        onBusy={setBusy}
        onReopened={(next) => {
          say(c.uReopened);
          onOpen(next.id);
        }}
      />
    );
  }
  return (
    <InspectorFrame
      rowId={id}
      heading={
        <>
          <span className="d-sr">{c.uInspectorTitle}: </span>
          {item ? <Identifier value={item.identifier_value} /> : c.uInspectorTitle}
        </>
      }
      closeLabel={c.close}
      // A reopen in flight is held: its answer opens the new entry (Browser Back is separate).
      onClose={() => !busy && onClose()}
      footer={footer}
      footerKey={item?.resolution_status}
    >
      {isLoading ? <Loading c={c} height={200} /> : null}
      {error ? <FailureLine render={error} /> : null}
      {failed ? (
        <FailureLine render={READ_FAILED}>
          <button type="button" className="d-btn d-btn--sm" onClick={retry}>
            {c.retry}
          </button>
        </FailureLine>
      ) : null}
      {settled ? <output className="d-linebanner">{c.uSettledElsewhere}</output> : null}
      {item ? <Facts c={c} item={item} /> : null}
    </InspectorFrame>
  );
}
