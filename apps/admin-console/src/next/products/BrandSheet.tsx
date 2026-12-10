import {
  BRAND_NAME_MAX,
  type BrandWriteOutcome,
  normalizeBrandName,
  validateBrandName,
} from "@/catalog-core/brandLogic";
import { brandQueryKeys, useCreateBrand, useRenameBrand } from "@/catalog-core/useBrands";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogBrand } from "@/lib/brand-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useIsFetching } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Ic } from "../icons";
import { Sheet } from "../panel/Sheet";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { Button, Field, TextInput } from "../ui";
import type { ProductsCopy } from "./copy";
import { Loading, Message } from "./parts";

/**
 * RT-1743 (S5) add a brand or rename one, on the existing brand commands (RT-1334), owner and tenant
 * admin only. One name field: trimmed at its ends and 1 to 200 characters, checked before sending.
 * Create is keyed (`useCreateBrand`): a manual retry after an unclear answer (425, 5xx) replays the
 * first 201. Rename sends the brand's `updatedAt` as read: when it changed meanwhile (409
 * `stale_write`) the list is read again, the current name is shown, what was typed is kept, and
 * only the person's next Save sends it, against the new `updatedAt`. Nothing is retried on its own.
 */

const BRAND_KEYS = { gone: "brands.write.error.gone" } as const;

interface FormProps {
  c: ProductsCopy;
  tenantId: string;
  draft: DraftRef;
  /** The `?panel` value the form belongs to. */
  panel: string;
  onClose: () => void;
  onSaved: () => void;
}

/** What a settled write leaves on the form (the field error, a line above it, a lock). */
interface Settled {
  fieldError?: MessageKey;
  notice?: WriteNotice;
  /** Rename only: the last answer was stale (the list is read again). */
  stale?: boolean;
  locked?: boolean;
}

function settledOf(outcome: BrandWriteOutcome): Settled {
  switch (outcome.kind) {
    case "ok":
      return {};
    case "nameTaken":
      return { fieldError: "brands.form.nameTaken" };
    case "stale":
      return { stale: true };
    case "gone":
      return {
        notice: { kind: "render", render: { kind: "gone", requestId: outcome.requestId } },
        locked: true,
      };
    default:
      return {
        notice: {
          kind: "render",
          render: { kind: "banner", messageKey: outcome.messageKey, requestId: outcome.requestId },
        },
      };
  }
}

