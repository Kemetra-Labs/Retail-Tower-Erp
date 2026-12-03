/**
 * RT-1648 — the tenant's ERPNext transit ("goods in transit") warehouse
 * (`catalog/erpnext-warehouse-map.yaml`, RT-1574). A tenant has at most one
 * active transit mapping and it belongs to no store. Shipment transfers cannot
 * be switched on until it is set (`transit_warehouse_unmapped`).
 *
 * Same rules as the store warehouse panel: every change passes an inline
 * confirm, is sent once, and Retire carries the version on screen. A re-point
 * is a retire, then a fresh set. Backend-Core does not check the Warehouse's
 * type; the Connector meets it when it posts (RT-1514).
 */
import { FormField } from "@/components/FormField";
import { FormPanel, FormSection } from "@/components/FormPage";
import { AsOf, Panel } from "@/erp-status/parts";
import { DateTime, useT } from "@/i18n";
import type { ErpnextTransitWarehouseMapping } from "@/lib/erp-mapping-queries";
import { useId, useState } from "react";
import { FailureBanner, InlineConfirm, Ref, RetryButton } from "./MappingParts";
import { cleanRef } from "./mappingLogic";
import {
  useRetireTransitWarehouseMapping,
  useSetTransitWarehouseMapping,
  useTransitWarehouseMapping,
} from "./useErpMappings";

/** The reference field, checked before the confirm: an empty value is never sent. */
function TransitFields({
  initial,
  onReview,
}: Readonly<{ initial: string; onReview: (ref: string) => void }>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const [draft, setDraft] = useState(initial);
  const [missing, setMissing] = useState(false);
  const refInput = `${formId}-ref`;
  return (
    <FormPanel
      variant="plain"
      className="map-form"
      aria-label={t("erp.map.transit.set.label")}
      onSubmit={(e) => {
        e.preventDefault();
        const ref = cleanRef(draft);
        setMissing(ref === "");
        if (ref !== "") onReview(ref);
      }}
      actions={
        <button type="submit" className="btn-primary">
          {t("erp.map.review")}
        </button>
      }
    >
      <FormSection columns={2}>
        <FormField
          id={refInput}
          label={t("erp.map.transit.set.ref")}
          hint={t("erp.map.transit.set.hint")}
          required
          error={missing ? t("erp.map.form.required") : undefined}
          announceError
        >
          {(aria) => (
            <input
              id={refInput}
              className="input input--mono"
              dir="ltr"
              autoComplete="off"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              {...aria}
            />
          )}
        </FormField>
      </FormSection>
    </FormPanel>
  );
}

function SetTransit({
  tenantId,
  onSet,
}: Readonly<{ tenantId: string; onSet: () => void }>): React.JSX.Element {
  const t = useT();
  const set = useSetTransitWarehouseMapping(tenantId);
  const [ref, setRef] = useState("");
  const [review, setReview] = useState(false);
  if (!review) {
    return (
      <TransitFields
        initial={ref}
        onReview={(next) => {
          setRef(next);
          set.reset();
          setReview(true);
        }}
      />
    );
  }
  return (
    <InlineConfirm
      label={t("erp.map.transit.set.label")}
      prompt={t.rich("erp.map.transit.set.prompt", { warehouse: <Ref value={ref} /> })}
      confirmLabel={t("erp.map.transit.set.action")}
      op="setTransit"
      pending={set.pending}
      failure={set.failure}
      onConfirm={() =>
        set.run(ref, (outcome) => {
          if (outcome.ok) {
            setReview(false);
            setRef("");
            onSet();
          }
        })
      }
      onCancel={() => setReview(false)}
    />
  );
}

function ActiveTransit({
  tenantId,
  mapping,
  onRetired,
}: Readonly<{
  tenantId: string;
  mapping: ErpnextTransitWarehouseMapping;
  onRetired: () => void;
}>): React.JSX.Element {
  const t = useT();
  const retire = useRetireTransitWarehouseMapping(tenantId);
  const [open, setOpen] = useState(false);
  return (
    <div data-testid="transit-mapping-active">
      <dl className="surface__detail">
        <dt>{t("erp.map.wh.col.warehouse")}</dt>
        <dd>
          <Ref value={mapping.erpnext_warehouse_ref} />
        </dd>
        <dt>{t("erp.map.wh.col.setAt")}</dt>
        <dd>
          <DateTime value={mapping.set_at} />
        </dd>
      </dl>
      {open ? (
        <InlineConfirm
          label={t("erp.map.transit.retire.label")}
          prompt={t.rich("erp.map.transit.retire.prompt", {
            warehouse: <Ref value={mapping.erpnext_warehouse_ref} />,
          })}
          confirmLabel={t("erp.map.wh.retire.action")}
          destructive
          op="retireTransit"
          pending={retire.pending}
          failure={retire.failure}
          onConfirm={() =>
            retire.run({ id: mapping.id, version: mapping.version }, (outcome) => {
              if (outcome.ok) {
                setOpen(false);
                onRetired();
              }
            })
          }
          onCancel={() => setOpen(false)}
        />
      ) : (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            retire.reset();
            setOpen(true);
          }}
        >
          {t("erp.map.wh.retire.action")}
        </button>
      )}
    </div>
  );
}

type Notice = "set" | "retired";

const NOTICE_KEYS = {
  set: "erp.map.transit.notice.set",
  retired: "erp.map.transit.notice.retired",
} as const;

export function TransitWarehouseMapping({
  tenantId,
}: Readonly<{ tenantId: string }>): React.JSX.Element {
  const t = useT();
  const view = useTransitWarehouseMapping(tenantId);
  const [notice, setNotice] = useState<Notice | null>(null);
  let body: React.ReactNode = null;
  if (view.isLoading) {
    body = <p className="erp-note">{t("erp.map.transit.loading")}</p>;
  } else if (view.failure) {
    const retry =
      view.failure.kind === "unavailable" ? undefined : <RetryButton onRetry={view.retry} />;
    body = <FailureBanner op="readTransit" failure={view.failure} action={retry} />;
  } else if (view.mapping) {
    body = (
      <ActiveTransit
        tenantId={tenantId}
        mapping={view.mapping}
        onRetired={() => setNotice("retired")}
      />
    );
  } else if (view.mapping === null) {
    body = (
      <>
        <p className="erp-note" data-testid="transit-mapping-none">
          {t("erp.map.transit.none")}
        </p>
        <SetTransit tenantId={tenantId} onSet={() => setNotice("set")} />
      </>
    );
  }
  return (
    <Panel id="map-transit-title" title={t("erp.map.transit.title")}>
      <p className="erp-note">{t("erp.map.transit.note")}</p>
      <output className="map-notice">{notice ? t(NOTICE_KEYS[notice]) : null}</output>
      {view.staleFailure ? (
        <FailureBanner
          op="readTransit"
          failure={view.staleFailure}
          action={<RetryButton onRetry={view.retry} />}
        />
      ) : null}
      {body}
      <AsOf at={view.asOf} />
    </Panel>
  );
}
