import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type MessageKey, useT } from "@/i18n";
import type { PairingCodeSummary } from "@/lib/device-queries";
import { useDeviceScope } from "@/lib/useDevices";
import { usePairingCodes } from "@/lib/usePairingCodes";
import { Link } from "react-router";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import type { NetworkCopy } from "./copy";
import { DeviceReadFailure, PagedFoot, When } from "./deviceParts";
import { useDirectory } from "./directory";
import { devicePath } from "./logic";
import { Loading } from "./parts";
import "../products/products.css";
import "./network.css";

/**
 * RT-1794 (N2) the Pairing codes view (RT-1747 section 3.1): the classic list of live pending codes
 * (`GET /devices/pairing-codes`, newest first, keyset; the answer never carries a code or its hash).
 * Read only: issue and cancel come with N5a and stay in the current console until then.
 */

const KIND_KEYS: Record<string, MessageKey> = {
  pair: "devices.codes.kind.pair",
  replace: "devices.codes.kind.replace",
  move: "devices.codes.kind.move",
};

/** The classic columns without its action column: issue and cancel come with N5a. */
const COLUMNS: ReadonlyArray<readonly [MessageKey, string | undefined]> = [
  ["devices.codes.col.terminal", undefined],
  ["devices.codes.col.kind", undefined],
  ["devices.codes.col.store", undefined],
  ["devices.codes.col.replaces", "d-hide-sm"],
  ["devices.codes.col.expires", undefined],
];

function Replaces({ code, system }: Readonly<{ code: PairingCodeSummary; system: boolean }>) {
  const t = useT();
  if (code.replacesDeviceId) {
    return (
      <Link to={devicePath(code.replacesDeviceId)}>
        {system ? <bdi dir="ltr">{code.replacesDeviceId}</bdi> : t("devices.history.openLinked")}
      </Link>
    );
  }
  // A replace or move whose device the caller can't see is not "none".
  return (
    <span className="d-muted">
      {t(code.kind === "pair" ? "devices.codes.replaces.none" : "devices.codes.replaces.outside")}
    </span>
  );
}

export function PairingCodes({ c, manage }: Readonly<{ c: NetworkCopy; manage: string | null }>) {
  const t = useT();
  const scope = useDeviceScope();
  const list = usePairingCodes(scope);
  const dir = useDirectory(scope.tenantId);
  const system = canSeeSystemDetail(scope.role);
  const actions = manage ? (
    <p className="d-net-act">
      <Link to={manage}>{c.codesInClassic}</Link>
    </p>
  ) : null;
  if (list.isLoading || (list.rows.length > 0 && !dir.ready)) {
    return <Loading label={t("devices.codes.loadingNoun")} height={240} />;
  }
  if (list.error) {
    return (
      <DeviceReadFailure
        error={list.error}
        notAvailable="devices.codes.unavailable"
        retry={list.retry}
      />
    );
  }
  if (list.rows.length === 0) {
    return (
      <section className="d-panel d-empty">
        <h2>{t("devices.codes.empty")}</h2>
        <p>{t("devices.codes.emptyHint")}</p>
        {actions}
      </section>
    );
  }
  return (
    <Panel id="d-net-codes-h" title={t("devices.codes.title")}>
      <ScrollRegion caption={t("devices.codes.caption")}>
        <table className="d-table d-net-table">
          <caption className="d-sr">{t("devices.codes.caption")}</caption>
          <thead>
            <tr>
              {COLUMNS.map(([key, className]) => (
                <th key={key} scope="col" className={className}>
                  {t(key)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.rows.map((code) => (
              <tr key={code.pairingCodeId}>
                <td className="em d-net-name">
                  <bdi dir="auto">{code.terminalLabel}</bdi>
                </td>
                <td>{t(KIND_KEYS[code.kind] ?? "devices.codes.kind.unknown")}</td>
                <td>
                  {dir.nameOf(code.storeId) ? (
                    <bdi dir="auto">{dir.nameOf(code.storeId)}</bdi>
                  ) : (
                    <span className="d-muted">{t("devices.list.unknownStore")}</span>
                  )}
                </td>
                <td className="d-hide-sm">
                  <Replaces code={code} system={system} />
                </td>
                <td>
                  <When value={code.expiresAt} zone={dir.zoneOf(code.storeId)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollRegion>
      <PagedFoot list={list} loadedKey="devices.codes.loaded" />
      {actions}
    </Panel>
  );
}
