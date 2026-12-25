import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { useLocale, useT } from "@/i18n";
import type { ItemSetup as Setup } from "@/lib/item-setup-queries";
import { SETUP_STATUSES } from "@/lib/itemSetupLogic";
import type { RecordView } from "@/lib/useErpMappings";
import { useApproveItemCreation, useItemSetup, useSetItemSetupMode } from "@/lib/useItemSetup";
import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import type { SetParams } from "../panel/useSetParams";
import { dateTimeYearLabel, fmtInt } from "../today/format";
import { Button, Pill, type PillKind } from "../ui";
import { SetupProducts } from "./ItemSetupProducts";
import { isFinal, linkShown, useLinkWrite } from "./LinkWrites";
import { WriteDialog, useFocusHeadingWhenLost } from "./Writes";
import type { BooksCopy } from "./copy";
import { BooksPanel, FailureBlock, Loading } from "./parts";
import { type SetupCopy, useSetupCopy } from "./setupCopy";

/**
 * RTV-147 Books › Item setup: which products have their ERPNext Item, and what a person must settle
 * for the rest. The setting is off, check only or create. An owner or tenant admin moves between
 * off and check; only a platform admin, inside the organization, approves creating, and going back
 * to check withdraws that. Each change asks first and says what it does in ERPNext. Tenant-wide, so
 * a member limited to some stores is not offered the view (the server's own 404).
 */

const SETTING_H = "d-books-setup-h";

type Ask = "check" | "off" | "approve";

const MODE_PILL: Readonly<Record<Setup["mode"], PillKind>> = {
  off: "unknown",
  check: "info",
  create: "ok",
};

function LastAnswer({ s, last }: Readonly<{ s: SetupCopy; last: Setup["lastReport"] }>) {
  const locale = useLocale();
  if (last === null) return <span className="d-muted">{s.noAnswer}</span>;
  return <span className="d-tnum">{dateTimeYearLabel(last.at, locale)}</span>;
}

/** What the last answer means when it was not a full one. */
function answerProblem(s: SetupCopy, setup: Setup): string | null {
  if (setup.mode === "off" || setup.lastReport?.outcome !== "failed") return null;
  return setup.lastReport.failureCode === "not_ready" ? s.notReady : s.readFailed;
}

/** The changes this person may ask for now, with the main one first. */
function asksOf(setup: Setup, platformAdmin: boolean): Ask[] {
  if (setup.mode === "off") return ["check"];
  if (setup.mode === "create") return ["check", "off"];
  return platformAdmin && setup.lastReport !== null ? ["approve", "off"] : ["off"];
}

/** Who can start creating, while the setting only checks. */
function approvalNote(s: SetupCopy, setup: Setup, platformAdmin: boolean): string | null {
  if (setup.mode !== "check") return null;
  if (!platformAdmin) return s.needsApproval;
  return setup.lastReport === null ? s.approveAfterAnswer : null;
}

function askLabel(s: SetupCopy, ask: Ask, mode: Setup["mode"]): string {
  if (ask === "approve") return s.approve;
  if (ask === "off") return s.turnOff;
  return mode === "create" ? s.backToCheck : s.startCheck;
}

function ModeDialog({
  c,
  s,
  ask,
  mode,
  writes,
  onClose,
}: Readonly<{
  c: BooksCopy;
  s: SetupCopy;
  ask: Ask;
  /** The setting when the person asked: the words stay the same after the answer. */
  mode: Setup["mode"];
  writes: ReturnType<typeof useModeWrites>;
  onClose: () => void;
}>) {
  const t = useT();
  const { pending, write, send } = writes.of(ask);
  return (
    <WriteDialog
      c={c}
      words={{
        title: s.askTitle[ask],
        confirm: askLabel(s, ask, mode),
        cancel: t("common.cancel"),
      }}
      pending={pending}
      shown={linkShown(c, t, write, s.done[ask])}
      again={false}
      finished={isFinal(write.outcome)}
      onConfirm={send}
      onClose={onClose}
    >
      <p>{s.askBody[ask]}</p>
      {mode === "create" ? <p>{s.mayFinish}</p> : null}
      <p>{c.wholeTenant}</p>
    </WriteDialog>
  );
}

function useModeWrites(tenantId: string) {
  const mode = useLinkWrite("setSetupMode", useSetItemSetupMode(tenantId));
  const approve = useLinkWrite("approveCreation", useApproveItemCreation(tenantId));
  return {
    of: (ask: Ask) =>
      ask === "approve"
        ? { pending: approve.pending, write: approve, send: () => void approve.send("create") }
        : { pending: mode.pending, write: mode, send: () => void mode.send(ask) },
    reset: () => {
      mode.reset();
      approve.reset();
    },
  };
}

