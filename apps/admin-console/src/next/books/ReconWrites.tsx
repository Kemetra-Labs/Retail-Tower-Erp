import { type T, useT } from "@/i18n";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import type { RepairProductMappingRequest } from "@/lib/product-reconciliation-queries";
import {
  type OutcomeView,
  type RefusedOutcome,
  type RepairKind,
  type RepairOutcome,
  type RepairTarget,
  type TriggerOutcome,
  itemRefOf,
  mappingRepairRequest,
  refusalView,
  repairOutcomeView,
  runStatusView,
  suggestConfirmRequest,
  viewStatusView,
} from "@/lib/productReconLogic";
import {
  type ReconScope,
  productReconKeys,
  useRepair,
  useTriggerRun,
} from "@/lib/useProductReconciliation";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Mono } from "../panel/Mono";
import { Sheet } from "../panel/Sheet";
import { usePanel } from "../panel/usePanel";
import { RefField } from "./LinkSheets";
import {
  SheetForm,
  type Shown,
  WriteDialog,
  WriteSheetFooter,
  useFocusHeadingWhenLost,
  useFocusSheetClose,
} from "./Writes";
import type { BooksCopy } from "./copy";

/**
 * RT-1791 (Books W3) the Reconcile writes on the classic hooks (`lib/useProductReconciliation`,
 * RT-733): start a run, and repair a product's mapping (`suggest_confirm` with a typed ERPNext item
 * reference, `confirm` and `re_point` with the mapping id and version the row was read with). Each
 * confirmed click mints its own Idempotency-Key and is never retried by the console, so a key is
 * never replayed. A recorded outcome, a 409, a 404 and an answer that may have applied are final:
 * the dialog or Sheet then offers only Close. A 409 or a recorded repair re-reads the surface (the
 * hook); a started run re-reads the history. Outcomes are shown as received; one this build does not
 * know is named unknown.
 */

type Answer = TriggerOutcome | RepairOutcome;

/** One keyed write as a view holds it: a new key per send, the last answer kept until the next ask. */
export interface ReconWrite<V, O extends Answer> {
  pending: boolean;
  outcome: O | undefined;
  /** A send is in flight now (set before React re-renders, unlike `pending`). */
  busy: () => boolean;
  send: (vars: V) => Promise<O | RefusedOutcome | undefined>;
  reset: () => void;
}

function useKeyedOnce<V, O extends Answer>(mutation: {
  isPending: boolean;
  mutateAsync: (v: V) => Promise<O | RefusedOutcome>;
  reset: () => void;
}): ReconWrite<(key: string) => V, O> {
  const [outcome, setOutcome] = useState<O | undefined>();
  // Set at once: two clicks before React re-renders send one request.
  const inFlight = useRef(false);
  return {
    pending: mutation.isPending,
    outcome,
    busy: () => inFlight.current,
    send: async (build) => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      setOutcome(undefined);
      try {
        const o = await mutation.mutateAsync(build(newIdempotencyKey()));
        setOutcome(o as O);
        return o;
      } finally {
        inFlight.current = false;
      }
    },
    reset: () => {
      setOutcome(undefined);
      mutation.reset();
    },
  };
}

export function useStartRun(scope: ReconScope) {
  return useKeyedOnce<string, TriggerOutcome>(useTriggerRun(scope));
}

type RepairWrite = ReconWrite<
  (key: string) => { request: RepairProductMappingRequest; idempotencyKey: string },
  RepairOutcome
>;

function useRepairWrite(scope: ReconScope): RepairWrite {
  const qc = useQueryClient();
  const write = useKeyedOnce(useRepair(scope));
  return {
    ...write,
    send: async (build) => {
      const o = await write.send(build);
      // The repair may have been recorded: read the lists again (the hook does so only for a
      // recorded answer or a 409), so the row shows what the server has now.
      if (o?.kind === "refused" && o.refusal === "error") {
        void qc.invalidateQueries({ queryKey: productReconKeys.all(scope.tenantId) });
      }
      return o;
    },
  };
}

/** Answers after which nothing may be sent again from the same dialog or Sheet. */
const FINAL_REFUSALS = new Set(["conflict", "not-found", "error"]);

function isFinalAnswer(outcome: Answer | undefined): boolean {
  if (outcome === undefined) return false;
  return outcome.kind !== "refused" || FINAL_REFUSALS.has(outcome.refusal);
}

const TONES: Record<OutcomeView["variant"], Shown["tone"]> = {
  success: "ok",
  info: "ok",
  warning: "warn",
  danger: "crit",
};

function refusedShown(t: T, o: RefusedOutcome, unconfirmed: string, version?: number): Shown {
  if (o.refusal === "error") return { tone: "warn", text: unconfirmed, requestId: o.requestId };
  if (o.refusal === "conflict" && version !== undefined) {
    return {
      tone: "warn",
      text: t("productRecon.refusal.staleVersion", { version }),
      requestId: o.requestId,
    };
  }
  const view = refusalView(o.refusal);
  return { tone: TONES[view.variant], text: t(view.messageKey), requestId: o.requestId };
}

