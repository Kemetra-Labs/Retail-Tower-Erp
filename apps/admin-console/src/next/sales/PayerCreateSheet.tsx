import { type MessageKey, type Params, useLocale, useT } from "@/i18n";
import { type PayerAccountCreateBody, consoleCreatePayerAccount } from "@/lib/client";
import { type KeyedAttempt, newIdempotencyKey, reuseOrNewKey } from "@/lib/idempotency-key";
import {
  PAYER_CATEGORIES,
  type PayerCategory,
  type PayerFieldError,
  validatePayerDraft,
} from "@/lib/payerCreateForm";
import { classifyPayerCreateOutcome } from "@/lib/payerIdempotency";
import { payerCategoryKey } from "@/lib/payerListLogic";
import { type MutableRefObject, useId, useState } from "react";
import { panelCopyFor } from "../panel/copy";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, RefSelect } from "../panel/formParts";
import type { ScopeStores } from "../types";
import { Field } from "../ui";
import { NoticeLine, useSheetSubmit } from "./writeParts";

/**
 * RT-1762 (W8) "Create payer" (`?panel=payer-new` on Sales > Payers), as the classic drawer (017
 * SF2): a category, a display name, the scope (the whole tenant or one of the caller's stores, from
 * `VNextAdapter.useStores`) and an optional ERPNext Customer link. The body and its checks are the
 * classic ones (`validatePayerDraft`, `classifyPayerCreateOutcome`).
 *
 * The Idempotency-Key belongs to the payer being created, not to the click (`reuseOrNewKey`): a
 * retry of the same body after no answer or a 5xx replays the first attempt instead of creating a
 * second payer, also after Back (the page holds the attempt). A changed body, or a key conflict,
 * mints a new key; a malformed-key refusal retries once under a new key, as classic.
 */

interface Values {
  category: PayerCategory;
  displayName: string;
  storeId: string;
  externalRef: string;
}

const EMPTY: Values = {
  category: "credit_customer",
  displayName: "",
  storeId: "",
  externalRef: "",
};

/** What the page keeps across the sheet: the keyed attempt, and whether it went unanswered. */
export interface PayerWrite {
  attempt?: KeyedAttempt;
  unanswered: boolean;
}

interface Banner {
  messageKey: MessageKey;
  requestId?: string;
}

function bodyOf(v: Values): PayerAccountCreateBody {
  return {
    category: v.category,
    displayName: v.displayName.trim(),
    externalRef: v.externalRef.trim() || null,
    storeId: v.storeId || null,
  };
}

function isDirty(v: Values): boolean {
  return (
    v.category !== EMPTY.category ||
    v.displayName.trim() !== "" ||
    v.storeId !== "" ||
    v.externalRef.trim() !== ""
  );
}

type Sent = { created: true } | { created: false; banner: Banner; unanswered: boolean };

/** One create under the body's key; a malformed-key refusal retries once under a new key. */
async function createOnce(
  write: PayerWrite,
  body: PayerAccountCreateBody,
  retriedKey = false,
): Promise<Sent> {
  const fingerprint = JSON.stringify(body);
  write.attempt = retriedKey
    ? { fingerprint, key: newIdempotencyKey() }
    : reuseOrNewKey(write.attempt, fingerprint);
  let res: Awaited<ReturnType<typeof consoleCreatePayerAccount>>;
  try {
    res = await consoleCreatePayerAccount(body, write.attempt.key);
  } catch {
    // No answer: the payer may exist; the same body keeps its key.
    return {
      created: false,
      banner: { messageKey: "payers.create.errors.generic" },
      unanswered: true,
    };
  }
  const outcome = classifyPayerCreateOutcome({
    status: res.status,
    headers: res.headers,
    error: res.error as { error?: { code?: string; request_id?: string } } | undefined,
  });
  if (outcome.kind === "created" || outcome.kind === "replayed") {
    write.attempt = undefined;
    return { created: true };
  }
  if (outcome.kind === "regenerate-key") {
    if (retriedKey) {
      return {
        created: false,
        banner: { messageKey: "payers.create.errors.generic" },
        unanswered: false,
      };
    }
    return createOnce(write, body, true);
  }
  // A key conflict is terminal for that key: the next attempt mints a new one.
  if (outcome.kind === "key-conflict") write.attempt = undefined;
  const requestId = "requestId" in outcome ? outcome.requestId : undefined;
  return {
    created: false,
    banner: { messageKey: outcome.messageKey, requestId },
    unanswered: outcome.kind === "error",
  };
}

