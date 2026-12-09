import {
  EMPTY_IDENTIFIER_FORM,
  IDENTIFIER_TYPES,
  type IdentifierFormValues,
  TENANT_WIDE,
  digitWarning,
  hasScope,
  identifierKeyOf,
  needsSourceSystem,
  retireKeyOf,
  sameKey,
  validateIdentifierForm,
} from "@/catalog-core/identifierFormLogic";
import { useAddIdentifier, useRetireIdentifier } from "@/catalog-core/useIdentifierWrites";
import { type MessageKey, useT } from "@/i18n";
import type {
  CatalogIdentifier,
  CatalogIdentifierKey,
  CatalogIdentifierType,
} from "@/lib/catalog-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useId, useState } from "react";
import { useShell } from "../frame/context";
import { Button, ConfirmDialog, Field, TextInput } from "../ui";
import { RefSelect } from "./EditFields";
import { Sheet } from "./Sheet";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "./WriteNotice";
import type { ProductsCopy } from "./copy";
import { type DraftRef, useDraftForm } from "./draft";
import { DiscardDialog, useFocusFirstInvalid } from "./formParts";

const IDENTIFIER_KEYS = {
  retired: "catalog.identifier.error.retired",
  gone: "catalog.identifier.error.gone",
} as const;

/** A key the server refused as taken (409 `alias_conflict`): the error stays while it is unchanged. */
interface Refused {
  key: CatalogIdentifierKey;
  messageKey: MessageKey;
}

interface AddProps {
  c: ProductsCopy;
  productId: string;
  productName: string;
  tenantId: string;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  /** Added: the cache already holds the server's answer. */
  onAdded: () => void;
}

const sameForm = (a: IdentifierFormValues, b: IdentifierFormValues): boolean =>
  a.identifierType === b.identifierType &&
  a.value === b.value &&
  a.storeId === b.storeId &&
  a.sourceSystem === b.sourceSystem;

/** The store choice: every store, or one store; only for a type that has a scope. */
function ScopeSelect({
  value,
  disabled,
  onChange,
}: Readonly<{ value: string; disabled: boolean; onChange: (id: string) => void }>) {
  const t = useT();
  const { adapter } = useShell();
  const rows = adapter.useStores().rows;
  const options: Array<readonly [string, string]> = [
    [TENANT_WIDE, t("catalog.detail.identifiers.scopeAll")],
    ...rows.map((r) => [r.id, r.name ?? r.id] as const),
  ];
  return (
    <RefSelect
      label={t("catalog.identifier.field.scope")}
      hint={t("catalog.identifier.field.scopeHint")}
      value={value}
      options={options}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

/** The add form's fields, in drawer order: type, source system (external POS id), value, store. */
function CodeFields({
  c,
  values,
  sourceError,
  valueError,
  disabled,
  onChange,
}: Readonly<{
  c: ProductsCopy;
  values: IdentifierFormValues;
  sourceError: MessageKey | undefined;
  valueError: MessageKey | undefined;
  disabled: boolean;
  onChange: <K extends keyof IdentifierFormValues>(
    field: K,
    value: IdentifierFormValues[K],
  ) => void;
}>): React.JSX.Element {
  const t = useT();
  const type = values.identifierType;
  const warning = digitWarning(values);
  const valueHint = t("catalog.identifier.field.valueHint");
  return (
    <>
      <RefSelect
        label={t("catalog.identifier.field.type")}
        value={type}
        options={IDENTIFIER_TYPES.map((x) => [x, c.idTypeLabel(x)] as const)}
        disabled={disabled}
        onChange={(x) => onChange("identifierType", x as CatalogIdentifierType)}
      />
      {needsSourceSystem(type) ? (
        <Field
          label={t("catalog.identifier.field.source")}
          hint={t("catalog.identifier.field.sourceHint")}
          error={sourceError ? t(sourceError) : undefined}
        >
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              invalid={ids.invalid}
              value={values.sourceSystem}
              disabled={disabled}
              dir="ltr"
              onChange={(e) => onChange("sourceSystem", e.target.value)}
            />
          )}
        </Field>
      ) : null}
      <Field
        label={t("catalog.identifier.field.value")}
        hint={warning ? `${t(warning)} ${valueHint}` : valueHint}
        error={valueError ? t(valueError) : undefined}
      >
        {(ids) => (
          <TextInput
            id={ids.id}
            aria-describedby={ids.describedBy}
            invalid={ids.invalid}
            value={values.value}
            disabled={disabled}
            dir="ltr"
            autoComplete="off"
            spellCheck={false}
            className="d-mono"
            onChange={(e) => onChange("value", e.target.value)}
          />
        )}
      </Field>
      {hasScope(type) ? (
        <ScopeSelect
          value={values.storeId}
          disabled={disabled}
          onChange={(id) => onChange("storeId", id)}
        />
      ) : null}
    </>
  );
}

/**
 * RT-1741 (S3b) add a code (an identifier) on the existing add command, owner and tenant admin
 * only. The value is sent exactly as typed (nothing trimmed or converted); what the contract would
 * refuse is named before sending. Non-Latin digits in a barcode or PLU are a warning, not a block
 * (D6). A store applies only to a type that has one, and an external POS id names its source
 * system. A taken value (409 `alias_conflict`) is an error on the value, naming no other product.
 */
