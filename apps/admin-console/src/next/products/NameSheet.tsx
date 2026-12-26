import {
  NAME_MAX,
  type NameWriteOutcome,
  normalizeName,
  validateName,
} from "@/catalog-core/nameWrite";
import { type MessageKey, useT } from "@/i18n";
import { useRateLimit } from "@/lib/useRateLimit";
import { useIsFetching } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { Sheet } from "../panel/Sheet";
import { SERVER_FAILURE, type WriteNotice, WriteNoticeLine } from "../panel/WriteNotice";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { Button, Field, TextInput } from "../ui";
import type { ProductsCopy } from "./copy";
import type { NameKind, NameRow } from "./nameKind";
import { Loading, Message } from "./parts";

/**
 * Add, rename or retire a brand (RT-1743) or a category (RTV-165) in the workspace's side sheet,
 * for the roles that manage it. A name is trimmed at its ends and 1 to 200 characters, checked
 * before sending. Create is keyed: a manual retry after an unclear answer (425, 5xx) replays the
 * first 201. Rename and retire send the row's `updatedAt` as read: when it changed meanwhile (409
 * `stale_write`) the list is read again, the current name is shown, what was typed is kept, and
 * only the person's next click sends it, against the new `updatedAt`. Nothing is retried on its own.
 */

interface FormProps {
  c: ProductsCopy;
  kind: NameKind;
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
  /** The last answer was stale (the list is read again). */
  stale?: boolean;
  /** Retire only: products or offers still use it. */
  inUse?: boolean;
  locked?: boolean;
}

