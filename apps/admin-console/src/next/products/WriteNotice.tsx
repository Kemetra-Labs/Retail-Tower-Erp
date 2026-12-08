import type { ProductWriteRender } from "@/catalog-core/productFormLogic";
import { type MessageKey, useT } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import { Ic } from "../icons";
import { useTodayCopy } from "../today/copy";

/** What a product write puts above its form or in its dialog: a failure, or a page state. */
export type WriteNotice =
  | { kind: "render"; render: Exclude<ProductWriteRender, { kind: "field" }> }
  | { kind: "info"; messageKey: MessageKey };

const RENDER_KEY: Record<"stale" | "retired", MessageKey> = {
  stale: "catalog.write.error.stale",
  retired: "catalog.write.error.retired",
};

function messageOf(notice: WriteNotice, staleKey: MessageKey): MessageKey {
  if (notice.kind === "info") return notice.messageKey;
  const { render } = notice;
  if (render.kind === "banner") return render.messageKey;
  return render.kind === "stale" ? staleKey : RENDER_KEY[render.kind];
}

/**
 * RT-1741 a persistent line above a product write (DESIGN.md: operational failures are banners, not
 * toasts). The words come from the shared catalog write mapping (`mapProductWriteError`), so the
 * classic and VNext pages say the same thing. A stale write offers Reload, which keeps what was
 * typed; nothing is read or retried on its own.
 */
export function WriteNoticeLine({
  notice,
  staleKey = "catalog.write.error.stale",
  onReload,
  reloading,
  reloadLabel,
}: Readonly<{
  notice: WriteNotice;
  staleKey?: MessageKey;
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
        {t(messageOf(notice, staleKey))}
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
    </div>
  );
}