function Setting({
  c,
  s,
  setup,
  tenantId,
}: Readonly<{ c: BooksCopy; s: SetupCopy; setup: Setup; tenantId: string }>) {
  const locale = useLocale();
  const { context } = useActiveContextValue();
  const platformAdmin = context?.user?.is_platform_admin === true;
  const writes = useModeWrites(tenantId);
  const [asked, setAsked] = useState<{ ask: Ask; mode: Setup["mode"] } | null>(null);
  useFocusHeadingWhenLost(asked !== null, SETTING_H);
  const problem = answerProblem(s, setup);
  const approval = approvalNote(s, setup, platformAdmin);
  return (
    <>
      <dl className="d-kv">
        <dt>{s.modeLabel}</dt>
        <dd>
          <Pill kind={MODE_PILL[setup.mode] ?? "unknown"}>
            {s.mode[setup.mode] ?? s.unknownValue}
          </Pill>
        </dd>
        <dt>{s.lastAnswer}</dt>
        <dd>
          <LastAnswer s={s} last={setup.lastReport} />
        </dd>
        {setup.creationApprovedAt ? (
          <>
            <dt>{s.approvedAt}</dt>
            <dd>
              <span className="d-tnum">{dateTimeYearLabel(setup.creationApprovedAt, locale)}</span>
            </dd>
          </>
        ) : null}
      </dl>
      <p className="d-books-lead">{s.modeBody[setup.mode]}</p>
      {problem ? <p className="d-books-lead d-books-err">{problem}</p> : null}
      {approval ? <p className="d-muted d-books-lead">{approval}</p> : null}
      <div className="d-books-actrow">
        {asksOf(setup, platformAdmin).map((ask, i) => (
          <Button
            key={ask}
            size="sm"
            variant={i === 0 && ask !== "off" ? "primary" : "secondary"}
            onClick={() => {
              writes.reset();
              setAsked({ ask, mode: setup.mode });
            }}
          >
            {askLabel(s, ask, setup.mode)}
          </Button>
        ))}
      </div>
      {asked ? (
        <ModeDialog c={c} s={s} {...asked} writes={writes} onClose={() => setAsked(null)} />
      ) : null}
    </>
  );
}

const COUNT_OF = {
  needs_decision: "needsDecision",
  suggested: "suggested",
  ready: "ready",
  waiting: "waiting",
  linked: "linked",
} as const satisfies Record<(typeof SETUP_STATUSES)[number], keyof Setup["counts"]>;

/** Where the products stand: each number opens its products in the list below. */
function Counts({ s, setup }: Readonly<{ s: SetupCopy; setup: Setup }>) {
  return (
    <ul className="d-books-tiles">
      {SETUP_STATUSES.map((status) => {
        const n = setup.counts[COUNT_OF[status]];
        return (
          <li key={status} className="d-books-tile">
            <h3 className="d-h3">{s.status[status]}</h3>
            <p className="d-tnum">
              {n > 0 ? (
                <Link
                  className="d-books-runlink"
                  to={{ search: `?status=${status}` }}
                  replace
                  aria-label={`${s.show(s.status[status])} (${fmtInt(n)})`}
                >
                  {fmtInt(n)}
                </Link>
              ) : (
                fmtInt(n)
              )}
            </p>
            <p className="d-muted">
              {status === "waiting" && setup.mode === "off" ? s.waitingOff : s.statusBody[status]}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

/** A panel over the setup read: loading, the failure, or what was read (kept when a re-read fails). */
function ReadPart({
  c,
  read,
  children,
}: Readonly<{ c: BooksCopy; read: RecordView<Setup>; children: (setup: Setup) => ReactNode }>) {
  if (read.isLoading) return <Loading c={c} />;
  const failure = read.failure ?? read.staleFailure;
  return (
    <>
      {failure ? <FailureBlock c={c} failure={failure} retry={read.retry} /> : null}
      {read.data ? children(read.data) : null}
    </>
  );
}

export function ItemSetup({
  c,
  tenantId,
  params,
  set,
}: Readonly<{
  c: BooksCopy;
  tenantId: string;
  params: URLSearchParams;
  set: SetParams;
}>): React.JSX.Element {
  const s = useSetupCopy();
  const read = useItemSetup(tenantId);
  return (
    <div className="d-stack">
      <p className="d-muted d-books-lead">{c.tenantWide}</p>
      <BooksPanel id={SETTING_H} title={s.settingTitle} note={s.settingNote}>
        <ReadPart c={c} read={read}>
          {(setup) => <Setting c={c} s={s} setup={setup} tenantId={tenantId} />}
        </ReadPart>
      </BooksPanel>
      {read.data ? (
        <BooksPanel id="d-books-setup-n-h" title={s.countsTitle}>
          <Counts s={s} setup={read.data} />
        </BooksPanel>
      ) : null}
      <SetupProducts c={c} s={s} tenantId={tenantId} setup={read.data} params={params} set={set} />
    </div>
  );
}
