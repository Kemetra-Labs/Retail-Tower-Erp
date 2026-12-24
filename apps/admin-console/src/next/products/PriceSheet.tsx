import {
  type PriceWriteRender,
  isSamePrice,
  priceAmountOf,
  priceCurrencyOf,
  priceProblem,
} from "@/catalog-core/productPriceLogic";
import { useSetProductPrice } from "@/catalog-core/useProductWrites";
import { type MessageKey, useT } from "@/i18n";
import type { CatalogMoney, CatalogProductDetail } from "@/lib/catalog-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useEffect, useId, useRef, useState } from "react";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ConfirmDialog, Field, TextInput } from "../ui";
import type { ProductsCopy } from "./copy";
import { type ProductSheetProps, useReloadWrite } from "./formParts";
import { Price } from "./parts";

/** The sheet's draft: what is typed, and the product as last read (the precondition). */
interface PriceDraft {
  seen: CatalogProductDetail;
  typed: string;
}

/** What the change is and when it reaches the tills, asked before anything is sent. */
function ConfirmPrice({
  c,
  name,
  from,
  to,
  busy,
  waiting,
  onConfirm,
  onCancel,
}: Readonly<{
  c: ProductsCopy;
  name: string;
  from: CatalogMoney | null;
  to: CatalogMoney;
  busy: boolean;
  waiting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>) {
  const t = useT();
  return (
    <ConfirmDialog
      title={t("catalog.price.confirm.title")}
      body={
        <div className="d-prod-priceask">
          <p>
            <bdi dir="auto">{name}</bdi>
          </p>
          <dl className="d-kv">
            <dt>{t("catalog.price.confirm.from")}</dt>
            <dd>
              <Price c={c} money={from} />
            </dd>
            <dt>{t("catalog.price.confirm.to")}</dt>
            <dd>
              <strong>
                <Price c={c} money={to} />
              </strong>
            </dd>
          </dl>
          <p>{t("catalog.price.sub")}</p>
          <p>{t("catalog.price.confirm.tills")}</p>
          <p>{t("catalog.price.confirm.record")}</p>
        </div>
      }
      confirmLabel={t("catalog.price.confirm.action")}
      cancelLabel={c.cancel}
      busy={busy}
      confirmDisabled={waiting}
      cancelDisabled={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/**
 * After a write that did not save, focus goes to the price once it is enabled again, or to the close
 * button when the form is locked (the question that held focus is gone). Call it to ask for that.
 */
function useFocusAfterFailure(formId: string, ready: boolean): () => void {
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!asked || !ready) return;
    setAsked(false);
    const form = document.getElementById(formId);
    const close = form
      ?.closest('[role="dialog"]')
      ?.querySelector<HTMLElement>("[data-drawer-close]");
    (form?.querySelector<HTMLElement>("input:enabled") ?? close)?.focus();
  }, [asked, ready, formId]);
  return () => setAsked(true);
}

/**
 * RTV-124 the default price sheet, for an organization still on the current pricing. One typed
 * price, then a confirm that states old and new. It sends `expectedUpdatedAt`; a stale write keeps
 * what was typed and offers Reload, which shows the price the product has now. The server decides
 * whether prices are still changed here (`pricing_authority_not_legacy` says they are not).
 */
export function PriceSheet({
  c,
  product,
  tenantId,
  reload,
  draft,
  panel,
  onClose,
  onSaved,
}: Readonly<ProductSheetProps>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const setPrice = useSetProductPrice(tenantId, product.summary.productId);
  const waiting = useRateLimit().active;
  const form = useDraftForm<PriceDraft>(draft, panel);
  const [seen, setSeen] = useState(() => form.restored?.seen ?? product);
  const [typed, setTyped] = useState(() => form.restored?.typed ?? "");
  const [error, setError] = useState<MessageKey | undefined>();
  const [notice, setNotice] = useState<WriteNotice | undefined>();
  const [locked, setLocked] = useState(() => product.summary.status === "retired");
  const [confirming, setConfirming] = useState(false);
  // Two quick confirms send one write: the pending flag reaches the render a tick late.
  const sending = useRef(false);
  const focusInvalid = useFocusFirstInvalid(formId);
  const reloader = useReloadWrite(reload, "catalog.edit.reloaded", setNotice, setLocked);
  const busy = setPrice.isPending;
  const dirty = typed.trim() !== "";
  const focusAfterFailure = useFocusAfterFailure(formId, !busy && !confirming);
  form.sync({ seen, typed }, dirty);

  const current = seen.summary.defaultPrice;
  const currency = priceCurrencyOf(seen);
  const next: CatalogMoney = { amount: priceAmountOf(typed), currencyCode: currency };

  function refused(render: PriceWriteRender): void {
    if (render.kind === "price") {
      setError(render.messageKey);
      return;
    }
    if (render.kind === "retired") setLocked(true);
    setNotice({ kind: "render", render });
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy || locked || waiting) return;
    setNotice(undefined);
    const problem = priceProblem(typed, currency);
    setError(problem);
    if (problem) focusInvalid();
    else if (isSamePrice(current, next)) {
      setNotice({ kind: "info", messageKey: "catalog.edit.noChanges" });
    } else setConfirming(true);
  }

  async function confirm(): Promise<void> {
    if (sending.current || waiting) return;
    sending.current = true;
    await form.track(
      async () => {
        const result = await setPrice.mutateAsync({
          expectedUpdatedAt: seen.summary.updatedAt,
          price: next,
        });
        if (result.ok) {
          form.settle();
          onSaved();
          return true;
        }
        setConfirming(false);
        focusAfterFailure();
        refused(result.render);
        return false;
      },
      () => {
        setConfirming(false);
        focusAfterFailure();
        setNotice(SERVER_FAILURE);
      },
    );
    sending.current = false;
  }

  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={onClose}
        title={t("catalog.price.start")}
        productName={seen.summary.name}
        initialFocus="input"
        formId={formId}
        submitLabel={t("catalog.price.review")}
        submitDisabled={locked || waiting}
      >
        <p className="d-muted">{t("catalog.price.sub")}</p>
        {notice ? (
          <WriteNoticeLine
            notice={notice}
            onReload={() => void reloader.run(setSeen)}
            reloading={reloader.reloading}
          />
        ) : null}
        <dl className="d-kv">
          <dt>{t("catalog.price.current")}</dt>
          <dd>
            <Price c={c} money={current} />
          </dd>
        </dl>
        <form id={formId} onSubmit={onSubmit} noValidate className="d-prod-editfields">
          <Field
            label={t("catalog.price.field", { currency })}
            error={error ? t(error) : undefined}
            required
          >
            {(ids) => (
              <TextInput
                id={ids.id}
                aria-describedby={ids.describedBy}
                aria-required={ids.required || undefined}
                invalid={ids.invalid}
                value={typed}
                disabled={locked || busy}
                dir="ltr"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                className="d-mono"
                onChange={(e) => {
                  setTyped(e.target.value);
                  setError(undefined);
                  if (notice?.kind === "info") setNotice(undefined);
                }}
              />
            )}
          </Field>
        </form>
      </FormSheet>
      {confirming ? (
        <ConfirmPrice
          c={c}
          name={seen.summary.name}
          from={current}
          to={next}
          busy={busy}
          waiting={waiting}
          onConfirm={() => void confirm()}
          onCancel={() => {
            if (!sending.current) setConfirming(false);
          }}
        />
      ) : null}
    </>
  );
}