/** The view `repairOutcomeView` gives an outcome it does not know, taken from it, not copied. */
const UNKNOWN_OUTCOME_KEY = repairOutcomeView("").messageKey;

function runShown(c: BooksCopy, t: T, o: TriggerOutcome | undefined): Shown | undefined {
  if (o === undefined) return undefined;
  if (o.kind === "refused") return refusedShown(t, o, c.reconUnconfirmed);
  return {
    tone: "ok",
    text: t("productRecon.trigger.started", {
      status: t(runStatusView(o.run.status).labelKey),
      view: t(viewStatusView(o.run.erpnextViewStatus).labelKey),
    }),
  };
}

function repairShown(
  c: BooksCopy,
  t: T,
  o: RepairOutcome | undefined,
  kind: RepairKind,
  version?: number,
): Shown | undefined {
  if (o === undefined) return undefined;
  if (o.kind === "refused") return refusedShown(t, o, c.repairUnconfirmed, version);
  // The kind the server recorded, as received; the asked kind only when it sent none.
  const view = repairOutcomeView(o.repair.outcome, o.repair.repairKind ?? kind);
  const text = t(view.messageKey);
  // An outcome this build does not know is named unknown, with the value as received.
  const unknown = view.messageKey === UNKNOWN_OUTCOME_KEY;
  return { tone: TONES[view.variant], text: unknown ? `${text} (${o.repair.outcome})` : text };
}

/** Start a run: a dialog that says it reads ERPNext Items for the whole tenant and changes nothing. */
export function StartRunDialog({
  c,
  write,
  onClose,
}: Readonly<{
  c: BooksCopy;
  write: ReturnType<typeof useStartRun>;
  onClose: () => void;
}>): React.JSX.Element {
  const t = useT();
  return (
    <WriteDialog
      c={c}
      words={{
        title: t("productRecon.trigger.confirmLabel"),
        confirm: t("productRecon.trigger.confirm"),
        cancel: t("common.cancel"),
      }}
      pending={write.pending}
      shown={runShown(c, t, write.outcome)}
      again={false}
      finished={isFinalAnswer(write.outcome)}
      onConfirm={() => void write.send((key) => key)}
      onClose={onClose}
    >
      <p>{t("productRecon.trigger.confirmPrompt")}</p>
      <p>{c.runReadsOnly}</p>
    </WriteDialog>
  );
}

/** `confirm` / `re_point` of the mapping the row was read with: names it and its version. */
function MappingRepairDialog({
  c,
  target,
  write,
  onClose,
}: Readonly<{
  c: BooksCopy;
  target: RepairTarget;
  write: RepairWrite;
  onClose: () => void;
}>): React.JSX.Element {
  const t = useT();
  const repoint = target.repairKind === "re_point";
  const request = mappingRepairRequest(target);
  const version = target.mapping?.version;
  return (
    <WriteDialog
      c={c}
      words={{
        title: t(
          repoint
            ? "productRecon.repair.mapping.repointLabel"
            : "productRecon.repair.mapping.confirmLabel",
        ),
        confirm: t(
          repoint ? "productRecon.repair.mapping.repoint" : "productRecon.repair.mapping.confirm",
        ),
        cancel: t("common.cancel"),
      }}
      pending={write.pending}
      shown={repairShown(c, t, write.outcome, target.repairKind, version)}
      again={false}
      finished={request === null || isFinalAnswer(write.outcome)}
      onConfirm={() => {
        if (request) void write.send((idempotencyKey) => ({ request, idempotencyKey }));
      }}
      onClose={onClose}
    >
      <p>
        {t.rich(
          repoint
            ? "productRecon.repair.mapping.repointPrompt"
            : "productRecon.repair.mapping.confirmPrompt",
          {
            product: <Mono value={target.tenantProductId} />,
            ref: <Mono value={target.erpnextItemRef ?? t("productRecon.none")} />,
            mapping: <Mono value={target.mapping?.mappingId ?? ""} />,
            version: <Mono value={String(version)} />,
          },
        )}
      </p>
      <p>{c.wholeTenant}</p>
      <p>{c.confirmUndo}</p>
    </WriteDialog>
  );
}

const LINK_PRODUCT = "link-product";

/**
 * `suggest_confirm` at `?panel=link-product`: the operator types the ERPNext item reference (1 to
 * 180 characters, trimmed) and the product is mapped and confirmed in one write. What was typed is
 * kept by the view; after a recorded outcome only Close remains.
 */
