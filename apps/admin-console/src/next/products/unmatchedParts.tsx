import { BULK_DISMISS_MAX, type UnknownItemErrorRender } from "@/lib/unknown-items-queries";
import { Ic } from "../icons";
import { WriteNoticeLine } from "./WriteNotice";
import type { UnmatchedCopy } from "./unmatchedCopy";

/**
 * RT-1742 (S4) small parts of the Unmatched view. A refusal uses the shared write line with the
 * shared unknown-items words (the classic and VNext screens say the same thing), and the request id
 * when the server sent one. An info line is the view's own words.
 */
export type UnmatchedNoticeRender = UnknownItemErrorRender | { kind: "info"; text: string };

export function UnmatchedNotice({
  render,
  extra,
}: Readonly<{ render: UnmatchedNoticeRender; extra?: string }>): React.JSX.Element {
  if (render.kind === "info") {
    return (
      <output className="d-linebanner">
        <Ic name="info" size="sm" />
        <span className="sp">{render.text}</span>
      </output>
    );
  }
  const requestId = "requestId" in render ? render.requestId : undefined;
  return (
    <WriteNoticeLine
      notice={{
        kind: "render",
        render: { kind: "banner", messageKey: render.messageKey, requestId },
      }}
      params={{ max: BULK_DISMISS_MAX }}
      action={extra ? <span>{extra}</span> : undefined}
    />
  );
}

/** A source system as the server sent it (a machine value, kept left to right), or "not given". */
export function SourceValue({
  c,
  value,
}: Readonly<{ c: UnmatchedCopy; value: string | null }>): React.JSX.Element {
  if (!value) return <span className="d-muted">{c.noSource}</span>;
  return (
    <bdi dir="ltr" className="d-mono">
      {value}
    </bdi>
  );
}
