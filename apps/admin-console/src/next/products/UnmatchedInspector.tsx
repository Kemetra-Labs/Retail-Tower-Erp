import { type MessageKey, useLocale, useT } from "@/i18n";
import {
  type ReviewQueueItem,
  type UnknownItemErrorRender,
  identifierTypeKey,
  resolutionActionKey,
  resolutionStatusKey,
} from "@/lib/unknown-items-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import {
  useUnknownItemDismiss,
  useUnknownItemInspect,
  type useUnknownItemReopen,
} from "@/lib/useUnknownItemQueries";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { isSheet, useSheetContainment } from "../today/RecordPanel";
import { dateTimeLabel } from "../today/format";
import { ConfirmDialog, Scrim, Skeleton, trapTab } from "../ui";
import { UnmatchedLink } from "./UnmatchedLink";
import { productPath } from "./logic";
import type { UnmatchedCopy } from "./unmatchedCopy";
import { SourceValue, UnmatchedNotice, type UnmatchedNoticeRender } from "./unmatchedParts";

/**
 * RT-1742 (S4) the Unmatched view's inspector: one `GET …/unknown-items/{id}` for the item in
 * `?item=`. Its actions follow the item's lifecycle and the existing commands: a pending code is
 * linked (picker only) or dismissed behind a confirm; a dismissed one is reopened, which opens a new
 * pending entry the inspector then follows. Create stays on the current console (S4-D1 option A).
 * Refusals use the shared unknown-items words; nothing is retried on its own.
 */
const SHEET_QUERY = "(max-width: 1279.98px)";
const NOT_AVAILABLE: UnknownItemErrorRender = {
  kind: "not-found",
  messageKey: "unknownItems.errors.notFound",
};
const REOPEN_FORBIDDEN: MessageKey = "unknownItems.errors.reopenForbidden";

export interface InspectorProps {
  c: UnmatchedCopy;
  /** Null when `?item=` is not an id the API would accept: shown as not available, no request. */
  itemId: string | null;
  tenantId: string | null;
  storeInScope: boolean;
  storeName: (storeId: string) => string;
  /** The classic create link, when this role may create and the console offers the screen. */
  createHref: string | null;
  onClose: () => void;
  /** Reopen answered with a pending entry: the inspector follows its id. */
  onFollow: (id: string) => void;
  onDone: (text: string) => void;
  /**
   * The reopen mutation, held by the view so its idempotency key outlives this inspector: an
   * uncertain answer retried after closing and reopening the item replays the same key.
   */
  reopen: ReturnType<typeof useUnknownItemReopen>;
}

function label(t: ReturnType<typeof useT>, key: MessageKey | null, raw: string): string {
  return key ? t(key) : raw;
}

function ResolvedFacts({ c, item }: Readonly<{ c: UnmatchedCopy; item: ReviewQueueItem }>) {
  const t = useT();
  const locale = useLocale();
  if (item.resolution_status === "pending") return null;
  const product = item.resolved_product_id;
  return (
    <>
      <dt>{c.resolution}</dt>
      <dd>
        {label(t, resolutionActionKey(item.resolution_action), item.resolution_action ?? "—")}
      </dd>
      <dt>{c.resolvedAt}</dt>
      <dd>
        <span className="d-num">
          {item.resolved_at ? dateTimeLabel(item.resolved_at, locale) : "—"}
        </span>
      </dd>
      {item.resolution_status === "resolved" ? (
        <>
          <dt>{c.resolvedProduct}</dt>
          <dd>
            {product ? (
              <Link to={productPath(product)}>{c.openProduct}</Link>
            ) : (
              <span className="d-muted">{c.productHidden}</span>
            )}
          </dd>
        </>
      ) : null}
    </>
  );
}