function LinkProductSheet({
  c,
  target,
  write,
  draft,
  setDraft,
  onWrite,
  onClose,
}: Readonly<{
  c: BooksCopy;
  target: RepairTarget;
  write: RepairWrite;
  draft: string;
  setDraft: (v: string) => void;
  /** The write started or settled: the panel is held while it is in flight. */
  onWrite: (busy: boolean) => void;
  onClose: () => void;
}>): React.JSX.Element {
  const t = useT();
  const formId = useId();
  const [tried, setTried] = useState(false);
  const finished = isFinalAnswer(write.outcome);
  useFocusSheetClose(finished);
  const close = () => {
    if (!write.pending) onClose();
  };
  const invalid = tried && itemRefOf(draft) === null;
  async function onSubmit(e: React.FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setTried(true);
    // A second click before React re-renders: the first send holds the panel; do not release it.
    if (write.busy()) return;
    const ref = itemRefOf(draft);
    if (ref === null) {
      document.getElementById(formId)?.querySelector<HTMLElement>("input")?.focus();
      return;
    }
    onWrite(true);
    try {
      const o = await write.send((idempotencyKey) => ({
        request: suggestConfirmRequest(target, ref),
        idempotencyKey,
      }));
      if (o?.kind === "recorded") setDraft("");
    } finally {
      onWrite(false);
    }
  }
  return (
    <Sheet
      title={t("productRecon.repair.title")}
      closeLabel={c.close}
      initialFocus="input"
      onClose={close}
      footer={
        <WriteSheetFooter
          c={c}
          finished={finished}
          pending={write.pending}
          formId={formId}
          cancel={t("common.cancel")}
          submit={t("productRecon.repair.confirm")}
          onCancel={close}
          onClose={onClose}
        />
      }
    >
      <p>
        {t.rich("productRecon.repair.product", {
          product: <Mono value={target.tenantProductId} />,
        })}
      </p>
      <p>{c.wholeTenant}</p>
      <p>{c.confirmUndo}</p>
      <SheetForm
        shown={repairShown(c, t, write.outcome, "suggest_confirm")}
        finished={finished}
        formId={formId}
        onSubmit={onSubmit}
      >
        <RefField
          label={t("productRecon.repair.ref")}
          hint={t("productRecon.repair.refHint")}
          value={draft}
          missing={false}
          error={invalid ? t("productRecon.repair.refInvalid") : undefined}
          disabled={write.pending}
          onChange={setDraft}
        />
      </SheetForm>
    </Sheet>
  );
}

/**
 * The repairs of one list (the backlog, a run's results): the write is held here, above its dialog
 * and Sheet, so an answer outlives them. `open` starts a new ask for a row's target; the opener's
 * id takes focus back, or the list heading when the row has gone (repaired).
 */
export function useRepairHost(
  c: BooksCopy,
  scope: ReconScope,
  heading: string,
): { open: (target: RepairTarget, opener: string) => void; node: React.JSX.Element } {
  const write = useRepairWrite(scope);
  const [ask, setAsk] = useState<{ target: RepairTarget; opener: string } | null>(null);
  const [asking, setAsking] = useState(false);
  // The Sheet was opened by this page's own button and not closed since.
  const [sheetLive, setSheetLive] = useState(false);
  const [draft, setDraft] = useState("");
  // The target lives only in this page's memory: a reloaded, pasted or Forward-restored
  // `?panel=link-product` has nothing to show, so it never gets its own history entry.
  const panel = usePanel(
    { [LINK_PRODUCT]: { opener: ask?.opener ?? heading, fallback: heading } },
    () => false,
  );
  useFocusHeadingWhenLost(asking, heading);
  const onSheet = panel.panel === LINK_PRODUCT;
  const wasOnSheet = useRef(onSheet);
  useEffect(() => {
    if (onSheet && !sheetLive) panel.close();
    // The Sheet went (Close, Back): its answer is not shown again by a later Forward.
    if (wasOnSheet.current && !onSheet && !write.busy()) {
      setSheetLive(false);
      write.reset();
    }
    wasOnSheet.current = onSheet;
  });
  const open = (target: RepairTarget, opener: string) => {
    if (write.busy()) return;
    write.reset();
    if (target.tenantProductId !== ask?.target.tenantProductId) setDraft("");
    setAsk({ target, opener });
    if (target.repairKind === "suggest_confirm") {
      setSheetLive(true);
      panel.open(LINK_PRODUCT);
    } else setAsking(true);
  };
  const node = (
    <>
      {asking && ask ? (
        <MappingRepairDialog
          c={c}
          target={ask.target}
          write={write}
          onClose={() => setAsking(false)}
        />
      ) : null}
      {onSheet && sheetLive && ask?.target.repairKind === "suggest_confirm" ? (
        <LinkProductSheet
          c={c}
          target={ask.target}
          write={write}
          draft={draft}
          setDraft={setDraft}
          onWrite={(busy) => panel.hold(LINK_PRODUCT, busy ? "busy" : "failed")}
          onClose={panel.close}
        />
      ) : null}
    </>
  );
  return { open, node };
}
