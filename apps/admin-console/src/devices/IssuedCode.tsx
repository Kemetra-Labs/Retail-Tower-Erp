/**
 * RT-372 — The issued pairing code, shown ONCE with its time to live. The code
 * is a secret the server keeps only as a hash: it lives in the component's
 * state while this panel is open, never in the URL, storage, the page title, a
 * log or a query cache, and it is gone when the drawer closes. Nothing on the
 * panel navigates away: leaving would destroy the code before it was typed in. A replace or
 * move also carries the contract's REPLACEMENT_BLOCKED note: that refusal is the
 * POS's, at pairing, when a shift opened on the old device after the issue.
 *
 * RT-1316: the code reads in groups of four (display only), with a Code 128
 * barcode of the code as issued, Copy, Print for installer and the expiry in store
 * time. This is still the one place that reads the code from the issue answer.
 */
import { useT } from "@/i18n";
import type { PairingCodeIssued } from "@/lib/device-queries";
import { groupPairingCode, minutesToLive, validityOf } from "@/lib/pairingLogic";
import { Code128Barcode } from "./Code128Barcode";
import { LtrTime } from "./DeviceParts";
import { IssuedCodeActions } from "./IssuedCodeActions";
import "./devices.css";

export { minutesToLive, validityOf };

export function IssuedCode({
  issued,
  storeName,
  timeZone,
}: Readonly<{
  issued: PairingCodeIssued;
  storeName?: string;
  timeZone?: string;
}>): React.JSX.Element {
  const t = useT();
  const replacing = issued.kind !== "pair";
  const validity = validityOf(minutesToLive(issued));
  return (
    <section className="device-issued" aria-label={t("devices.issue.issued.title")}>
      <h3 className="device-impact__title">{t("devices.issue.issued.title")}</h3>
      <div className="device-issued__code">
        <span className="device-quiet">{t("devices.issue.issued.code")}</span>
        <code dir="ltr" className="device-issued__value">
          {groupPairingCode(issued.code)}
        </code>
        <Code128Barcode value={issued.code} label={t("devices.issue.issued.barcode")} />
      </div>
      <IssuedCodeActions
        details={{
          code: issued.code,
          storeName: storeName ?? issued.storeId,
          terminalLabel: issued.terminalLabel,
          expiresAt: issued.expiresAt,
          timeZone,
        }}
      />
      <p className="device-impact__verdict">{t("devices.issue.issued.once")}</p>
      <p>
        {t.rich(validity.key, {
          count: validity.count,
          time: <LtrTime value={issued.expiresAt} timeZone={timeZone} />,
        })}
      </p>
      {replacing ? (
        <>
          <p>
            {t.rich("devices.issue.issued.replaceHelp", {
              store: <bdi>{storeName ?? issued.storeId}</bdi>,
            })}
          </p>
          <p className="device-quiet">
            {t.rich("devices.issue.issued.blockedHelp", {
              code: (
                <bdi dir="ltr">
                  <code>REPLACEMENT_BLOCKED</code>
                </bdi>
              ),
            })}
          </p>
        </>
      ) : null}
    </section>
  );
}
