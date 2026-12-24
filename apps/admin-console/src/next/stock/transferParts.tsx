import { type MessageKey, useT } from "@/i18n";
import { unknownLines } from "@/lib/write-outcome";
import { type WriteOutcome, refusalText } from "@/stock-core/transferWriteLogic";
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
 * The last answer of a Transfer write. One given while this sheet is open always shows. One left
 * from before the sheet opened shows only while it describes this input (a draft restored after
 * Back), so a fresh sheet never shows an old one. A try that may be recorded is different (RTV-137):
 * its warning stays, also on a fresh sheet, until a write is recorded.
 * A refusal reads by its code from the classic catalog, with the request id, never the server text.
 */
export function TransferOutcome<C>({
  write,
  input,
  openedWith,
  earlierKey = "transfers.write.earlier.action",
  stale = false,
}: Readonly<{
  write: TransferWrite<C>;
  input: unknown;
  openedWith: TransferWrite<C>["outcome"];
  earlierKey?: MessageKey;
  /** The Transfer moved on: there is nothing to press again, only to check. */
  stale?: boolean;
}>): React.JSX.Element | null {
  const t = useT();
  const [restored] = useState(() => write.holds(input));
  const last = write.outcome;
  if (last?.kind === "recorded") return null;
  const outcome = last === openedWith && !restored && !write.holds(input) ? null : last;
  const tried = write.unconfirmed(input);
  const unconfirmed = tried && stale ? { ...tried, current: false } : tried;
  const lines = unknownLines(outcome?.kind, unconfirmed);
  return (
    <>
      {outcome?.kind === "rejected" ? <Refused outcome={outcome} /> : null}
      {outcome?.kind === "failed" && lines.failed ? (
        <AlertLine text={t("transfers.write.failed")} requestId={outcome.requestId} />
      ) : null}
      {lines.earlier ? (
        <AlertLine text={t(earlierKey)} requestId={lines.earlier.requestId} />
      ) : null}
    </>
  );
}

function AlertLine({ text, requestId }: Readonly<{ text: string; requestId: string | undefined }>) {
  return (
    <div className="d-count-err" role="alert">
      <Ic name="alert" size="sm" />
      <span>
        <span>{text}</span>
        {requestId ? (
          <>
            {" "}
            <Mono value={requestId} />
          </>
        ) : null}
      </span>
    </div>
  );
}

function Refused({ outcome }: Readonly<{ outcome: Extract<WriteOutcome, { kind: "rejected" }> }>) {
  const t = useT();
  const refusal = refusalText(outcome, t);
  return (
    <div className="d-count-err" role="alert" data-testid="transfer-write-refusal">
      <Ic name="alert" size="sm" />
      <span>
        {refusal.message}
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
      </span>
    </div>
  );
}
