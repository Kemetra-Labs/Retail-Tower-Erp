import {
  AVAILABILITY_CHOICES,
  type AvailabilityChoice,
  type OverrideFormValues,
  availabilityChoiceKey,
  buildOverrideBody,
  canOverrideTax,
  canRetireOverride,
  expectedUpdatedAtOf,
  mergeOverrideReload,
  overrideOf,
  overrideTaxError,
  overrideValuesOf,
} from "@/catalog-core/storeOverrideLogic";
import {
  useRetireStoreOverride,
  useUpsertStoreOverride,
} from "@/catalog-core/useStoreOverrideWrites";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogProductDetail, CatalogStoreOverride } from "@/lib/catalog-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { type MutableRefObject, useEffect, useId, useRef, useState } from "react";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { DiscardDialog, useFocusFirstInvalid } from "../panel/formParts";
import { Button, ConfirmDialog, Field, Segmented, TextInput } from "../ui";
import type { ProductsCopy } from "./copy";
import { useReloadWrite } from "./formParts";
import { Price } from "./parts";

const OVERRIDE_KEYS = {
  stale: "catalog.override.error.stale",
  retired: "catalog.override.error.retired",
  empty: "catalog.override.error.empty",
  gone: "catalog.override.error.notFound",
} as const;

/** What the server last said this store's values are: every write is measured against it. */
interface Base {
  override: CatalogStoreOverride | null;
  values: OverrideFormValues;
}

const baseOf = (product: CatalogProductDetail, storeId: string): Base => {
  const override = overrideOf(product.storeOverrides, storeId);
  return { override, values: overrideValuesOf(override) };
};

/** This editor's side of the page's draft. */
interface StoreEditData {
  storeId: string;
  base: Base;
  values: OverrideFormValues;
}

interface Props {
  c: ProductsCopy;
  product: CatalogProductDetail;
  storeId: string;
  storeName: string;
  role: string | null;
  tenantId: string;
  draft: DraftRef;
  panel: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  /** New values may be created here (only for the store in scope). */
  mayCreate: boolean;
  /** Where the drawer asks this form to be left (Esc, the backdrop, Close): see StoreEditing. */
  guard: MutableRefObject<((then: () => void) => void) | null>;
  /** Close the whole drawer: a discard after Back brought the form back ends there. */
  closePanel: () => void;
  /** Leave the editor (saved: the note to show; null: cancelled or discarded). */
  onDone: (note: string | null) => void;
}

/** Retire the store's deviation: one confirm, `expectedUpdatedAt`, nothing retried. */
function useRetire(p: Props, base: Base, setNotice: (n: WriteNotice | undefined) => void) {
  const t = useT();
  const retire = useRetireStoreOverride(p.tenantId, p.product.summary.productId);
  const [confirming, setConfirming] = useState(false);
  async function run(): Promise<boolean> {
    if (!base.override) return false;
    try {
      const res = await retire.mutateAsync({
        storeId: p.storeId,
        expectedUpdatedAt: base.override.updatedAt,
      });
      if (res.ok) return true;
      setNotice({ kind: "render", render: res.render });
    } catch {
      setNotice(SERVER_FAILURE);
    }
    return false;
  }
  return {
    retire,
    confirming,
    setConfirming,
    title: t("catalog.override.retire.prompt", { store: `⁨${p.storeName}⁩` }),
    run,
  };
}

/**
 * Save and remove for this form. New values only for the store in scope: a store whose values went
 * meanwhile cannot get new ones here. A deviation that holds a price cannot be removed here.
 */
function gatesOf(
  base: Base,
  role: string | null,
  mayCreate: boolean,
  locked: boolean,
  held: boolean,
): { canSave: boolean; retirable: boolean } {
  const createBlocked = base.override === null && !mayCreate;
  const hasPrice = base.override?.price != null;
  return {
    canSave: !locked && !held && !createBlocked,
    retirable: canRetireOverride(role, base.override) && !hasPrice && !locked,
  };
}

/** Registers this form with the drawer: how to leave it when the drawer is asked to close. */
function useDrawerGuard(guard: Props["guard"], fn: (then: () => void) => void): void {
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    guard.current = (then) => latest.current(then);
    return () => {
      guard.current = null;
    };
  }, [guard]);
}

