import {
  type ProductFieldErrors,
  type ProductFormValues,
  type ProductPatch,
  type ProductWriteRender,
  buildPatch,
  formValuesOf,
  mergeReload,
  validateProductForm,
} from "@/catalog-core/productFormLogic";
import { brandQueryKeys } from "@/catalog-core/useBrands";
import { catalogQueryKeys } from "@/catalog-core/useCatalog";
import { useUpdateProduct } from "@/catalog-core/useProductWrites";
import { useT } from "@/i18n";
import type { CatalogBrand } from "@/lib/brand-queries";
import type { CatalogCategory, CatalogProductDetail } from "@/lib/catalog-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useQueryClient } from "@tanstack/react-query";
import { type MutableRefObject, useEffect, useId, useRef, useState } from "react";
import { Button, ConfirmDialog } from "../ui";
import { EditFields, type Refused } from "./EditFields";
import { Sheet } from "./Sheet";
import { type WriteNotice, WriteNoticeLine } from "./WriteNotice";
import type { ProductsCopy } from "./copy";

/** What the server last said the product is: every patch is measured against it. */
interface Baseline {
  product: CatalogProductDetail;
  values: ProductFormValues;
  updatedAt: string;
}

const baselineOf = (product: CatalogProductDetail): Baseline => ({
  product,
  values: formValuesOf(product),
  updatedAt: product.summary.updatedAt,
});

/**
 * The open form, kept by the page so it outlives the sheet: Back while it holds changes closes the
 * sheet for a moment, the page goes forward again and the sheet comes back with what was typed and
 * the discard question (`ask`). Null when there is no open form or it was saved or discarded.
 */
export interface EditDraft {
  base: Baseline;
  values: ProductFormValues;
  ask: boolean;
}

export const draftIsDirty = (d: EditDraft | null): boolean =>
  d !== null && Object.keys(buildPatch(d.base.values, d.values)).length > 0;

interface Props {
  c: ProductsCopy;
  product: CatalogProductDetail;
  tenantId: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  draft: MutableRefObject<EditDraft | null>;
  /** Close the sheet (the page's panel). */
  onClose: () => void;
  /** Saved: the cache already holds the server's answer. */
  onSaved: () => void;
}

const SERVER_FAILURE: WriteNotice = {
  kind: "render",
  render: { kind: "banner", variant: "danger", messageKey: "catalog.write.error.server" },
};

/** The first field in error takes focus after a blocked submit (AC7). */
function useFocusFirstInvalid(formId: string): () => void {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (tick === 0) return;
    document.getElementById(formId)?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [tick, formId]);
  return () => setTick((n) => n + 1);
}

/**
 * RT-1741 (S3a) the product edit sheet, on the existing PATCH and the shared catalog rules: it
 * sends `expectedUpdatedAt` and only the fields that changed (`buildPatch`), and the page's detail
 * is replaced from the command's own answer (no follow-up read). A stale write keeps what was
 * typed and offers Reload, which reads the product again and merges (`mergeReload`); nothing is
 * read or retried on its own. Unsaved changes are never dropped silently: Esc, the backdrop, the
 * close button, Cancel and Back ask first.
 */