function Facts({
  c,
  item,
  storeName,
}: Readonly<{ c: UnmatchedCopy; item: ReviewQueueItem; storeName: (id: string) => string }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <dl className="d-kv">
      <dt>{c.status}</dt>
      <dd>{label(t, resolutionStatusKey(item.resolution_status), item.resolution_status)}</dd>
      <dt>{c.type}</dt>
      <dd>{label(t, identifierTypeKey(item.identifier_type), item.identifier_type)}</dd>
      <dt>{c.store}</dt>
      <dd>
        <bdi>{storeName(item.store_id)}</bdi>
      </dd>
      <dt>{c.sourceSystem}</dt>
      <dd>
        <SourceValue c={c} value={item.source_system} />
      </dd>
      <dt>{c.encounteredAt}</dt>
      <dd>
        <span className="d-num">{dateTimeLabel(item.encountered_at, locale)}</span>
      </dd>
      <ResolvedFacts c={c} item={item} />
    </dl>
  );
}

type Dialog = "none" | "link" | "dismiss";
type Notice = { render: UnmatchedNoticeRender; extra?: string };

function useActions(p: Readonly<InspectorProps>) {
  const dismiss = useUnknownItemDismiss(p.tenantId);
  const { reopen } = p;
  const [dialog, setDialog] = useState<Dialog>("none");
  const [notice, setNotice] = useState<Notice | null>(null);

  const runDismiss = (item: ReviewQueueItem) => {
    setNotice(null);
    dismiss.mutate(item.id, {
      onSuccess: (res) => {
        setDialog("none");
        if (res.ok) {
          p.onDone(p.c.dismissed);
        } else {
          setNotice({ render: res.render });
        }
      },
    });
  };
  const runReopen = (item: ReviewQueueItem) => {
    setNotice(null);
    reopen.mutate(item.id, {
      onSuccess: (res) => {
        if (res.ok) {
          p.onDone(p.c.reopened);
          p.onFollow(res.value.id);
          return;
        }
        const tenantWide =
          res.render.kind === "banner" && res.render.messageKey === REOPEN_FORBIDDEN;
        setNotice({
          render: res.render,
          extra: tenantWide && p.storeInScope ? p.c.reopenAllStores : undefined,
        });
      },
    });
  };
  return { dialog, setDialog, notice, setNotice, dismiss, reopen, runDismiss, runReopen };
}

function Actions({
  c,
  item,
  createHref,
  actions,
}: Readonly<{
  c: UnmatchedCopy;
  item: ReviewQueueItem;
  createHref: string | null;
  actions: ReturnType<typeof useActions>;
}>) {
  const waiting = useRateLimit().active;
  if (item.resolution_status === "dismissed") {
    return (
      <div className="d-insp__f">
        <button
          type="button"
          className="d-btn d-btn--primary"
          onClick={() => actions.runReopen(item)}
          disabled={waiting || actions.reopen.isPending}
          aria-busy={actions.reopen.isPending || undefined}
        >
          {c.reopen}
        </button>
        <p className="d-muted d-prod-note">{c.reopenHint}</p>
      </div>
    );
  }
  if (item.resolution_status !== "pending") return null;
  return (
    <div className="d-insp__f">
      <button
        type="button"
        className="d-btn d-btn--primary"
        onClick={() => actions.setDialog("link")}
        disabled={waiting}
      >
        {c.link}
      </button>
      <button
        type="button"
        className="d-btn"
        onClick={() => actions.setDialog("dismiss")}
        disabled={waiting}
      >
        {c.dismiss}
      </button>
      {createHref ? (
        <Link className="d-btn d-btn--text" to={createHref} title={c.createHint}>
          {c.create}
        </Link>
      ) : null}
    </div>
  );
}

type Read = ReturnType<typeof useUnknownItemInspect>;