/** The form's fields: availability, the tax category (owner and tenant admin), the price as read. */
function StoreFields({
  c,
  product,
  override,
  values,
  taxEditable,
  taxError,
  disabled,
  onChange,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  override: CatalogStoreOverride | null;
  values: OverrideFormValues;
  taxEditable: boolean;
  taxError: MessageKey | undefined;
  disabled: boolean;
  onChange: (update: (v: OverrideFormValues) => OverrideFormValues) => void;
}>): React.JSX.Element {
  const t = useT();
  const orgEnabled = product.summary.status === "active" ? c.enabled : c.off;
  const price = override?.price ?? null;
  return (
    <>
      <div className="d-field">
        <span className="d-prod-legend" aria-hidden="true">
          {t("catalog.override.availability.legend")}
        </span>
        <Segmented<AvailabilityChoice>
          label={t("catalog.override.availability.legend")}
          value={values.availability}
          options={AVAILABILITY_CHOICES.map((choice) => ({
            value: choice,
            label: t(availabilityChoiceKey(choice)),
          }))}
          onChange={(availability) => {
            if (!disabled) onChange((v) => ({ ...v, availability }));
          }}
        />
        <p className="hint d-muted">
          {c.orgValue}: {orgEnabled}. {c.enabledNote}
        </p>
      </div>
      {taxEditable ? (
        <Field
          label={t("catalog.override.taxCategory")}
          optionalLabel={c.optional}
          hint={`${c.orgValue}: ${product.summary.taxCategory}. ${c.taxFollowHint}`}
          error={taxError ? t(taxError) : undefined}
        >
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              invalid={ids.invalid}
              value={values.taxCategory}
              disabled={disabled}
              dir="ltr"
              onChange={(e) => {
                const taxCategory = e.target.value;
                onChange((v) => ({ ...v, taxCategory }));
              }}
            />
          )}
        </Field>
      ) : (
        <p className="d-muted">{t("catalog.override.taxReadOnly")}</p>
      )}
      <dl className="d-kv d-prod-kv">
        <dt>{c.storePrice}</dt>
        <dd>{price ? <Price c={c} money={price} /> : c.followsOrg}</dd>
        <dt>{c.tenantPrice}</dt>
        <dd>
          <Price c={c} money={product.summary.defaultPrice} />
        </dd>
      </dl>
      <p className="d-muted">{price ? t("catalog.override.priceKept") : c.priceNotHere}</p>
    </>
  );
}

/**
 * RT-1741 (S3b) one store's values, edited in the store values drawer on the existing upsert and
 * retire commands. Availability (follow the organization, available, not available) for every role
 * that may set store values; the tax category for owner and tenant admin only; the price is never
 * written (the contract has no price field, O-2) and stays read-only beside the organization price.
 * The organization value sits beside each input and nothing is resolved on the client. Only what
 * changed is sent, with the override's `updatedAt` (or null to create one).
 */