/** The stale line: what happened, and the name the brand has now (once the list has it). */
function StaleLine({
  c,
  current,
}: Readonly<{ c: ProductsCopy; current: string | undefined }>): React.JSX.Element {
  return (
    <div className="d-linebanner d-linebanner--warn" role="alert">
      <Ic name="alert" size="sm" />
      <span className="sp">
        {c.bStale}
        {current === undefined ? null : (
          <>
            {" "}
            <span className="d-prod-nowrap">{c.bCurrentName(current)}</span>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * The one form behind both sheets. Renaming, `brand` is the list's current row (it follows the list
 * after a stale answer, and is gone after a 404).
 */
function BrandForm(
  p: Readonly<FormProps & { renaming: boolean; brand?: CatalogBrand }>,
): React.JSX.Element {
  const { c, brand, renaming } = p;
  const t = useT();
  const formId = useId();
  const create = useCreateBrand(p.tenantId);
  const rename = useRenameBrand(p.tenantId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<string>(p.draft, p.panel);
  const [initial] = useState(brand?.name ?? "");
  const [name, setName] = useState(() => form.restored ?? initial);
  const [submitted, setSubmitted] = useState(false);
  const [settled, setSettled] = useState<Settled>({});
  const dirty = name !== initial;
  form.sync(name, dirty);
  const busy = create.isPending || rename.isPending;
  // After a stale answer, Save waits until the list has brought the brand's newer `updatedAt`.
  // The `updatedAt` a rename sends: the brand as the form opened it. A list re-read in the background
  // never moves it (that would overwrite someone else's rename unseen); only a stale answer does,
  // once the list has been read again. Save waits while that read runs; if it brings nothing newer
  // (or fails), Save sends the same value again and is told stale again, never stuck.
  const [expected, setExpected] = useState(brand?.updatedAt);
  const listReading = useIsFetching({ queryKey: brandQueryKeys.list(p.tenantId) }) > 0;
  if (settled.stale && !listReading && brand && brand.updatedAt !== expected) {
    setExpected(brand.updatedAt);
  }
  const reloading = settled.stale === true && listReading;
  const invalid = submitted ? validateBrandName(name) : undefined;
  const fieldError = invalid ?? settled.fieldError;
  const focusInvalid = useFocusFirstInvalid(formId);

  async function send(): Promise<BrandWriteOutcome> {
    const clean = normalizeBrandName(name);
    if (!renaming) return create.mutateAsync(clean);
    if (!brand) return { kind: "gone" };
    return rename.mutateAsync({
      brandId: brand.brandId,
      name: clean,
      expectedUpdatedAt: expected ?? brand.updatedAt,
    });
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || waiting || settled.locked || reloading) return;
    setSubmitted(true);
    if (validateBrandName(name)) {
      focusInvalid();
      return;
    }
    setSettled({});
    await form.track(
      async () => {
        const outcome = await send();
        const next = settledOf(outcome);
        setSettled(next);
        if (next.fieldError) focusInvalid();
        if (outcome.kind === "ok") {
          form.settle();
          p.onSaved();
        }
        return outcome.kind === "ok";
      },
      () => setSettled({ notice: SERVER_FAILURE }),
    );
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={p.onClose}
      title={t(renaming ? "brands.form.renameTitle" : "brands.form.createTitle")}
      productName={brand?.name}
      initialFocus="input"
      formId={formId}
      submitLabel={t(renaming ? "brands.form.saveRename" : "brands.form.saveCreate")}
      submitDisabled={waiting || settled.locked === true || reloading}
    >
      {settled.stale ? <StaleLine c={c} current={brand?.name} /> : null}
      {settled.notice ? <WriteNoticeLine notice={settled.notice} keys={BRAND_KEYS} /> : null}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <Field
          label={t("brands.form.name")}
          hint={t("brands.form.nameHint", { max: BRAND_NAME_MAX })}
          error={fieldError ? t(fieldError) : undefined}
        >
          {(ids) => (
            <TextInput
              id={ids.id}
              aria-describedby={ids.describedBy}
              invalid={ids.invalid}
              value={name}
              disabled={busy || settled.locked}
              dir="auto"
              autoComplete="off"
              onChange={(e) => {
                setName(e.target.value);
                if (settled.fieldError) setSettled((s) => ({ ...s, fieldError: undefined }));
              }}
            />
          )}
        </Field>
      </form>
    </FormSheet>
  );
}

/** A rename sheet without its brand: the list loads, failed, or does not hold the id. */
function Unopened({
  c,
  loading,
  failed,
  retry,
}: Readonly<{ c: ProductsCopy; loading: boolean; failed: boolean; retry: () => void }>) {
  const t = useT();
  if (loading) return <Loading c={c} height={120} />;
  if (failed) {
    return (
      <Message title={t("brands.list.loadFailed")} body={c.bLoadFailedBody} alert>
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {c.retry}
        </button>
      </Message>
    );
  }
  return <Message title={c.notAvailableTitle} body={c.bNotAvailableBody} />;
}

/** Add a brand (`?panel=brand-new`). */
export function CreateBrandSheet(p: Readonly<FormProps>): React.JSX.Element {
  return <BrandForm {...p} renaming={false} />;
}

/**
 * Rename a brand (`?panel=brand-rename:<id>`). `brand` is the list's current row: undefined while
 * the list loads, and for an id the list does not hold (a deep link to a brand that is gone or never
 * was), which says "not available" without a request of its own.
 */
export function RenameBrandSheet(
  p: Readonly<
    FormProps & {
      brand: CatalogBrand | undefined;
      loading: boolean;
      /** The list could not be read: said so, with a retry, never "not available". */
      failed: boolean;
      retry: () => void;
    }
  >,
): React.JSX.Element {
  const { c } = p;
  const t = useT();
  // Once the brand has been shown the form stays (a stale or gone answer is said inside it); before
  // that, a list still loading waits, and an id the loaded list does not hold is not available.
  const [opened, setOpened] = useState(p.brand !== undefined);
  if (!opened && p.brand !== undefined) setOpened(true);
  if (opened || p.brand !== undefined) return <BrandForm {...p} renaming />;
  return (
    <Sheet
      title={t("brands.form.renameTitle")}
      closeLabel={c.close}
      onClose={p.onClose}
      footer={<Button onClick={p.onClose}>{c.close}</Button>}
    >
      <Unopened c={c} loading={p.loading} failed={p.failed} retry={p.retry} />
    </Sheet>
  );
}
