import { useRetireProduct } from "@/catalog-core/useProductWrites";
import { useT } from "@/i18n";
import type { CatalogProductDetail } from "@/lib/catalog-queries";
import { useEffect, useState } from "react";
import { Button, ConfirmDialog } from "../ui";
import { type WriteNotice, WriteNoticeLine } from "./WriteNotice";
import type { ProductsCopy } from "./copy";

/**
 * RT-1741 (S3a) Retire on the product page: one confirm that states the consequence, then the
 * existing retire command with `expectedUpdatedAt`. The page's detail is replaced from the
 * command's answer, so the retired banner shows and every write control goes. A stale or failed
 * retire stays in the dialog with the shared wording; Reload reads the product again and asks
 * again. Nothing is retried on its own.
 */
export function RetireAction({
  c,
  product,
  tenantId,
  reload,
  onRetired,
}: Readonly<{
  c: ProductsCopy;
  product: CatalogProductDetail;
  tenantId: string;
  reload: () => Promise<CatalogProductDetail | undefined>;
  onRetired: () => void;
}>): React.JSX.Element {
  const t = useT();
  const retire = useRetireProduct(tenantId, product.summary.productId);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    if (!open) setNotice(undefined);
  }, [open]);

  async function confirm(): Promise<void> {
    if (retire.isPending) return;
    try {
      const result = await retire.mutateAsync(product.summary.updatedAt);
      if (result.ok) {
        setOpen(false);
        onRetired();
      } else if (result.render.kind !== "field") {
        setNotice({ kind: "render", render: result.render });
      }
    } catch {
      setNotice({
        kind: "render",
        render: { kind: "banner", variant: "danger", messageKey: "catalog.write.error.server" },
      });
    }
  }

  async function onReload(): Promise<void> {
    setReloading(true);
    const fresh = await reload();
    setReloading(false);
    if (!fresh) {
      setNotice({ kind: "info", messageKey: "catalog.edit.reloadFailed" });
    } else if (fresh.summary.status === "retired") {
      setOpen(false);
    } else {
      setNotice({ kind: "info", messageKey: "catalog.retire.reloaded" });
    }
  }

  return (
    <>
      <Button id="d-prod-retire-open" variant="quiet" onClick={() => setOpen(true)}>
        {c.retireProduct}
      </Button>
      {open ? (
        <ConfirmDialog
          title={t("catalog.retire.prompt", { name: product.summary.name })}
          body={
            <>
              <p>{t("catalog.retire.consequence")}</p>
              <p>{c.retireStores}</p>
              {notice ? (
                <WriteNoticeLine
                  notice={notice}
                  staleKey="catalog.write.error.staleRetire"
                  onReload={() => void onReload()}
                  reloading={reloading}
                />
              ) : null}
            </>
          }
          confirmLabel={t("catalog.retire.confirm")}
          cancelLabel={c.cancel}
          destructive
          busy={retire.isPending}
          onConfirm={() => void confirm()}
          onCancel={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
