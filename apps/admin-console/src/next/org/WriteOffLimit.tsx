import { DateTime } from "@/i18n";
import { usePeopleNames } from "@/lib/usePeopleNames";
import type { WriteOffLimitSetting } from "@/lib/write-off-queries";
import { useWriteOffLimit } from "@/stock-core/useWriteOffLimit";
import { SavedToast, useToast } from "../panel/Toast";
import { usePanelDraft } from "../panel/draft";
import { type PanelFocus, usePanel } from "../panel/usePanel";
import { Button } from "../ui";
import { LIMIT_PANEL, WriteOffLimitSheet } from "./WriteOffLimitSheet";
import { LimitWords } from "./WriteOffLimitWords";
import { Line, ReadLine, SettingsPanel, issueOfResult, useLastRead } from "./parts";
import { useSettingsCopy } from "./settingsCopy";
import { type WriteOffLimitCopy, useWriteOffLimitCopy } from "./writeOffLimitCopy";

/**
 * RTV-30 Organization > Write-offs: the shop's write-off limit (RTV-28). Owner and tenant admin
 * open this view; only the business owner, by their own membership, changes it. Retail Tower staff
 * read it.
 */
const FOCUS: PanelFocus = {
  [LIMIT_PANEL]: { opener: "d-org-writeoff-change", fallback: "d-org-writeoffs-h" },
};

function Current({
  c,
  setting,
}: Readonly<{ c: WriteOffLimitCopy; setting: WriteOffLimitSetting }>) {
  const names = usePeopleNames([setting.changedBy]);
  return (
    <dl className="d-org-kvs">
      <Line label={c.rule}>
        <LimitWords c={c} value={setting} />
      </Line>
      {setting.changedAt ? (
        <>
          <Line label={c.changedAt}>
            <DateTime value={setting.changedAt} />
          </Line>
          <Line label={c.changedBy}>
            <bdi>{names.get(setting.changedBy?.toLowerCase() ?? "") ?? c.nameUnknown}</bdi>
          </Line>
          <Line label={c.reason}>
            <bdi>{setting.reason}</bdi>
          </Line>
        </>
      ) : (
        <Line label={c.changedAt}>{c.neverChanged}</Line>
      )}
    </dl>
  );
}

/** The change button, the sheet and the saved note: the owner's side of the view. */
function Change({
  c,
  tenantId,
  tenantName,
  setting,
}: Readonly<{
  c: WriteOffLimitCopy;
  tenantId: string;
  tenantName: string;
  setting: WriteOffLimitSetting | undefined;
}>) {
  const shows = (value: string) => value === LIMIT_PANEL;
  const panel = usePanel(FOCUS, shows);
  const draft = usePanelDraft(panel, shows);
  const toast = useToast();
  // The open sheet keeps the last setting it was shown through a failed re-read.
  const last = useLastRead(setting);
  function onSaved(): void {
    toast.note(c.saved);
    panel.close();
  }
  return (
    <>
      <div className="d-org-actions">
        <Button
          id="d-org-writeoff-change"
          disabled={!setting}
          onClick={() => panel.open(LIMIT_PANEL)}
        >
          {c.change}
        </Button>
      </div>
      {panel.panel === LIMIT_PANEL && last ? (
        <WriteOffLimitSheet
          c={c}
          tenantId={tenantId}
          tenantName={tenantName}
          setting={last}
          draft={draft}
          onClose={panel.close}
          onSaved={onSaved}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}

export function WriteOffLimit({
  tenantId,
  tenantName,
  owner,
}: Readonly<{
  tenantId: string;
  tenantName: string;
  /** The raw membership role is `owner`; platform staff without one do not change the limit. */
  owner: boolean;
}>): React.JSX.Element {
  const c = useWriteOffLimitCopy();
  const s = useSettingsCopy();
  const read = useWriteOffLimit(tenantId);
  const issue = issueOfResult(read.isLoading, read.result);
  const setting = read.result?.kind === "ok" ? read.result.data : undefined;
  return (
    <SettingsPanel id="d-org-writeoffs" title={c.title}>
      {issue ? (
        <ReadLine s={s} section={c.title} issue={issue} onRetry={() => void read.refetch()} />
      ) : null}
      {setting ? <Current c={c} setting={setting} /> : null}
      <p className="d-muted">{c.notInConsole}</p>
      {owner ? (
        <Change c={c} tenantId={tenantId} tenantName={tenantName} setting={setting} />
      ) : (
        <p className="d-muted">{c.ownerOnly}</p>
      )}
    </SettingsPanel>
  );
}
