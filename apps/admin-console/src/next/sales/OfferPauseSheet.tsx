import { type MessageKey, useT } from "@/i18n";
import type { Offer } from "@/lib/offer-queries";
import {
  type OfferAccess,
  type PauseErrors,
  type PauseScope,
  REASON_MAX,
  buildPauseBody,
  pausableStores,
} from "@/lib/offerLogic";
import { type OfferNotice, type OfferOutcome, noticeOf } from "@/lib/offerOutcomes";
import { useState } from "react";
import type { DraftRef } from "../panel/draft";
import { FormSheet } from "../panel/formParts";
import type { ScopeStores } from "../types";
import { Field } from "../ui";
import { ChoiceRadios, NoticeLine, StoreChoices, useWriteSheet } from "./writeParts";

/**
 * RT-1763 (W9) "Pause the offer" (`?panel=offer-pause` on an offer's page), as the classic drawer
 * (RT-1338): a required reason (1 to 500 characters, audited, no personal data) and what to pause.
 * The whole offer only with `canPauseWhole` (owner or tenant_admin with all stores) and while it
 * is not already paused; otherwise chosen stores of the caller's own list (`pausableStores`), so a
 * store_manager pauses only their stores. The body is `buildPauseBody`, sent through the page's
 * `useOfferWrites`, whose key outlives the sheet: a retry after an unclear answer, also after Back
 * and a restored draft, sends the same Idempotency-Key.
 */

interface Values {
  reason: string;
  scope: PauseScope;
  storeIds: string[];
}

export function OfferPauseSheet({
  offer,
  name,
  access,
  stores,
  draft,
  panel,
  pause,
  onClose,
  onPaused,
}: Readonly<{
  offer: Offer;
  name: string;
  access: OfferAccess;
  stores: ScopeStores;
  draft: DraftRef;
  panel: string;
  pause: (body: { reason: string; storeIds?: string[] }) => Promise<OfferOutcome<Offer>>;
  onClose: () => void;
  onPaused: (notice: OfferNotice) => void;
}>): React.JSX.Element {
  const t = useT();
  const sheet = useWriteSheet<Values>(draft, panel);
  const { c, formId, form, pending } = sheet;
  // A whole-offer pause already in force leaves only store pauses to add (classic).
  const wholeAvailable = access.canPauseWhole && offer.state !== "paused";
  const [values, setValues] = useState<Values>(
    () => form.restored ?? { reason: "", scope: wholeAvailable ? "whole" : "stores", storeIds: [] },
  );
  const [errors, setErrors] = useState<PauseErrors>({});
  const [notice, setNotice] = useState<OfferNotice | undefined>();
  const dirty = values.reason.trim() !== "" || values.storeIds.length > 0;
  form.sync(values, dirty);
  const scope: PauseScope = wholeAvailable ? values.scope : "stores";
  const choices: ScopeStores = { ...stores, rows: pausableStores(offer, stores.rows) };
  const offered = new Set(choices.rows.map((r) => r.id));
  const set = (patch: Partial<Values>) => setValues((v) => ({ ...v, ...patch }));
  const err = (k: MessageKey | undefined) => (k ? t(k) : undefined);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (sheet.blocked()) return;
    setNotice(undefined);
    const built = buildPauseBody(
      // A restored draft may name a store paused since: only stores still offered are sent.
      { reason: values.reason, scope, storeIds: values.storeIds.filter((id) => offered.has(id)) },
      { ...access, canPauseWhole: wholeAvailable },
    );
    if (!built.ok) {
      setErrors(built.errors);
      sheet.focusInvalid();
      return; // nothing is sent
    }
    setErrors({});
    await sheet.run(
      form,
      async () => {
        const outcome = await pause(built.body);
        if (outcome.kind === "ok") {
          form.settle();
          onPaused(noticeOf(outcome, "offers.pause.done"));
          return true;
        }
        setNotice(noticeOf(outcome, "offers.pause.done"));
        return false;
      },
      () => setNotice({ variant: "danger", messageKey: "offers.error.generic" }),
    );
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={pending}
      onClose={onClose}
      title={t("offers.pause.title")}
      productName={name}
      initialFocus="textarea"
      formId={formId}
      submitLabel={t("offers.pause.confirm")}
      submitDisabled={sheet.waiting}
      submitVariant="danger"
    >
      <NoticeLine messageKey="offers.pause.note" tone="info" />
      {notice ? <NoticeLine messageKey={notice.messageKey} requestId={notice.requestId} /> : null}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-sw-form">
        <Field
          label={t("offers.pause.reason")}
          hint={t("offers.pause.reasonHint", { max: REASON_MAX })}
          error={err(errors.reason)}
          required
        >
          {(ids) => (
            <span className="d-input">
              <textarea
                id={ids.id}
                aria-describedby={ids.describedBy}
                aria-invalid={ids.invalid || undefined}
                aria-required
                dir="auto"
                rows={3}
                value={values.reason}
                disabled={pending}
                onChange={(e) => set({ reason: e.target.value })}
              />
            </span>
          )}
        </Field>
        {wholeAvailable ? (
          <ChoiceRadios
            legend={t("offers.pause.scope")}
            name={`${formId}-scope`}
            value={scope}
            options={[
              ["whole", t("offers.pause.scopeWhole")],
              ["stores", t("offers.pause.scopeStores")],
            ]}
            disabled={pending}
            onChange={(v) => set({ scope: v })}
          />
        ) : null}
        {scope === "stores" ? (
          <StoreChoices
            legend={t(
              access.canPauseWhole ? "offers.pause.scopeStores" : "offers.pause.scopeOwnStores",
            )}
            empty={t("offers.pause.noStores")}
            stores={choices}
            chosen={values.storeIds}
            error={err(errors.storeIds)}
            disabled={pending}
            onChange={(storeIds) => set({ storeIds })}
          />
        ) : null}
      </form>
    </FormSheet>
  );
}
