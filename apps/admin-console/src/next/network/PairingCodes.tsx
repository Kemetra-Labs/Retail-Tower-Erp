import { canSeeSystemDetail } from "@/context/effectiveRole";
import { type MessageKey, useT } from "@/i18n";
import type { PairingCodeSummary } from "@/lib/device-queries";
import { type CancelFlow, type CancelResult, useCancelFlow } from "@/lib/useCancelFlow";
import { useDeviceScope } from "@/lib/useDevices";
import { usePairingCodes } from "@/lib/usePairingCodes";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { WriteNoticeLine } from "../panel/WriteNotice";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { Panel } from "../today/parts";
import { Button, ConfirmDialog } from "../ui";
import { IssueSheet } from "./PairingSheets";
import type { NetworkCopy } from "./copy";
import { DeviceReadFailure, PagedFoot, When } from "./deviceParts";
import { type Directory, useDirectory } from "./directory";
import { devicePath } from "./logic";
import { type IssuePrefill, PAIRING_ISSUE, PAIRING_OPENERS } from "./pairingWriteLogic";
import { Loading } from "./parts";
import "../products/products.css";
import "./network.css";

/**
 * RT-1794 (N2) the Pairing codes view (RT-1747 section 3.1): the classic list of live pending codes
 * (`GET /devices/pairing-codes`, newest first, keyset; the answer never carries a code or its hash).
 * RT-1798 (N5a) adds the writes, on the classic commands: issue a plain code (`?panel=pairing-issue`)
 * and cancel a pending one after a confirm that names it and its store. A plain code can also be
 * cancelled and issued again: only a cancel the server confirmed opens the sheet, with the store
 * and label filled in (never the receipt details, which the list does not carry).
 */

const KIND_KEYS: Record<string, MessageKey> = {
  pair: "devices.codes.kind.pair",
  replace: "devices.codes.kind.replace",
  move: "devices.codes.kind.move",
};

const COLUMNS: ReadonlyArray<readonly [MessageKey, string | undefined]> = [
  ["devices.codes.col.terminal", undefined],
  ["devices.codes.col.kind", undefined],
  ["devices.codes.col.store", undefined],
  ["devices.codes.col.replaces", "d-hide-sm"],
  ["devices.codes.col.expires", undefined],
  ["devices.codes.col.actions", undefined],
];

function Replaces({ code, system }: Readonly<{ code: PairingCodeSummary; system: boolean }>) {
  const t = useT();
  if (code.replacesDeviceId) {
    return (
      <Link to={devicePath(code.replacesDeviceId)}>
        {system ? <bdi dir="ltr">{code.replacesDeviceId}</bdi> : t("devices.history.openLinked")}
      </Link>
    );
  }
  // A replace or move whose device the caller can't see is not "none".
  return (
    <span className="d-muted">
      {t(code.kind === "pair" ? "devices.codes.replaces.none" : "devices.codes.replaces.outside")}
    </span>
  );
}

/** The confirm before a cancel: names the code and its store, and says it cannot be used after. */
function CancelConfirm({
  c,
  cancel,
  storeName,
}: Readonly<{ c: NetworkCopy; cancel: CancelFlow; storeName?: string }>) {
  const t = useT();
  const code = cancel.confirming;
  if (!code) return null;
  const label = <bdi dir="auto">{code.terminalLabel}</bdi>;
  return (
    <ConfirmDialog
      title={cancel.reissuing ? c.reissueTitle : c.cancelCodeTitle}
      body={
        <>
          <p>
            {t.rich(
              cancel.reissuing ? "devices.codes.reissueConfirm" : "devices.codes.cancelConfirm",
              { label },
            )}
          </p>
          <p className="d-muted">
            {c.codeStore}:{" "}
            {storeName ? <bdi dir="auto">{storeName}</bdi> : t("devices.list.unknownStore")}
          </p>
        </>
      }
      confirmLabel={t(cancel.reissuing ? "devices.codes.reissue" : "devices.codes.cancel")}
      cancelLabel={t("devices.codes.cancelKeep")}
      destructive
      busy={cancel.pending}
      cancelDisabled={cancel.pending}
      onConfirm={() => void cancel.confirm(code)}
      onCancel={cancel.keep}
    />
  );
}

