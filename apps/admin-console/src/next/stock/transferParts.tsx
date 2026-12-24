import { useT } from "@/i18n";
import { refusalOf } from "@/stock-core/transferWriteLogic";
import type { TransferWrite } from "@/stock-core/useTransferWrites";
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
 * The last answer of a Transfer write. One given while this sheet is open always shows (a lost
 * answer stays after an edit, as classic). One left from before the sheet opened shows only while
 * it describes this input (a draft restored after Back), so a fresh sheet never shows an old one.
 * A refusal reads by its code from the classic catalog, with the request id, never the server text.
 */
export function TransferOutcome<C, R>({
  write,
  input,
  openedWith,
}: Readonly<{
  write: TransferWrite<C, R>;
  input: unknown;
  openedWith: TransferWrite<C, R>["outcome"];
}>): React.JSX.Element | null {
  const t = useT();
  const outcome = write.outcome;
  if (!outcome || outcome.kind === "recorded") return null;
  if (outcome === openedWith && !write.holds(input)) return null;
  if (outcome.kind === "failed") return <ErrorLine text={t("transfers.write.failed")} />;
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
      </span>
    </div>
  );
}