function settledOf(outcome: NameWriteOutcome, kind: NameKind): Settled {
  switch (outcome.kind) {
    case "ok":
      return {};
    case "nameTaken":
      return { fieldError: `${kind.ns}.form.nameTaken` as MessageKey };
    case "stale":
      return { stale: true };
    case "inUse":
      return { inUse: true };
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

/** The stale line: what happened, and the name the row has now (once the list has it). */
function StaleLine({
  c,
  kind,
  current,
}: Readonly<{ c: ProductsCopy; kind: NameKind; current: string | undefined }>): React.JSX.Element {
  const words = kind.words(c);
  return (
    <div className="d-linebanner d-linebanner--warn" role="alert">
      <Ic name="alert" size="sm" />
      <span className="sp">
        {words.stale}
        {current === undefined ? null : (
          <>
            {" "}
            <span className="d-prod-nowrap">{words.currentName(current)}</span>
          </>
        )}
      </span>
    </div>
  );
}

/**
 * The write side of one sheet: the `updatedAt` it sends, the settled answer, and the submit.
 * The `updatedAt` is the row as the sheet opened it. A list re-read in the background never moves it
 * (that would overwrite someone else's change unseen); only a stale answer does, once the list has
 * been read again. Submit waits while that read runs; if it brings nothing newer (or fails), the
 * same value is sent again and the person is told stale again, never stuck.
 */
function useNameSubmit(p: Readonly<FormProps & { row?: NameRow }>, pending: boolean) {
  const waiting = useRateLimit().active;
  const form = useDraftForm<string>(p.draft, p.panel);
  const [settled, setSettled] = useState<Settled>({});
  const [expected, setExpected] = useState(p.row?.updatedAt);
  const listReading = useIsFetching({ queryKey: p.kind.listKey(p.tenantId) }) > 0;
  if (settled.stale && !listReading && p.row && p.row.updatedAt !== expected) {
    setExpected(p.row.updatedAt);
  }
  const reloading = settled.stale === true && listReading;
  const blocked = waiting || settled.locked === true || reloading;

  async function submit(send: () => Promise<NameWriteOutcome>, onRefused?: (s: Settled) => void) {
    if (pending || blocked) return;
    setSettled({});
    await form.track(
      async () => {
        const outcome = await send();
        const next = settledOf(outcome, p.kind);
        setSettled(next);
        onRefused?.(next);
        if (outcome.kind === "ok") {
          form.settle();
          p.onSaved();
        }
        return outcome.kind === "ok";
      },
      () => setSettled({ notice: SERVER_FAILURE }),
    );
  }

  return { form, settled, setSettled, expected, blocked, submit };
}

/** The lines above a sheet's form: stale, and any other refusal. */
function Refusals({
  c,
  kind,
  settled,
  current,
}: Readonly<{ c: ProductsCopy; kind: NameKind; settled: Settled; current?: string }>) {
  const keys = { gone: `${kind.ns}.write.error.gone` as MessageKey };
  return (
    <>
      {settled.stale ? <StaleLine c={c} kind={kind} current={current} /> : null}
      {settled.notice ? <WriteNoticeLine notice={settled.notice} keys={keys} /> : null}
    </>
  );
}

/** What every sheet form reads: its words, its form id and the kind's writes. */
function useSheet(p: Readonly<FormProps>) {
  return {
    t: useT(),
    key: (word: string) => `${p.kind.ns}.form.${word}` as MessageKey,
    formId: useId(),
    writes: p.kind.useWrites(p.tenantId),
  };
}

/**
 * The one form behind the add and rename sheets. Renaming, `row` is the list's current row (it
 * follows the list after a stale answer, and is gone after a 404).
 */
function NameForm(
  p: Readonly<FormProps & { renaming: boolean; row?: NameRow }>,
): React.JSX.Element {
  const { c, kind, row, renaming } = p;
  const { t, key, formId, writes } = useSheet(p);
  const { form, settled, setSettled, expected, blocked, submit } = useNameSubmit(p, writes.pending);
  const [initial] = useState(row?.name ?? "");
  const [name, setName] = useState(() => form.restored ?? initial);
  const [submitted, setSubmitted] = useState(false);
  const dirty = name !== initial;
  form.sync(name, dirty);
  const busy = writes.pending;
  const fieldError = (submitted ? validateName(name, kind.ns) : undefined) ?? settled.fieldError;
  const focusInvalid = useFocusFirstInvalid(formId);

  async function send(): Promise<NameWriteOutcome> {
    const clean = normalizeName(name);
    if (!renaming) return writes.create(clean);
    if (!row) return { kind: "gone" };
    return writes.rename({
      id: row.id,
      name: clean,
      expectedUpdatedAt: expected ?? row.updatedAt,
    });
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (busy || blocked) return;
    setSubmitted(true);
    if (validateName(name, kind.ns)) {
      focusInvalid();
      return;
    }
    await submit(send, (next) => {
      if (next.fieldError) focusInvalid();
    });
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={busy}
      onClose={p.onClose}
      title={t(key(renaming ? "renameTitle" : "createTitle"))}
      productName={row?.name}
      initialFocus="input"
      formId={formId}
      submitLabel={t(key(renaming ? "saveRename" : "saveCreate"))}
      submitDisabled={blocked}
    >
      <Refusals c={c} kind={kind} settled={settled} current={row?.name} />
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        <Field
          label={t(key("name"))}
          hint={t(key("nameHint"), { max: NAME_MAX })}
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

/**
 * RTV-165 confirm a retire. The server refuses while a live product or a running or draft offer
 * names the category; the sheet then says so and links to its products.
 */
function RetireForm(p: Readonly<FormProps & { row?: NameRow }>): React.JSX.Element {
  const { c, kind, row } = p;
  const { t, key, formId, writes } = useSheet(p);
  const { form, settled, expected, blocked, submit } = useNameSubmit(p, writes.pending);
  const [opened] = useState(row);
  const shown = row ?? opened;

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    const retire = writes.retire;
    if (!retire || !shown) return;
    void submit(() => retire({ id: shown.id, expectedUpdatedAt: expected ?? shown.updatedAt }));
  }

  return (
    <FormSheet
      c={c}
      form={form}
      dirty={false}
      busy={writes.pending}
      onClose={p.onClose}
      title={t(key("retireTitle"))}
      productName={shown?.name}
      initialFocus="[data-sheet-cancel]"
      formId={formId}
      submitLabel={t(key("saveRetire"))}
      submitDisabled={blocked || settled.inUse === true}
      submitVariant="danger"
    >
      <Refusals c={c} kind={kind} settled={settled} current={row?.name} />
      {settled.inUse && shown ? (
        <div className="d-linebanner d-linebanner--warn" role="alert">
          <Ic name="alert" size="sm" />
          <span className="sp">
            {t(key("inUse"))}{" "}
            <Link className="d-prod-rowlink" to={kind.productsPath(shown.id)}>
              {t(key("inUseProducts"))}
            </Link>
          </span>
        </div>
      ) : null}
      <form id={formId} onSubmit={onSubmit} noValidate>
        <p>{t(key("retireBody"))}</p>
      </form>
    </FormSheet>
  );
}

/** A rename or retire sheet without its row: the list loads, failed, or does not hold the id. */
function Unopened({
  c,
  kind,
  loading,
  failed,
  retry,
}: Readonly<{
  c: ProductsCopy;
  kind: NameKind;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}>) {
  const t = useT();
  const words = kind.words(c);
  if (loading) return <Loading c={c} height={120} />;
  if (failed) {
    return (
      <Message
        title={t(`${kind.ns}.list.loadFailed` as MessageKey)}
        body={words.loadFailedBody}
        alert
      >
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {c.retry}
        </button>
      </Message>
    );
  }
  return <Message title={c.notAvailableTitle} body={words.notAvailableBody} />;
}

/** Add one (`?panel=<prefix>-new`). */
export function CreateNameSheet(p: Readonly<FormProps>): React.JSX.Element {
  return <NameForm {...p} renaming={false} />;
}

/**
 * Rename or retire one. `row` is the list's current row: undefined while the list loads, and for an
 * id the list does not hold (a deep link to a row that is gone or never was), which says "not
 * available" without a request of its own.
 */
export function RowNameSheet(
  p: Readonly<
    FormProps & {
      action: "rename" | "retire";
      row: NameRow | undefined;
      loading: boolean;
      /** The list could not be read: said so, with a retry, never "not available". */
      failed: boolean;
      retry: () => void;
    }
  >,
): React.JSX.Element {
  const { c, kind, action } = p;
  const t = useT();
  // Once the row has been shown the form stays (a stale or gone answer is said inside it); before
  // that, a list still loading waits, and an id the loaded list does not hold is not available.
  const [opened, setOpened] = useState(p.row !== undefined);
  if (!opened && p.row !== undefined) setOpened(true);
  if (opened || p.row !== undefined) {
    return action === "retire" ? <RetireForm {...p} /> : <NameForm {...p} renaming />;
  }
  const title = `${kind.ns}.form.${action === "retire" ? "retireTitle" : "renameTitle"}`;
  return (
    <Sheet
      title={t(title as MessageKey)}
      closeLabel={c.close}
      onClose={p.onClose}
      footer={<Button onClick={p.onClose}>{c.close}</Button>}
    >
      <Unopened c={c} kind={kind} loading={p.loading} failed={p.failed} retry={p.retry} />
    </Sheet>
  );
}
