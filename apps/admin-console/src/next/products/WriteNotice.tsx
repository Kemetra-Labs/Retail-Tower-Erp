import { type MessageKey, type Params, useT } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import { Ic } from "../icons";
import { useTodayCopy } from "../today/copy";

/** A mapped write failure that is not a field error (product, identifier or store values). */
type NoticeRender =
  | { kind: "stale" | "retired" | "gone" | "empty"; requestId?: string }
  | { kind: "banner"; messageKey: MessageKey; requestId?: string; variant?: string };

/** A failure that never reached the server (offline, aborted): still visible, never silent. */
export const SERVER_FAILURE: WriteNotice = {
  kind: "render",
  render: { kind: "banner", messageKey: "catalog.write.error.server" },
};

/** What a write puts above its form or in its dialog: a failure, or a page state. */
export type WriteNotice =
  | { kind: "render"; render: NoticeRender }
  | { kind: "info"; messageKey: MessageKey };

type StateKind = Exclude<NoticeRender["kind"], "banner">;

/** The product writes' words; identifier and store-value writes pass their own. */
const PRODUCT_KEYS: Record<StateKind, MessageKey> = {
  stale: "catalog.write.error.stale",
  retired: "catalog.write.error.retired",
  gone: "catalog.write.error.notFound",
  empty: "catalog.write.error.conflict",
};

function messageOf(notice: WriteNotice, keys: Record<StateKind, MessageKey>): MessageKey {
  if (notice.kind === "info") return notice.messageKey;
  const { render } = notice;
  return render.kind === "banner" ? render.messageKey : keys[render.kind];
}

/**
 * RT-1741 a persistent line above a product write (DESIGN.md: operational failures are banners, not
 * toasts). The words come from the shared catalog write mapping (`mapProductWriteError`), so the
 * classic and VNext pages say the same thing. A stale write offers Reload, which keeps what was
 * typed; nothing is read or retried on its own.
 */
export function WriteNoticeLine({
  notice,
  keys,
  onReload,
  reloading,
  reloadLabel,
  action,
  params,
}: Readonly<{
  notice: WriteNotice;
  /** Values for the message's placeholders (RT-1742: the bulk ceiling). */
  params?: Params;
  keys?: Partial<Record<StateKind, MessageKey>>;
  /** A further control on the line (store values: remove the deviation instead). */
  action?: React.ReactNode;
  onReload?: () => void;
  reloading?: boolean;
  reloadLabel?: string;
}>): React.JSX.Element {
  const t = useT();
  const today = useTodayCopy();
  const waiting = useRateLimit().active;
  const info = notice.kind === "info";
  const requestId = info ? undefined : notice.render.requestId;
  const stale = !info && notice.render.kind === "stale";
  return (
    <div
      className={info ? "d-linebanner" : "d-linebanner d-linebanner--warn"}
      role={info ? "status" : "alert"}
    >
      <Ic name={info ? "info" : "alert"} size="sm" />
      <span className="sp">
        {t(messageOf(notice, { ...PRODUCT_KEYS, ...keys }), params)}
        {requestId ? (
          <>
            {" "}
            {today.requestId}: <bdi className="d-mono">{requestId}</bdi>
          </>
        ) : null}
      </span>
      {stale && onReload ? (
        <button
          type="button"
          className="d-btn d-btn--sm"
          onClick={onReload}
          disabled={reloading || waiting}
          aria-busy={reloading || undefined}
        >
          {reloadLabel ?? t("catalog.edit.reload")}
        </button>
      ) : null}
      {action}
    </div>
  );
}
