import { type MessageKey, useT } from "@/i18n";
import { type Supplier, getSupplier } from "@/lib/purchasing-queries";
import {
  type SupplierDraft,
  type SupplierField,
  buildSupplier,
  supplierDraftOf,
} from "@/lib/purchasingLogic";
import { ReadFailure, type WriteState, purchasingKeys } from "@/lib/usePurchasing";
import { useIsFetching, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Sheet } from "../panel/Sheet";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { Button, Check, Note } from "../ui";
import { TextField, WriteBanner } from "./PurchasingForm";
import { useCountsCopy } from "./countsCopy";

/**
 * RT-1760 (W6b) add a supplier or edit one, on the classic keyed supplier commands (RT-1693), for
 * owners and tenant admins (`canManagePurchasing`). The checks are the classic `buildSupplier`. An
 * edit reads the supplier itself (GET, so a deep link works and its `version` is current) and sends
 * the version it read: when someone changed the supplier meanwhile (409 `version_conflict`), the
 * supplier is read again, its current values are shown, what was typed is kept, and only the
 * person's next Save sends it, against the newer version. Nothing is retried on its own; a resend
 * after an unclear answer replays the same key (the page holds the write per supplier).
 */

const CONFLICT: MessageKey = "purchasing.errors.version_conflict";

interface Values extends SupplierDraft {
  active: boolean;
  /** Editing: the version these values were typed against (kept in the draft across Back). */
  version?: number;
}

function valuesOf(s: Supplier | undefined): Values {
  return { ...supplierDraftOf(s), active: s?.active ?? true, version: s?.version };
}

/**
 * After a conflict, the values to keep editing: each field the person changed stays as typed, every
 * other field takes the supplier's current value, and the version becomes the current one. So the
 * next Save never puts back what someone else changed in a field this person did not touch.
 */
function rebase(values: Values, initial: Values, current: Values): Values {
  const next = { ...current };
  for (const k of Object.keys(values) as (keyof Values)[]) {
    if (k !== "version" && values[k] !== initial[k]) Object.assign(next, { [k]: values[k] });
  }
  return next;
}

/** What a draft keeps across Back: the values typed, and the supplier as it was when typing began. */
interface Draft {
  values: Values;
  base: Values;
}

const sameValues = (a: Values, b: Values) =>
  (Object.keys(a) as (keyof Values)[]).every((k) => a[k] === b[k]);

type SupplierWrite = Pick<WriteState<Supplier>, "pending" | "banner" | "submit">;

interface SheetProps {
  draft: DraftRef;
  panel: string;
  write: SupplierWrite;
  onClose: () => void;
  onDone: () => void;
}

const supplierKey = (tenantId: string, supplierId: string) =>
  purchasingKeys.list(tenantId, "supplier", supplierId);

/** One supplier, read for its edit (never retried on its own: the sheet offers Try again). */
function useSupplier(tenantId: string, supplierId: string) {
  return useQuery({
    queryKey: supplierKey(tenantId, supplierId),
    retry: false,
    // Each open reads the supplier itself: an edit starts from its current version. Offline, the read
    // fails at once (said, with Try again) instead of waiting unseen.
    refetchOnMount: "always",
    networkMode: "always",
    queryFn: async () => {
      const res = await getSupplier(supplierId);
      if (res.status === 404 || res.status === 403) throw new ReadFailure({ kind: "notAvailable" });
      if (res.status >= 400 || !res.data) throw new ReadFailure({ kind: "generic" });
      return res.data;
    },
  });
}

/** The values the supplier has now, after a conflict: its name, terms and state. */
function CurrentLine({ supplier }: Readonly<{ supplier: Supplier }>): React.JSX.Element {
  const t = useT();
  return (
    <p className="d-muted" data-testid="supplier-current">
      {t("purchasing.v.supplierCurrent", {
        name: supplier.name,
        terms: supplier.defaultPaymentTermsDays ?? t("purchasing.v.termsNone"),
        state: t(supplier.active ? "purchasing.suppliers.active" : "purchasing.suppliers.inactive"),
      })}
    </p>
  );
}

