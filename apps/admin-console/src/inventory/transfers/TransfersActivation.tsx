/**
 * RT-1550 follow-up — the tenant's shipment-Transfer switch (RT-1517 contract). Owner and
 * tenant_admin read and change it here instead of calling the API by hand. The state shown
 * is ONLY what the server last said: after any answer the setting is re-read, so the panel
 * never claims "on" while the server says off. While off, every unmet readiness boundary
 * is listed by its code, so the operator sees what to fix before switching on.
 */
import { Banner } from "@/components/Banner";
import { DetailPanel } from "@/components/DetailPanel";
import { GatedButton } from "@/components/GatedButton";
import { ListState } from "@/components/ListState";
import { DateTime, useT } from "@/i18n";
import {
  type ShipmentTransfersSetting,
  getShipmentTransfersSetting,
  setShipmentTransfersSetting,
} from "@/lib/inventory-queries";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { ReadError } from "../parts";
import { type InventoryScope, useInventoryRead } from "../useInventory";
import { type SwitchOutcome, boundaryKey, classifySwitch } from "./transfersActivationLogic";

const settingKey = (tenantId: string | null) => ["transfers", tenantId, "activation"] as const;

function SwitchBody({
  setting,
  tenantId,
  outcome,
  setOutcome,
}: Readonly<{
  setting: ShipmentTransfersSetting;
  tenantId: string | null;
  // Held by the parent: a successful switch changes this body's key, and the
  // confirmation must survive that remount.
  outcome: SwitchOutcome | null;
  setOutcome: (next: SwitchOutcome) => void;
}>) {
  const t = useT();
  const qc = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (enabled: boolean) =>
      classifySwitch(await setShipmentTransfersSetting(enabled)),
  });
  const change = async () => {
    let next: SwitchOutcome;
    try {
      next = await mutation.mutateAsync(!setting.enabled);
    } catch {
      next = { kind: "failed" };
    }
    setOutcome(next);
    // Whatever the answer, the server decides what is shown next.
    void qc.invalidateQueries({ queryKey: settingKey(tenantId) });
    if (next.kind === "ok") {
      void qc.invalidateQueries({ queryKey: ["inventory"] });
      // The Transfers list caches under the "transfers" prefix; refresh it too.
      void qc.invalidateQueries({ queryKey: ["transfers"] });
    }
  };
  const unmet = setting.unmetReadiness ?? [];

  return (
    <div className="surface__form">
      <p className="inventory__note" data-testid="transfers-activation-state">
        {t(setting.enabled ? "transfers.activation.on" : "transfers.activation.off")}
        {setting.changedAt ? (
          <>
            {" "}
            {t.rich("transfers.activation.changed", {
              when: <DateTime value={setting.changedAt} />,
            })}
          </>
        ) : null}
      </p>
      {!setting.enabled && setting.readinessMet === true ? (
        <p className="inventory__note">{t("transfers.activation.ready")}</p>
      ) : null}
      {!setting.enabled && unmet.length > 0 ? (
        <div data-testid="transfers-activation-unmet">
          <p className="inventory__note">{t("transfers.activation.notReady")}</p>
          <ul>
            {unmet.map((u) => (
              <li key={u.code}>
                {t(boundaryKey(u.code))} <bdi dir="ltr">({u.code})</bdi>
                {u.code === "transit_warehouse_unmapped" ? (
                  <>
                    {" "}
                    <Link to="/erp-connection/mappings">
                      {t("transfers.activation.mapTransit")}
                    </Link>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {outcome?.kind === "ok" ? (
        <output className="inventory__note">{t("transfers.activation.saved")}</output>
      ) : null}
      {outcome?.kind === "failed" ? (
        <Banner
          variant="danger"
          title={t("transfers.activation.unconfirmed")}
          message={t("transfers.activation.noAnswer")}
        />
      ) : null}
      {outcome?.kind === "rejected" ? (
        <Banner
          variant="warning"
          title={t("transfers.activation.failed")}
          message={t(outcome.messageKey)}
        />
      ) : null}
      <GatedButton
        type="button"
        className={setting.enabled ? "btn-secondary" : "btn-primary"}
        busy={mutation.isPending}
        onClick={change}
      >
        {t(setting.enabled ? "transfers.activation.turnOff" : "transfers.activation.turnOn")}
      </GatedButton>
    </div>
  );
}

export function TransfersActivation({
  scope,
  index,
}: Readonly<{ scope: InventoryScope; index: number }>): React.JSX.Element {
  const t = useT();
  const [outcome, setOutcome] = useState<SwitchOutcome | null>(null);
  const setting = useInventoryRead({
    queryKey: settingKey(scope.tenantId),
    scope,
    load: getShipmentTransfersSetting,
  });
  let body: React.JSX.Element;
  if (setting.isLoading) {
    body = <ListState state="loading" label={t("transfers.activation.loadingNoun")} />;
  } else if (setting.error || !setting.data) {
    body = (
      <ReadError
        error={setting.error ?? { kind: "generic" }}
        failedKey="transfers.activation.loadFailed"
        notFoundKey="transfers.activation.notAvailable"
        onRetry={setting.retry}
      />
    );
  } else {
    body = (
      <SwitchBody
        key={`${setting.data.enabled}-${setting.data.changedAt ?? "never"}`}
        setting={setting.data}
        tenantId={scope.tenantId}
        outcome={outcome}
        setOutcome={setOutcome}
      />
    );
  }
  return (
    <DetailPanel id="transfers-activation" index={index} title={t("transfers.activation.title")}>
      <div className="inventory__panel-body">
        <p className="inventory__note">{t("transfers.activation.sub")}</p>
        {body}
      </div>
    </DetailPanel>
  );
}