function Body({
  p,
  read,
  actions,
}: Readonly<{ p: Readonly<InspectorProps>; read: Read; actions: ReturnType<typeof useActions> }>) {
  if (p.itemId === null) {
    return (
      <div className="d-insp__b">
        <UnmatchedNotice render={NOT_AVAILABLE} />
      </div>
    );
  }
  if (read.isLoading || !read.result) {
    return (
      <div className="d-insp__b">
        <span className="d-sr">{p.c.itemLoading}</span>
        <Skeleton style={{ height: 160 }} />
      </div>
    );
  }
  if (read.result.kind === "error") {
    return (
      <div className="d-insp__b">
        <UnmatchedNotice render={read.result.render} />
      </div>
    );
  }
  const item = read.result.item;
  return (
    <>
      <div className="d-insp__b">
        <Facts c={p.c} item={item} storeName={p.storeName} />
        {actions.notice ? (
          <UnmatchedNotice render={actions.notice.render} extra={actions.notice.extra} />
        ) : null}
      </div>
      <Actions c={p.c} item={item} createHref={p.createHref} actions={actions} />
    </>
  );
}

function useFocusReturn(ref: React.RefObject<HTMLElement | null>, id: string): void {
  // Declared first so its cleanup (the list stops being inert) runs before the focus return below.
  useSheetContainment(ref, SHEET_QUERY);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return () => {
      const rows = document.querySelectorAll<HTMLElement>("a[data-unm-row]");
      for (const a of rows) if (a.dataset.unmRow === id) a.focus({ preventScroll: true });
    };
  }, [ref, id]);
}

export function UnmatchedInspector(p: Readonly<InspectorProps>): React.JSX.Element {
  const ref = useRef<HTMLElement>(null);
  const actions = useActions(p);
  const read = useUnknownItemInspect(p.itemId ?? undefined);
  const item = read.result?.kind === "item" ? read.result.item : null;
  useFocusReturn(ref, p.itemId ?? "");
  return (
    <>
      <div className="d-prod-scrim" data-sheet-keep="">
        <Scrim onClose={p.onClose} />
      </div>
      <aside
        ref={ref}
        className="d-insp d-prod-insp"
        aria-labelledby="d-unm-insp-h"
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Tab" && isSheet(SHEET_QUERY)) trapTab(e.currentTarget, e.nativeEvent);
          if (e.key === "Escape") {
            e.stopPropagation();
            p.onClose();
          }
        }}
      >
        <div className="d-insp__h">
          <h2 id="d-unm-insp-h">
            <span className="d-sr">{p.c.inspectorTitle}: </span>
            {item ? (
              <bdi dir="ltr" className="d-mono">
                {item.identifier_value}
              </bdi>
            ) : (
              p.c.inspectorTitle
            )}
          </h2>
          <span className="sp" />
          <button
            type="button"
            className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
            aria-label={p.c.close}
            onClick={p.onClose}
          >
            <Ic name="x" size="sm" />
          </button>
        </div>
        <Body p={p} read={read} actions={actions} />
      </aside>
      {/* Siblings of the aside, so their Escape never reaches the aside's handler. */}
      {item && actions.dialog === "dismiss" ? (
        <ConfirmDialog
          title={p.c.dismissTitle}
          body={<p>{p.c.dismissBody}</p>}
          confirmLabel={p.c.dismissConfirm}
          cancelLabel={p.c.cancel}
          destructive
          busy={actions.dismiss.isPending}
          onConfirm={() => actions.runDismiss(item)}
          onCancel={() => actions.setDialog("none")}
        />
      ) : null}
      {item && actions.dialog === "link" ? (
        <UnmatchedLink
          c={p.c}
          item={item}
          tenantId={p.tenantId}
          onClose={() => actions.setDialog("none")}
          onLinked={() => {
            actions.setDialog("none");
            p.onDone(p.c.linked);
          }}
          onResolvedMeanwhile={() => {
            actions.setDialog("none");
            actions.setNotice({ render: { kind: "info", text: p.c.resolvedMeanwhile } });
          }}
        />
      ) : null}
    </>
  );
}
