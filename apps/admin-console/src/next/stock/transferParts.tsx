import { useT } from "@/i18n";
import { doubtReferences } from "@/lib/write-attempts";
import {
  type EarlierRequestProps,
  earlierRequestKey,
  refusalOf,
  unknownResultKey,
} from "@/stock-core/transferWriteLogic";
import type { TransferWrite } from "@/stock-core/useTransferWrites";
import { useState } from "react";
import { Ic } from "../icons";
import type { FieldProps } from "../ui";
import { Mono } from "./countParts";

/** RT-1755/RT-1756 parts shared by the Transfer sheets (create and the lifecycle actions). */

type FieldIds = Parameters<FieldProps["children"]>[0];

/** The decimal quantity box of a Transfer line (create and receive). */
export function QuantityInput({
  ids,
  value,
  disabled,
  onChange,
}: Readonly<{
  ids: FieldIds;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}>) {
  return (
    <span className="d-input">
      <input
        id={ids.id}
        aria-describedby={ids.describedBy}
        aria-invalid={ids.invalid || undefined}
        dir="ltr"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
}

export function ErrorLine({ text }: Readonly<{ text: string | undefined }>) {
  if (!text) return null;
  return (
    <p className="d-count-err" role="alert">
      <Ic name="alert" size="sm" />
      <span>{text}</span>
    </p>
  );
}

/**
 * The answer that was already there when the sheet opened, for {@link TransferOutcome}. None for a
 * restored draft: it is the form that the last answer was about, so it keeps showing it.
 */
export function useOpenedWith<C, R>(
  write: TransferWrite<C, R>,
  restored: boolean,
): TransferWrite<C, R>["outcome"] {
  const [openedWith] = useState(restored ? null : write.outcome);
  return openedWith;
}

/** Besides the last answer: an earlier request of this sheet may have been recorded. */
function EarlierRequest({
  earlier,
  creating,
  reopen,
}: EarlierRequestProps): React.JSX.Element | null {
  const t = useT();
  if (!earlier) return null;
  const references = doubtReferences(earlier);
  return (
    <>
      {" "}
      {t(earlierRequestKey(creating, reopen))}
      {references ? (
        <>
          {" "}
          <Mono value={references} />
        </>
      ) : null}
    </>
  );
}

/** Under a recorded action: another request on this Transfer is still unknown. */
export function StillInDoubt<C, R>({ write }: Readonly<{ write: TransferWrite<C, R> }>) {
  if (write.outcome?.kind !== "recorded" || !write.outcome.earlier) return null;
  return (
    <p className="d-count-err" role="alert" data-testid="transfer-still-in-doubt">
      <Ic name="alert" size="sm" />
      <span>
        <EarlierRequest earlier={write.outcome.earlier} />
      </span>
    </p>
  );
}

/**
 * The last answer of a Transfer write. One given while this sheet is open always shows (a lost
 * answer stays after an edit, as classic), and so does one that a restored draft (after Back) came
 * back to. A fresh sheet shows a refusal left from before only if it describes this input; one that
 * leaves a request in doubt always shows, so a second one is never sent without the warning.
 * A refusal reads by its code from the classic catalog, with the request id, never the server text.
 */
export function TransferOutcome<C, R>({
  write,
  input,
  openedWith,
  creating = false,
  movedOn = false,
}: Readonly<{
  write: TransferWrite<C, R>;
  input: unknown;
  openedWith: TransferWrite<C, R>["outcome"];
  creating?: boolean;
  /** The Transfer left the state this action is for: a resend is no longer offered. */
  movedOn?: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const outcome = write.outcome;
  if (!outcome || outcome.kind === "recorded") return null;
  const settled = outcome.kind === "rejected" && !outcome.earlier;
  if (settled && outcome === openedWith && !write.holds(input)) return null;
  if (outcome.kind === "failed") {
    return (
      <div className="d-count-err" role="alert" data-testid="transfer-write-unknown">
        <Ic name="alert" size="sm" />
        <span>
          {movedOn
            ? t(earlierRequestKey(creating))
            : t(unknownResultKey(write.holds(input), creating))}
          {outcome.requestId ? (
            <>
              {" "}
              <Mono value={outcome.requestId} />
            </>
          ) : null}
          <EarlierRequest earlier={outcome.earlier} creating={creating} />
        </span>
      </div>
    );
  }
  const refusal = refusalOf(outcome);
  const message = refusal.wait
    ? t("transfers.write.error.rateLimitedFor", { count: refusal.wait })
    : t(refusal.key);
  return (
    <div className="d-count-err" role="alert" data-testid="transfer-write-refusal">
      <Ic name="alert" size="sm" />
      <span>
        {message}
        {refusal.unknownCode ? (
          <>
            {" "}
            <Mono value={refusal.unknownCode} />
          </>
        ) : null}
        {outcome.requestId ? (
          <>
            {" "}
            <Mono value={outcome.requestId} />
          </>
        ) : null}
        <EarlierRequest
          earlier={outcome.earlier}
          creating={creating}
          reopen={!movedOn && !write.holds(input)}
        />
      </span>
    </div>
  );
}