const FIELDS: readonly [SupplierField, MessageKey, "ltr" | "auto", boolean][] = [
  ["name", "purchasing.field.supplierName", "auto", true],
  ["taxRegistrationNumber", "purchasing.field.trn", "ltr", false],
  ["phone", "purchasing.field.phone", "ltr", false],
  ["defaultPaymentTermsDays", "purchasing.field.terms", "ltr", false],
  ["note", "purchasing.field.note", "auto", false],
];

/**
 * The form behind both sheets. Editing, `supplier` is the supplier as read now (it follows a re-read
 * after a conflict); `expected` is the version the next Save sends.
 */
function SupplierForm({
  draft,
  panel,
  write,
  onClose,
  onDone,
  supplier,
  rereading,
  rereadFailed,
  reread,
  onReread,
}: Readonly<
  SheetProps & {
    supplier?: Supplier;
    rereading?: boolean;
    rereadFailed?: boolean;
    /** A successful read came after the conflict: only then do the values move onto it. */
    reread?: boolean;
    onReread?: () => void;
  }
>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const formId = useId();
  const form = useDraftForm<Draft>(draft, panel);
  const focusInvalid = useFocusFirstInvalid(formId);
  // A restored draft brings its own starting point, so a later rebase tells typed fields from
  // untouched ones against what the person saw, not against a newer read.
  const [initial, setInitial] = useState(() => form.restored?.base ?? valuesOf(supplier));
  const [values, setValues] = useState<Values>(() => form.restored?.values ?? initial);
  const [errors, setErrors] = useState<Partial<Record<SupplierField, MessageKey>>>({});
  const running = useRef(false);
  const dirty = !sameValues(values, initial);
  form.sync({ values, base: initial }, dirty);
  const conflict = write.banner?.messageKey === CONFLICT;
  const expected = values.version;
  // The version moves only after a conflict, once the supplier was read again: a background re-read
  // never moves it (that would overwrite someone else's change unseen).
  if (conflict && reread && !rereading && supplier && supplier.version !== expected) {
    const current = valuesOf(supplier);
    setValues(rebase(values, initial, current));
    setInitial(current);
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (write.pending || running.current || (conflict && rereading)) return;
    const built = buildSupplier(values);
    if (!built.ok) {
      setErrors(built.errors);
      focusInvalid();
      return;
    }
    setErrors({});
    const body =
      expected === undefined
        ? built.body
        : {
            ...built.body,
            // Sent when changed, so clearing a note clears it (an absent note is kept).
            ...(values.note !== initial.note ? { note: values.note.trim() } : {}),
            active: values.active,
            version: expected,
          };
    running.current = true;
    await form.track(
      async () => {
        const saved = await write.submit(body);
        if (!saved) return false;
        form.settle();
        onDone();
        return true;
      },
      () => undefined,
    );
    running.current = false;
  }

  const editing = expected !== undefined;
  return (
    <FormSheet
      c={c}
      form={form}
      dirty={dirty}
      busy={write.pending}
      onClose={onClose}
      title={t(editing ? "purchasing.suppliers.editTitle" : "purchasing.suppliers.addTitle")}
      productName={supplier?.name}
      initialFocus="input"
      formId={formId}
      submitLabel={
        write.banner?.variant === "warning"
          ? t("purchasing.v.sendAgain")
          : t(editing ? "purchasing.suppliers.save" : "purchasing.suppliers.add")
      }
      submitDisabled={conflict && rereading === true}
    >
      {conflict ? (
        <>
          <Note kind="warn">{t("purchasing.v.supplierChanged")}</Note>
          {rereadFailed ? (
            <>
              <Note kind="warn">{t("purchasing.v.supplierReadFailed")}</Note>
              <Button size="sm" onClick={onReread}>
                {t("purchasing.v.retry")}
              </Button>
            </>
          ) : supplier && !rereading ? (
            <CurrentLine supplier={supplier} />
          ) : null}
        </>
      ) : (
        <WriteBanner write={write} />
      )}
      <form id={formId} onSubmit={(e) => void onSubmit(e)} noValidate className="d-prod-editfields">
        {FIELDS.map(([name, label, dir, required]) => (
          <TextField
            key={name}
            label={t(label)}
            required={required}
            optionalLabel={required ? undefined : c.optional}
            error={errors[name] ? t(errors[name]) : undefined}
            dir={dir}
            value={values[name]}
            disabled={write.pending}
            onChange={(v) => {
              setValues((prev) => ({ ...prev, [name]: v }));
              if (errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }));
            }}
          />
        ))}
        {editing ? (
          <Check
            label={t("purchasing.field.active")}
            checked={values.active}
            disabled={write.pending}
            onChange={(e) => {
              const active = e.target.checked;
              setValues((prev) => ({ ...prev, active }));
            }}
          />
        ) : null}
      </form>
    </FormSheet>
  );
}