export function AddCodeSheet(p: Readonly<AddProps>): React.JSX.Element {
  const { c } = p;
  const t = useT();
  const formId = useId();
  const add = useAddIdentifier(p.tenantId, p.productId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<IdentifierFormValues>(p.draft, p.panel);
  const [values, setValues] = useState<IdentifierFormValues>(
    () => form.restored ?? EMPTY_IDENTIFIER_FORM,
  );
  const [submitted, setSubmitted] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  const [locked, setLocked] = useState(false);
  const dirty = !sameForm(values, EMPTY_IDENTIFIER_FORM);
  form.sync(values, dirty);
  const errors = validateIdentifierForm(values);
  const shown = submitted ? errors : {};
  const valueError =
    shown.value ??
    (refused && sameKey(refused.key, identifierKeyOf(values)) ? refused.messageKey : undefined);
  const busy = add.isPending;

  const focusInvalid = useFocusFirstInvalid(formId);

  function leave(): void {
    form.settle();
    p.onClose();
  }
  function requestClose(): void {
    if (form.ask || busy) return;
    if (dirty) form.setAsk(true);
    else leave();
  }
  function change<K extends keyof IdentifierFormValues>(
    field: K,
    value: IdentifierFormValues[K],
  ): void {
    setValues((v) => ({ ...v, [field]: value }));
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || locked || waiting) return;
    setSubmitted(true);
    if (Object.keys(errors).length > 0) {
      focusInvalid();
      return;
    }
    setNotice(undefined);
    await form.track(
      async () => {
        const res = await add.mutateAsync(identifierKeyOf(values));
        if (res.ok) {
          form.settle();
          p.onAdded();
        } else if (res.render.kind === "field") {
          setRefused({ key: identifierKeyOf(values), messageKey: res.render.messageKey });
          focusInvalid();
        } else {
          if (res.render.kind === "retired") setLocked(true);
          setNotice({ kind: "render", render: res.render });
        }
        return res.ok;
      },
      () => setNotice(SERVER_FAILURE),
    );
  }

  return (
    <>
      <Sheet
        title={t("catalog.identifier.add.title")}
        productName={p.productName}
        closeLabel={c.close}
        initialFocus="select"
        onClose={requestClose}
        footer={
          <>
            <Button onClick={requestClose} disabled={busy}>
              {c.cancel}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              disabled={locked || busy || waiting}
              aria-busy={busy || undefined}
            >
              {t("catalog.identifier.add.submit")}
            </Button>
          </>
        }
      >
        {notice ? <WriteNoticeLine notice={notice} keys={IDENTIFIER_KEYS} /> : null}
        <form
          id={formId}
          onSubmit={(e) => void onSubmit(e)}
          noValidate
          className="d-prod-editfields"
        >
          <CodeFields
            c={c}
            values={values}
            sourceError={shown.sourceSystem}
            valueError={valueError}
            disabled={locked || busy}
            onChange={change}
          />
        </form>
      </Sheet>
      {form.ask ? (
        <DiscardDialog c={c} onDiscard={leave} onKeep={() => form.setAsk(false)} />
      ) : null}
    </>
  );
}

/**
 * RT-1741 (S3b) retire one code: a confirm that names it and its consequence, then the existing
 * retire command with the code's full key exactly as read. A 404 (no longer active here) says so
 * and locks; the product is read again when the dialog closes. Nothing is retried on its own.
 */
export function RetireCode({
  c,
  identifier,
  productId,
  tenantId,
  storeLabel,
  reload,
  onRetired,
}: Readonly<{
  c: ProductsCopy;
  identifier: CatalogIdentifier;
  productId: string;
  tenantId: string;
  storeLabel: string;
  reload: () => Promise<unknown>;
  onRetired: () => void;
}>): React.JSX.Element {
  const t = useT();
  const retire = useRetireIdentifier(tenantId, productId);
  const waiting = useRateLimit().active;
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  const [stale, setStale] = useState(false);
  const typeLabel = c.idTypeLabel(identifier.identifierType);
  const source = identifier.sourceSystem ? ` (${identifier.sourceSystem})` : "";

  function close(): void {
    // The answer of a retire in flight must reach the dialog, so it cannot close meanwhile.
    if (retire.isPending) return;
    setOpen(false);
    setNotice(undefined);
    if (stale) {
      setStale(false);
      void reload();
    }
  }

  async function confirm(): Promise<void> {
    if (retire.isPending || waiting || stale) return;
    try {
      const res = await retire.mutateAsync(retireKeyOf(identifier));
      if (res.ok) {
        setOpen(false);
        onRetired();
      } else if (res.render.kind !== "field") {
        if (res.render.kind === "gone" || res.render.kind === "retired") setStale(true);
        setNotice({ kind: "render", render: res.render });
      }
    } catch {
      setNotice(SERVER_FAILURE);
    }
  }

  return (
    <>
      <Button size="sm" variant="quiet" onClick={() => setOpen(true)}>
        {t("catalog.identifier.retire.start")}
        <span className="d-sr">
          {" "}
          {typeLabel} {identifier.value}
          {source}
        </span>
      </Button>
      {open ? (
        <ConfirmDialog
          title={t("catalog.identifier.retire.title")}
          body={
            <>
              <p>
                {typeLabel}:{" "}
                <bdi dir="ltr" className="d-mono">
                  {identifier.value}
                </bdi>
                {source ? <bdi dir="ltr">{source}</bdi> : null} ({storeLabel})
              </p>
              <p>{t("catalog.identifier.retire.consequence")}</p>
              {notice ? <WriteNoticeLine notice={notice} keys={IDENTIFIER_KEYS} /> : null}
            </>
          }
          confirmLabel={t("catalog.identifier.retire.confirm")}
          cancelLabel={c.cancel}
          destructive
          busy={retire.isPending}
          confirmDisabled={waiting || stale}
          onConfirm={() => void confirm()}
          onCancel={close}
        />
      ) : null}
    </>
  );
}
