/**
 * RTV-137: the two lines a write form shows when the result is not known: «press the same button
 * again» for the try that is on screen, and «an earlier try may be recorded» once that line alone
 * would not cover it. A refusal and a success are drawn by the form itself.
 */
import { type Unconfirmed, unknownLines } from "@/lib/write-outcome";
import { Banner } from "./Banner";

export function UnknownResult({
  outcome,
  unconfirmed,
  failed,
  earlier,
}: Readonly<{
  outcome: { kind: "recorded" | "failed" | "rejected"; requestId?: string } | null;
  unconfirmed: Unconfirmed | null;
  failed: string;
  /** Says where to check. */
  earlier: string;
}>): React.JSX.Element {
  const lines = unknownLines(outcome?.kind, unconfirmed);
  return (
    <>
      {lines.failed ? (
        <Banner variant="danger" message={failed} requestId={outcome?.requestId} />
      ) : null}
      {lines.earlier && outcome?.kind !== "recorded" ? (
        <Banner variant="warning" message={earlier} requestId={lines.earlier.requestId} />
      ) : null}
    </>
  );
}