/** What the last cancel answered: a success is a status line, a refusal an alert with its id. */
function CancelLine({ result }: Readonly<{ result?: CancelResult }>) {
  const t = useT();
  if (!result) return null;
  if (result.variant === "success") {
    return (
      <output className="d-linebanner d-net-act">
        <span className="sp">{t(result.key)}</span>
      </output>
    );
  }
  return (
    <WriteNoticeLine
      notice={{
        kind: "render",
        render: {
          kind: "banner",
          messageKey: result.key,
          requestId: result.requestId,
          variant: result.variant,
        },
      }}
    />
  );
}

function RowActions({ code, cancel }: Readonly<{ code: PairingCodeSummary; cancel: CancelFlow }>) {
  const t = useT();
  return (
    <div className="d-net-member-acts">
      <Button disabled={cancel.pending} onClick={() => cancel.ask(code)}>
        {t("devices.codes.cancel")}
      </Button>
      {code.kind === "pair" ? (
        <Button disabled={cancel.pending} onClick={() => cancel.ask(code, true)}>
          {t("devices.codes.reissue")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * After a cancel the row it was pressed in may be gone: focus lands on the view's heading. When the
 * refresh after it swaps the table for the empty state, that heading is replaced; focus follows it
 * only if it was lost (on the page body), never taken from where the person moved it, and only on
 * the first change of the list after that cancel (a later, unrelated read never moves focus).
 */
function useFocusHeadingAfter(
  result: CancelResult | undefined,
  handedOff: boolean,
  listKey: string,
): void {
  const armed = useRef(false);
  const seen = useRef(listKey);
  useEffect(() => {
    armed.current = Boolean(result) && !handedOff;
    if (armed.current) focusCodesHeading();
  }, [result, handedOff]);
  useEffect(() => {
    if (seen.current === listKey) return;
    seen.current = listKey;
    // The first change of the list after the cancel is its refresh, whether it emptied the list or
    // not; it disarms, so a later, unrelated read never moves focus.
    const armedNow = armed.current;
    armed.current = false;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (armedNow && lost) focusCodesHeading();
  }, [listKey]);
}

function focusCodesHeading(): void {
  const heading = document.getElementById("d-net-codes-h");
  heading?.setAttribute("tabindex", "-1");
  heading?.focus({ preventScroll: true });
}

function IssueButton({ onOpen }: Readonly<{ onOpen: () => void }>) {
  const t = useT();
  return (
    <Button id="d-net-issue" variant="primary" onClick={onOpen}>
      {t("devices.codes.issue")}
    </Button>
  );
}

/** The open issue sheet: by the URL, or kept while its code is on screen (Back asks first). */
function useIssuePanel() {
  const shows = (v: string) => v === PAIRING_ISSUE;
  const panel = usePanel(PAIRING_OPENERS, shows);
  const draft = usePanelDraft(panel, shows);
  const [prefill, setPrefill] = useState<IssuePrefill>();
  const [opening, setOpening] = useState(0);
  const [showing, setShowing] = useState(false);
  // A reissue opens after its cancel answers: read the sheet's state then, not when it was asked,
  // so an open sheet (a draft or a shown code) is never replaced.
  const live = useRef({ panel: panel.panel, showing });
  live.current = { panel: panel.panel, showing };
  const open = (next?: IssuePrefill) => {
    if (live.current.panel || live.current.showing) return;
    draft.current = null;
    setPrefill(next);
    setOpening((n) => n + 1);
    panel.open(PAIRING_ISSUE);
  };
  return { panel, draft, prefill, opening, showing, setShowing, open };
}

export function PairingCodes({ c }: Readonly<{ c: NetworkCopy }>) {
  const qc = useQueryClient();
  const scope = useDeviceScope();
  const list = usePairingCodes(scope);
  const dir = useDirectory(scope.tenantId);
  const system = canSeeSystemDetail(scope.role);
  const issue = useIssuePanel();
  const navigate = useNavigate();
  const cancel = useCancelFlow((code) =>
    issue.open({ storeId: code.storeId, terminalLabel: code.terminalLabel }),
  );
  useFocusHeadingAfter(
    cancel.result,
    cancel.handedOff,
    list.rows.map((r) => r.pairingCodeId).join(","),
  );
  const sheet =
    issue.panel.panel === PAIRING_ISSUE || issue.showing ? (
      <IssueSheet
        key={issue.opening}
        c={c}
        draft={issue.draft}
        prefill={issue.prefill}
        directory={dir}
        onClose={issue.panel.close}
        onShown={issue.setShowing}
        onForward={() => void navigate(1)}
        onCodes={() => {
          void qc.invalidateQueries({ queryKey: ["devices", "pairing-codes"] });
          issue.panel.close();
        }}
      />
    ) : null;
  const confirm = (
    <CancelConfirm
      c={c}
      cancel={cancel}
      storeName={cancel.confirming ? dir.nameOf(cancel.confirming.storeId) : undefined}
    />
  );
  const head = (
    <div className="d-net-teamhead">
      <CancelLine result={cancel.result} />
      <IssueButton onOpen={() => issue.open()} />
    </div>
  );
  // The sheet and the confirm sit beside every state of the list: a refetch that fails or is still
  // loading right after an issue must not unmount the one-time code.
  return (
    <div className="d-stack">
      <CodesBody list={list} dir={dir} system={system} cancel={cancel} head={head} />
      {confirm}
      {sheet}
    </div>
  );
}

function CodesBody({
  list,
  dir,
  system,
  cancel,
  head,
}: Readonly<{
  list: ReturnType<typeof usePairingCodes>;
  dir: Directory;
  system: boolean;
  cancel: CancelFlow;
  head: ReactNode;
}>) {
  const t = useT();
  if (list.isLoading || (list.rows.length > 0 && !dir.ready)) {
    return <Loading label={t("devices.codes.loadingNoun")} height={240} />;
  }
  if (list.error) {
    return (
      <>
        {head}
        <DeviceReadFailure
          error={list.error}
          notAvailable="devices.codes.unavailable"
          retry={list.retry}
        />
      </>
    );
  }
  if (list.rows.length === 0) {
    return (
      <section className="d-panel d-empty">
        <h2 id="d-net-codes-h">{t("devices.codes.empty")}</h2>
        <p>{t("devices.codes.emptyHint")}</p>
        {head}
      </section>
    );
  }
  return (
    <>
      {head}
      <Panel id="d-net-codes-h" title={t("devices.codes.title")}>
        <ScrollRegion caption={t("devices.codes.caption")}>
          <table className="d-table d-net-table">
            <caption className="d-sr">{t("devices.codes.caption")}</caption>
            <thead>
              <tr>
                {COLUMNS.map(([key, className]) => (
                  <th key={key} scope="col" className={className}>
                    {t(key)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {list.rows.map((code) => (
                <CodeRow
                  key={code.pairingCodeId}
                  code={code}
                  dir={dir}
                  system={system}
                  cancel={cancel}
                />
              ))}
            </tbody>
          </table>
        </ScrollRegion>
        <PagedFoot list={list} loadedKey="devices.codes.loaded" />
      </Panel>
    </>
  );
}

function CodeRow({
  code,
  dir,
  system,
  cancel,
}: Readonly<{
  code: PairingCodeSummary;
  dir: Directory;
  system: boolean;
  cancel: CancelFlow;
}>) {
  const t = useT();
  const name = dir.nameOf(code.storeId);
  return (
    <tr>
      <td className="em d-net-name">
        <bdi dir="auto">{code.terminalLabel}</bdi>
      </td>
      <td>{t(KIND_KEYS[code.kind] ?? "devices.codes.kind.unknown")}</td>
      <td>
        {name ? (
          <bdi dir="auto">{name}</bdi>
        ) : (
          <span className="d-muted">{t("devices.list.unknownStore")}</span>
        )}
      </td>
      <td className="d-hide-sm d-net-wrap">
        <Replaces code={code} system={system} />
      </td>
      <td>
        <When value={code.expiresAt} zone={dir.zoneOf(code.storeId)} />
      </td>
      <td>
        <RowActions code={code} cancel={cancel} />
      </td>
    </tr>
  );
}