export function StoreEditor(p: Readonly<Props>): React.JSX.Element {
  const { c, product, storeId, role } = p;
  const t = useT();
  const formId = useId();
  const focusInvalid = useFocusFirstInvalid(formId);
  const waiting = useRateLimit().active;
  const upsert = useUpsertStoreOverride(p.tenantId, product.summary.productId);
  const form = useDraftForm<StoreEditData>(p.draft, p.panel);
  const restored = form.restored?.storeId === storeId ? form.restored : undefined;
  const [base, setBase] = useState<Base>(() => restored?.base ?? baseOf(product, storeId));
  const [values, setValues] = useState<OverrideFormValues>(() => restored?.values ?? base.values);
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  const [submitted, setSubmitted] = useState(false);
  // A form brought back by Back over a product found retired stays locked.
  const [locked, setLocked] = useState(() => product.summary.status === "retired");
  // The editor takes focus when it opens in place of the Change button that opened it.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  const removal = useRetire(p, base, setNotice);
  const taxEditable = canOverrideTax(role);
  const body = buildOverrideBody(
    base.values,
    values,
    expectedUpdatedAtOf(base.override),
    taxEditable,
  );
  form.sync({ storeId, base, values }, body !== null);
  const busy = upsert.isPending || removal.retire.isPending;
  const { canSave, retirable } = gatesOf(base, role, p.mayCreate, locked, busy || waiting);
  const taxError = submitted ? overrideTaxError(values) : undefined;

  // What a discard leads to: closing the drawer when the drawer (or Back) asked, else the form only.
  const after = useRef<(() => void) | null>(form.restored && restored ? p.closePanel : null);
  function leave(note: string | null): void {
    form.settle();
    const then = after.current;
    after.current = null;
    if (then && note === null) then();
    else p.onDone(note);
  }
  useDrawerGuard(p.guard, (then) => {
    if (busy) return;
    if (body === null) {
      form.settle();
      then();
      return;
    }
    after.current = then;
    form.setAsk(true);
  });
  function requestLeave(): void {
    if (busy) return;
    if (body !== null) form.setAsk(true);
    else leave(null);
  }

  const reloader = useReloadWrite(p.reload, "catalog.override.reloaded", setNotice, setLocked);
  function onReload(): Promise<void> {
    return reloader.run((fresh) => {
      const next = baseOf(fresh, storeId);
      setValues((v) => mergeOverrideReload(base.values, v, next.values));
      setBase(next);
    });
  }

  async function save(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!canSave) return;
    setSubmitted(true);
    if (overrideTaxError(values)) {
      focusInvalid();
      return;
    }
    if (body === null) {
      setNotice({ kind: "info", messageKey: "catalog.edit.noChanges" });
      return;
    }
    setNotice(undefined);
    await form.track(
      async () => {
        const res = await upsert.mutateAsync({ storeId, body });
        if (res.ok) {
          leave(t("catalog.override.saved", { store: p.storeName }));
          return true;
        }
        if (res.render.kind === "retired") setLocked(true);
        setNotice({ kind: "render", render: res.render });
        return false;
      },
      () => setNotice(SERVER_FAILURE),
    );
  }

  const emptyAction =
    notice?.kind === "render" && notice.render.kind === "empty" && retirable ? (
      <Button size="sm" onClick={() => removal.setConfirming(true)}>
        {t("catalog.override.error.emptyAction")}
      </Button>
    ) : null;

  return (
    <section className="d-prod-store d-prod-storeedit" aria-label={p.storeName}>
      <h3 ref={heading} tabIndex={-1}>
        {t("catalog.override.drawer.title", { store: p.storeName })}
      </h3>
      {notice ? (
        <WriteNoticeLine
          notice={notice}
          keys={OVERRIDE_KEYS}
          onReload={() => void onReload()}
          reloading={reloader.reloading}
          action={emptyAction}
        />
      ) : null}
      <form id={formId} onSubmit={(e) => void save(e)} noValidate className="d-prod-editfields">
        <StoreFields
          c={c}
          product={product}
          override={base.override}
          values={values}
          taxEditable={taxEditable}
          taxError={taxError}
          disabled={locked || busy}
          onChange={setValues}
        />
      </form>
      {retirable ? (
        <div>
          <Button variant="quiet" onClick={() => removal.setConfirming(true)} disabled={busy}>
            {t("catalog.override.retire.start")}
          </Button>
        </div>
      ) : null}
      <div className="d-prod-storeedit__f">
        <Button onClick={requestLeave} disabled={busy}>
          {c.cancel}
        </Button>
        <Button
          type="submit"
          form={formId}
          variant="primary"
          disabled={!canSave}
          aria-busy={upsert.isPending || undefined}
        >
          {t("catalog.override.save")}
        </Button>
      </div>
      {removal.confirming ? (
        <ConfirmDialog
          title={removal.title}
          body={<p>{t("catalog.override.retire.sub")}</p>}
          confirmLabel={t("catalog.override.retire.confirm")}
          cancelLabel={c.cancel}
          destructive
          busy={removal.retire.isPending}
          confirmDisabled={waiting}
          onConfirm={() =>
            void form.track(
              () =>
                removal.run().then((ok) => {
                  removal.setConfirming(false);
                  if (ok) leave(t("catalog.override.removed", { store: p.storeName }));
                  return ok;
                }),
              () => setNotice(SERVER_FAILURE),
            )
          }
          onCancel={() => removal.setConfirming(false)}
        />
      ) : null}
      {form.ask ? (
        <DiscardDialog
          c={c}
          onDiscard={() => leave(null)}
          onKeep={() => {
            after.current = null;
            form.setAsk(false);
          }}
        />
      ) : null}
    </section>
  );
}

/** For the drawer: whether the form of the store being edited holds changes (Esc and close ask). */
export const editingStoreOf = (draft: DraftRef, panel: string): string | null => {
  const d = draft.current;
  return d?.panel === panel ? ((d.data as StoreEditData | undefined)?.storeId ?? null) : null;
};