/** Add a supplier (`?panel=supplier-new`). */
export function CreateSupplierSheet(p: Readonly<SheetProps>): React.JSX.Element {
  return <SupplierForm {...p} />;
}

/**
 * Edit a supplier (`?panel=supplier-edit:<id>`): read first; a supplier that cannot be read says so
 * (not available, or failed with Try again) and offers no form.
 */
export function EditSupplierSheet(
  p: Readonly<SheetProps & { tenantId: string; supplierId: string }>,
): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const queryClient = useQueryClient();
  const read = useSupplier(p.tenantId, p.supplierId);
  const fetching = useIsFetching({ queryKey: supplierKey(p.tenantId, p.supplierId) }) > 0;
  const conflict = p.write.banner?.messageKey === CONFLICT;
  // When the conflict was told: the supplier counts as read again only by an answer after it.
  const [conflictAt, setConflictAt] = useState(0);
  useEffect(() => {
    if (!conflict) return;
    setConflictAt(Date.now());
    void queryClient.invalidateQueries({ queryKey: supplierKey(p.tenantId, p.supplierId) });
  }, [conflict, queryClient, p.tenantId, p.supplierId]);
  // Only a successful answer after the conflict counts as the supplier read again: a failed one
  // keeps the old data (TanStack), which is never shown as current.
  const reread = conflictAt > 0 && read.dataUpdatedAt >= conflictAt;
  const rereadFailed =
    conflict && conflictAt > 0 && !fetching && !reread && read.errorUpdatedAt >= conflictAt;
  const rereading = fetching || (conflict && !reread && !rereadFailed);
  // The form opens on a read made by this sheet (never on a cached one alone, which may be stale
  // or no longer readable); once shown it stays, and a conflict is said inside it.
  const fresh = read.isFetchedAfterMount && read.isSuccess && !fetching;
  const [opened, setOpened] = useState(false);
  if (!opened && fresh) setOpened(true);
  if (opened) {
    return (
      <SupplierForm
        {...p}
        supplier={read.data}
        rereading={rereading}
        rereadFailed={rereadFailed}
        reread={reread}
        onReread={() => void read.refetch()}
      />
    );
  }
  const failure = read.error instanceof ReadFailure ? read.error.detail.kind : "generic";
  return (
    <Sheet
      title={t("purchasing.suppliers.editTitle")}
      closeLabel={c.close}
      onClose={p.onClose}
      footer={<Button onClick={p.onClose}>{c.close}</Button>}
    >
      {read.isPending || read.isSuccess ? (
        <output className="d-muted">{t("purchasing.v.loading")}</output>
      ) : failure === "notAvailable" ? (
        <Note kind="info">{t("purchasing.v.supplierUnavailable")}</Note>
      ) : (
        <>
          <Note kind="warn">{t("purchasing.v.supplierReadFailed")}</Note>
          <Button size="sm" onClick={() => void read.refetch()}>
            {t("purchasing.v.retry")}
          </Button>
        </>
      )}
    </Sheet>
  );
}
