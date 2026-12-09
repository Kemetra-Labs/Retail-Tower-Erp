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
import { useId, useState } from "react";
import { Sheet } from "../panel/Sheet";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { DiscardDialog, useFocusFirstInvalid } from "../panel/formParts";
import { Button } from "../ui";
import { EditFields, type Refused } from "./EditFields";
import type { ProductsCopy } from "./copy";
import { useReloadWrite } from "./formParts";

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

/** The edit sheet's side of the page's draft (see `draft.ts`). */
interface EditData {
  base: Baseline;
  values: ProductFormValues;
}

interface Props {
  c: ProductsCopy;
  product: CatalogProductDetail;
  tenantId: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  draft: DraftRef;
  /** The panel value the sheet is open under. */
  panel: string;
  /** Close the sheet (the page's panel). */
  onClose: () => void;
  /** Saved: the cache already holds the server's answer. */
  onSaved: () => void;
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
  panel,
  onClose,
  onSaved,
}: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const qc = useQueryClient();
  const formId = useId();
  const update = useUpdateProduct(tenantId, product.summary.productId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<EditData>(draft, panel);
  const { ask, setAsk } = form;
  const [base, setBase] = useState<Baseline>(() => form.restored?.base ?? baselineOf(product));
  const [values, setValues] = useState<ProductFormValues>(
    () => form.restored?.values ?? base.values,
  );
  const [submitted, setSubmitted] = useState(false);
  const [refusedCategory, setRefusedCategory] = useState<Refused>(null);
  const [refusedBrand, setRefusedBrand] = useState<Refused>(null);
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  // A form brought back by Back over a product found retired stays locked.
  const [locked, setLocked] = useState(() => product.summary.status === "retired");
  const focusInvalid = useFocusFirstInvalid(formId);

  const errors: ProductFieldErrors = {
    ...validateProductForm(values),
    ...(refusedCategory ? { categoryId: "catalog.form.error.categoryUnavailable" as const } : {}),
    ...(refusedBrand ? { brandId: "catalog.form.error.brandUnavailable" as const } : {}),
  };
  const dirty = Object.keys(buildPatch(base.values, values)).length > 0;
  form.sync({ base, values }, dirty);

  function leave(): void {
    form.settle();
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

  const reloader = useReloadWrite(reload, "catalog.edit.reloaded", setNotice, setLocked);
  function onReload(): Promise<void> {
    return reloader.run((fresh) => {
      const next = baselineOf(fresh);
      setValues((v) => mergeReload(base.values, v, next.values));
      setBase(next);
    });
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
    await form.track(
      async () => {
        const result = await update.mutateAsync({ expectedUpdatedAt: base.updatedAt, ...patch });
        if (result.ok) {
          form.settle();
          onSaved();
        } else if (result.render.kind === "field") {
          refuse(result.render, patch);
        } else {
          if (result.render.kind === "retired") setLocked(true);
          setNotice({ kind: "render", render: result.render });
        }
        return result.ok;
      },
      () => setNotice(SERVER_FAILURE),
    );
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
          <WriteNoticeLine
            notice={notice}
            onReload={() => void onReload()}
            reloading={reloader.reloading}
          />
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
      {ask ? <DiscardDialog c={c} onDiscard={leave} onKeep={() => setAsk(false)} /> : null}
    </>
  );
}