export function PayerCreateSheet({
  write,
  draft,
  panel,
  stores,
  onClose,
  onCreated,
}: Readonly<{
  /** The page's attempt: its key outlives the sheet (Back, then a restored draft). */
  write: MutableRefObject<PayerWrite>;
  draft: DraftRef;
  panel: string;
  stores: ScopeStores;
  onClose: () => void;
  onCreated: () => void;
}>): React.JSX.Element {
  const t = useT();
  const c = panelCopyFor(useLocale());
  const formId = useId();
  const form = useDraftForm<Values>(draft, panel);
  const [values, setValues] = useState<Values>(() => form.restored ?? EMPTY);
  const [nameError, setNameError] = useState<PayerFieldError | undefined>();
  const [banner, setBanner] = useState<Banner | undefined>();
  const { pending, waiting, focusInvalid, blocked, run } = useSheetSubmit(formId);
  const dirty = isDirty(values);
  form.sync(values, dirty);
  const body = bodyOf(values);
  const retry =
    write.current.unanswered && write.current.attempt?.fingerprint === JSON.stringify(body);
  const set = (patch: Partial<Values>) => setValues((v) => ({ ...v, ...patch }));

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (blocked()) return;
    setBanner(undefined);
    const errors = validatePayerDraft({ ...values, storeId: values.storeId || null });
    const err = errors.displayName ?? errors.category;
    setNameError(err);
    if (err) {
      focusInvalid();
      return; // the client guard: nothing is sent
    }
    await run(
      form,
      async () => {
        const sent = await createOnce(write.current, body);
        if (sent.created) {
          write.current.unanswered = false;
          form.settle();
          onCreated();
          return true;
        }
        write.current.unanswered = sent.unanswered;
        setBanner(sent.banner);
        return false;
      },
      () => setBanner({ messageKey: "payers.create.errors.generic" }),
    );
  }

  const shownError = nameError
    ? t(nameError.messageKey, nameError.params as Params | undefined)
    : undefined;
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={pending}
      onClose={onClose}
      title={t("payers.create.title")}
      initialFocus="select"
      formId={formId}
      submitLabel={retry ? t("payers.next.retry") : t("payers.create.submit")}
      submitDisabled={waiting}
    >
      {banner ? <NoticeLine messageKey={banner.messageKey} requestId={banner.requestId} /> : null}
      {stores.state === "error" ? (
        <NoticeLine
          messageKey="inventory.stores.loadFailed"
          retry={stores.retry}
          retryLabel={t("catalog.picker.retry")}
        />
      ) : null}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-sw-form">
        <RefSelect
          label={t("payers.create.category")}
          required
          value={values.category}
          options={PAYER_CATEGORIES.map((k) => [k, t(payerCategoryKey(k))] as const)}
          disabled={pending}
          onChange={(category) => set({ category: category as PayerCategory })}
        />
        <Field label={t("payers.create.displayName")} error={shownError} required>
          {(ids) => (
            <span className="d-input">
              <input
                id={ids.id}
                aria-describedby={ids.describedBy}
                aria-invalid={ids.invalid || undefined}
                aria-required
                autoComplete="off"
                dir="auto"
                value={values.displayName}
                disabled={pending}
                onChange={(e) => set({ displayName: e.target.value })}
              />
            </span>
          )}
        </Field>
        <RefSelect
          label={t("payers.create.scope")}
          value={values.storeId}
          options={[
            ["", t("payers.create.scopeTenant")],
            ...stores.rows.map((s) => [s.id, s.name ?? s.id] as const),
          ]}
          disabled={pending}
          onChange={(storeId) => set({ storeId })}
        />
        <Field label={t("payers.create.externalRef")} hint={t("payers.create.externalRefHint")}>
          {(ids) => (
            <span className="d-input">
              <input
                id={ids.id}
                aria-describedby={ids.describedBy}
                autoComplete="off"
                dir="ltr"
                placeholder={t("payers.create.externalRefPlaceholder")}
                value={values.externalRef}
                disabled={pending}
                onChange={(e) => set({ externalRef: e.target.value })}
              />
            </span>
          )}
        </Field>
      </form>
    </FormSheet>
  );
}
