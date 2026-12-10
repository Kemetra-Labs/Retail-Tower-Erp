import { type T, useT } from "@/i18n";
import {
  type ReviewQueueItem,
  type UnknownItemErrorRender,
  identifierTypeKey,
  resolutionStatusKey,
} from "@/lib/unknown-items-queries";
import { useShell } from "../frame/context";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { Pill, type PillKind } from "../ui";
import type { ProductsCopy } from "./copy";

/** RT-1742 small shared parts of the Unmatched barcodes view. Presentational only. */

/** An identifier type's label; a value outside the contract shows verbatim, never a guess. */
export function typeLabel(t: T, type: ReviewQueueItem["identifier_type"]): string {
  const key = identifierTypeKey(type);
  return key ? t(key) : type;
}

const STATUS_KIND: Record<string, PillKind> = {
  pending: "warn",
  resolved: "ok",
  dismissed: "info",
};

export function EntryStatus({
  status,
}: Readonly<{ status: ReviewQueueItem["resolution_status"] }>): React.JSX.Element {
  const t = useT();
  const key = resolutionStatusKey(status);
  return <Pill kind={STATUS_KIND[status] ?? "unknown"}>{key ? t(key) : status}</Pill>;
}

/** The identifier, a machine value: isolated left to right inside Arabic text. */
export function Identifier({ value }: Readonly<{ value: string }>): React.JSX.Element {
  return (
    <bdi dir="ltr" className="d-mono">
      {value}
    </bdi>
  );
}

/** A mapped unknown-items failure as the workspace's persistent line (never a toast). */
function noticeOf(render: UnknownItemErrorRender): WriteNotice {
  const requestId = "requestId" in render ? render.requestId : undefined;
  return { kind: "render", render: { kind: "banner", messageKey: render.messageKey, requestId } };
}

export function FailureLine({
  render,
  children,
}: Readonly<{ render: UnknownItemErrorRender; children?: React.ReactNode }>) {
  return <WriteNoticeLine notice={noticeOf(render)} action={children} />;
}

/** A store's name from the shell's list; one not in it by the workspace's fallback label. */
export function useStoreName(c: ProductsCopy): (id: string) => string {
  const rows = useShell().adapter.useStores().rows;
  return (id) => {
    const row = rows.find((r) => r.id.toLowerCase() === id.toLowerCase() && r.name);
    return c.storeLabel(row?.name ?? null, id);
  };
}

/** A write's failure: its mapped refusal, or no answer at all (offline, aborted). */
export type Failure = { kind: "render"; render: UnknownItemErrorRender } | { kind: "server" };

export function FailureOf({ failure }: Readonly<{ failure: Failure | null }>) {
  if (!failure) return null;
  if (failure.kind === "server") return <WriteNoticeLine notice={SERVER_FAILURE} />;
  return <FailureLine render={failure.render} />;
}