export function EditSheet({
  c,
  product,
  tenantId,
  reload,
  draft,
  onClose,
  onSaved,
}: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const qc = useQueryClient();
  const formId = useId();
  const update = useUpdateProduct(tenantId, product.summary.productId);
  const waiting = useRateLimit().active;
  const [base, setBase] = useState<Baseline>(() => draft.current?.base ?? baselineOf(product));
  const [values, setValues] = useState<ProductFormValues>(
    () => draft.current?.values ?? base.values,
  );
  const [ask, setAsk] = useState(() => draft.current?.ask ?? false);
  const [submitted, setSubmitted] = useState(false);
  const [refusedCategory, setRefusedCategory] = useState<Refused>(null);
  const [refusedBrand, setRefusedBrand] = useState<Refused>(null);
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  const [locked, setLocked] = useState(false);
  const [reloading, setReloading] = useState(false);
  const focusInvalid = useFocusFirstInvalid(formId);
  const settled = useRef(false);

  useEffect(() => {
    if (!settled.current) draft.current = { base, values, ask: false };
  });

  const errors: ProductFieldErrors = {
    ...validateProductForm(values),
    ...(refusedCategory ? { categoryId: "catalog.form.error.categoryUnavailable" as const } : {}),
    ...(refusedBrand ? { brandId: "catalog.form.error.brandUnavailable" as const } : {}),
  };
  const dirty = Object.keys(buildPatch(base.values, values)).length > 0;

  function leave(): void {
    settled.current = true;
    draft.current = null;
    onClose();
  }

  function requestClose(): void {
    if (ask || update.isPending) return;
    if (dirty) setAsk(true);
    else leave();
  }

  function change<K extends keyof ProductFormValues>(field: K, value: ProductFormValues[K]): void {
    setValues((v) => ({ ...v, [field]: value }));
    if (notice?.kind === "info") setNotice(undefined);
    if (field === "categoryId") setRefusedCategory(null);
    if (field === "brandId") setRefusedBrand(null);
  }

  async function onReload(): Promise<void> {
    setReloading(true);
    const fresh = await reload();
    setReloading(false);
    if (!fresh) {
      setNotice({ kind: "info", messageKey: "catalog.edit.reloadFailed" });
      return;
    }
    const next = baselineOf(fresh);
    setValues((v) => mergeReload(base.values, v, next.values));
    setBase(next);
    const retired = fresh.summary.status === "retired";
    setLocked(retired);
    setNotice(
      retired
        ? { kind: "render", render: { kind: "retired" } }
        : { kind: "info", messageKey: "catalog.edit.reloaded" },
    );
  }

  function refuse(render: Extract<ProductWriteRender, { kind: "field" }>, patch: ProductPatch) {
    // The name is taken from the list on screen before it is read again without the item.
    if (render.field === "brandId") {
      const id = patch.brandId ?? values.brandId;
      const list = qc.getQueryData<readonly CatalogBrand[]>(brandQueryKeys.list(tenantId));
      setRefusedBrand({ id, name: list?.find((b) => b.brandId === id)?.name ?? null });
      void qc.invalidateQueries({ queryKey: brandQueryKeys.list(tenantId) });
    } else {
      const id = patch.categoryId ?? values.categoryId;
      const key = catalogQueryKeys.categories(tenantId);
      const list = qc.getQueryData<readonly CatalogCategory[]>(key);
      setRefusedCategory({ id, name: list?.find((x) => x.categoryId === id)?.name ?? null });
      void qc.invalidateQueries({ queryKey: key });
    }
    setNotice(undefined);
    focusInvalid();
  }

  async function send(patch: ProductPatch): Promise<void> {
    try {
      const result = await update.mutateAsync({ expectedUpdatedAt: base.updatedAt, ...patch });
      if (result.ok) {
        settled.current = true;
        draft.current = null;
        onSaved();
      } else if (result.render.kind === "field") {
        refuse(result.render, patch);
      } else {
        if (result.render.kind === "retired") setLocked(true);
        setNotice({ kind: "render", render: result.render });
      }
    } catch {
      setNotice(SERVER_FAILURE);
    }
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (update.isPending || locked || waiting) return;
    setSubmitted(true);
    if (Object.keys(errors).length > 0) {
      focusInvalid();
      return;
    }
    const patch = buildPatch(base.values, values);
    if (Object.keys(patch).length === 0) {
      setNotice({ kind: "info", messageKey: "catalog.edit.noChanges" });
      return;
    }
    setNotice(undefined);
    void send(patch);
  }

  return (
    <>
      <Sheet
        title={c.editProduct}
        productName={base.product.summary.name}
        closeLabel={c.close}
        initialFocus="[data-edit-first]"
        onClose={requestClose}
        footer={
          <>
            <Button onClick={requestClose} disabled={update.isPending}>
              {c.cancel}
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="primary"
              disabled={locked || update.isPending || waiting}
              aria-busy={update.isPending || undefined}
            >
              {t("catalog.edit.save")}
            </Button>
          </>
        }
      >
        <p className="d-muted">{c.editNote}</p>
        {notice ? (
          <WriteNoticeLine notice={notice} onReload={() => void onReload()} reloading={reloading} />
        ) : null}
        <form id={formId} onSubmit={onSubmit} noValidate>
          <EditFields
            c={c}
            tenantId={tenantId}
            product={base.product}
            values={values}
            errors={submitted ? errors : {}}
            refusedCategory={refusedCategory}
            refusedBrand={refusedBrand}
            disabled={locked || update.isPending}
            onChange={change}
          />
        </form>
      </Sheet>
      {ask ? (
        <ConfirmDialog
          title={c.discardTitle}
          body={<p>{c.discardBody}</p>}
          confirmLabel={c.discard}
          cancelLabel={c.keepEditing}
          destructive
          onConfirm={leave}
          onCancel={() => setAsk(false)}
        />
      ) : null}
    </>
  );
}
