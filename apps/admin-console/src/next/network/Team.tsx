import { roleKey, useT } from "@/i18n";
import { groupMembers, memberCounts, memberOpenName } from "@/lib/memberGroups";
import { type MemberRow, useMemberInvalidate, useMembers } from "@/lib/useMembers";
import { type Store, useStoreList } from "@/lib/useStoreList";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useShell } from "../frame/context";
import { usePanelDraft } from "../panel/draft";
import { usePanel } from "../panel/usePanel";
import { InspectorFrame } from "../products/InspectorFrame";
import { Message } from "../products/parts";
import { Mono } from "../sales/writeParts";
import { ScrollRegion } from "../table";
import { useTodayCopy } from "../today/copy";
import { shortRef } from "../today/format";
import { Panel, ReadError } from "../today/parts";
import { Button, Num, Pill } from "../ui";
import { EditMemberSheet, InviteSheet, RevokeControl } from "./MemberSheets";
import type { NetworkCopy } from "./copy";
import { canSeeTeam } from "./logic";
import {
  type Actor,
  MEMBER_EDIT,
  MEMBER_INVITE,
  TEAM_OPENERS,
  canEditMember,
  canRevokeMember,
  isTeamPanel,
} from "./memberWriteLogic";
import { Loading, type NetworkScope } from "./parts";
import "../products/products.css";
import "./network.css";

/**
 * RT-1779 (N1) the Team view (RT-1747 section 3.1): the active tenant's memberships (`GET
 * /tenants/:id/members`, unpaged, owner and organization admin only, D10), grouped by role in the
 * classic order (`groupMembers`: widest authority first, an unknown role code last as "Unknown
 * role", never the raw code), revoked memberships after the active ones. A row opens the inspector
 * at `?sel=<membershipId>` (no request). RT-1797 (N4): invite (`?panel=member-invite`), edit role and
 * store access (`?panel=member-edit&sel=`) and revoke (a confirm in the inspector), in `MemberSheets`.
 */

/** RT-1811: specific access names its first store (and how many more), else says the count. */
function StoreAccess({
  c,
  row,
  stores,
}: Readonly<{ c: NetworkCopy; row: MemberRow; stores: readonly Store[] | null }>) {
  const t = useT();
  const ids = row.accessibleStoreIds;
  const specific = row.storeAccessKind === "specific";
  const name = specific ? stores?.find((s) => s.id === ids[0])?.name : undefined;
  // The copy isolates the name itself, so the phrase follows the page direction.
  if (name) return <span>{c.accessFirst(name, ids.length - 1)}</span>;
  const text = specific
    ? t("operators.storeAccess.count", { count: ids.length })
    : t("operators.storeAccess.all");
  return specific ? <Num>{text}</Num> : <>{text}</>;
}

function StatePill({ row }: Readonly<{ row: MemberRow }>) {
  const t = useT();
  return row.revoked ? (
    <Pill kind="warn">{t("operators.state.revoked")}</Pill>
  ) : (
    <span className="d-net-quiet">{t("operators.state.active")}</span>
  );
}

function Identity({ row }: Readonly<{ row: MemberRow }>) {
  return (
    <span className="d-net-who">
      <bdi dir="auto">{row.displayName ?? row.email}</bdi>
      {row.displayName ? (
        <span className="d-muted d-net-mail">
          <bdi dir="ltr">{row.email}</bdi>
        </span>
      ) : null}
    </span>
  );
}

function Table({
  c,
  rows,
  sel,
  stores,
}: Readonly<{
  c: NetworkCopy;
  rows: readonly MemberRow[];
  sel: string | null;
  stores: readonly Store[] | null;
}>) {
  const t = useT();
  return (
    <ScrollRegion caption={c.teamTitle}>
      <table className="d-table d-net-table">
        <caption className="d-sr">{c.teamTitle}</caption>
        <thead>
          <tr>
            <th scope="col">{t("operators.list.col.member")}</th>
            <th scope="col" className="d-prod-hide-split">
              {t("operators.list.col.role")}
            </th>
            <th scope="col" className="d-hide-sm d-prod-hide-split">
              {t("operators.list.col.storeAccess")}
            </th>
            <th scope="col">{t("operators.list.col.state")}</th>
          </tr>
        </thead>
        {groupMembers(rows).map((group) => (
          <tbody key={group.key}>
            <tr className="d-net-group">
              <th scope="rowgroup" colSpan={4}>
                {t(group.key)}
                <span className="d-sr">: </span> <Num>{group.rows.length}</Num>
              </th>
            </tr>
            {group.rows.map((row) => (
              <tr key={row.membershipId} data-sel={sel === row.membershipId ? "" : undefined}>
                <td className="em d-net-name">
                  <Link
                    className="d-prod-rowlink"
                    data-prod-row={row.membershipId}
                    to={{ search: `?sel=${encodeURIComponent(row.membershipId)}` }}
                    replace
                    aria-label={memberOpenName(row)}
                    aria-current={sel === row.membershipId ? "true" : undefined}
                  >
                    <Identity row={row} />
                  </Link>
                </td>
                <td className="d-prod-hide-split">{t(roleKey(row.roleCode))}</td>
                <td className="d-hide-sm d-prod-hide-split">
                  <StoreAccess c={c} row={row} stores={stores} />
                </td>
                <td>
                  <StatePill row={row} />
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </ScrollRegion>
  );
}

/** The member's specific stores by name from the roster; an id the roster does not name, by short id. */
function StoreNames({
  c,
  row,
  stores,
}: Readonly<{ c: NetworkCopy; row: MemberRow; stores: readonly Store[] | null }>) {
  const t = useT();
  if (row.storeAccessKind === "all") return <>{t("operators.storeAccess.all")}</>;
  if (row.accessibleStoreIds.length === 0) {
    return <Num>{t("operators.storeAccess.count", { count: 0 })}</Num>;
  }
  return (
    <ul className="d-net-list">
      {row.accessibleStoreIds.map((id) => {
        const store = stores?.find((s) => s.id === id);
        return (
          <li key={id}>
            {store ? <bdi dir="auto">{store.name}</bdi> : c.storeUnknown(shortRef(id))}
          </li>
        );
      })}
    </ul>
  );
}

/** What the inspector offers the person: edit (or why not) and revoke. */
interface MemberActions {
  tenantId: string;
  actor: Actor;
  onEdit: () => void;
  onRevoked: (text: string) => void;
}

function ActionsFooter({
  c,
  row,
  w,
}: Readonly<{ c: NetworkCopy; row: MemberRow; w: MemberActions }>) {
  if (row.revoked) return null;
  const self = w.actor.userId !== undefined && w.actor.userId === row.userId;
  const edit = canEditMember(w.actor, row);
  return (
    <div className="d-net-member-acts">
      {edit ? (
        <Button id="d-net-medit" onClick={w.onEdit}>
          {c.editAccess}
        </Button>
      ) : (
        <p className="d-muted">{self ? c.noSelfEdit : c.ownerOnly}</p>
      )}
      {canRevokeMember(w.actor, row) ? (
        <RevokeControl
          key={row.membershipId}
          c={c}
          tenantId={w.tenantId}
          row={row}
          self={self}
          onDone={w.onRevoked}
        />
      ) : null}
    </div>
  );
}

function MemberInspector({
  c,
  row,
  stores,
  actions,
  onClose,
}: Readonly<{
  c: NetworkCopy;
  row: MemberRow;
  stores: readonly Store[] | null;
  actions: MemberActions | null;
  onClose: () => void;
}>) {
  const t = useT();
  return (
    <InspectorFrame
      rowId={row.membershipId}
      heading={
        <>
          <span className="d-sr">{c.inspectorMember}: </span>
          <bdi dir="auto">{row.displayName ?? row.email}</bdi>
        </>
      }
      closeLabel={c.close}
      onClose={onClose}
      footer={actions ? <ActionsFooter c={c} row={row} w={actions} /> : undefined}
    >
      <dl className="d-kv">
        <dt>{t("operators.list.col.state")}</dt>
        <dd>
          <StatePill row={row} />
        </dd>
        <dt>{c.email}</dt>
        <dd>
          <bdi dir="ltr">{row.email}</bdi>
        </dd>
        <dt>{t("operators.list.col.role")}</dt>
        <dd>{t(roleKey(row.roleCode))}</dd>
        <dt>{c.storesOfMember}</dt>
        <dd>
          <StoreNames c={c} row={row} stores={stores} />
        </dd>
        <dt>{c.membershipId}</dt>
        <dd>
          <Mono value={row.membershipId} />
        </dd>
      </dl>
    </InspectorFrame>
  );
}

function Band({ c, rows }: Readonly<{ c: NetworkCopy; rows: readonly MemberRow[] }>) {
  const n = memberCounts(rows);
  return (
    <p className="d-net-band" aria-label={c.membersSummary}>
      <Num>{c.membersCount(n.total)}</Num>
      {n.revoked > 0 ? (
        <>
          <span aria-hidden="true">·</span>
          <Num>{c.revokedCount(n.revoked)}</Num>
        </>
      ) : null}
    </p>
  );
}

/** The invite button: in the band, or under the empty state. */
function InviteButton({ c, onOpen }: Readonly<{ c: NetworkCopy; onOpen: () => void }>) {
  return (
    <Button id="d-net-invite" variant="primary" onClick={onOpen}>
      {c.invite}
    </Button>
  );
}

/** The sheet the URL asks for, when the person may have it and (for edit) the member is editable. */
function TeamSheet({
  c,
  panel,
  draft,
  actor,
  tenantId,
  selected,
  note,
}: Readonly<{
  c: NetworkCopy;
  panel: ReturnType<typeof usePanel>;
  draft: ReturnType<typeof usePanelDraft>;
  actor: Actor;
  tenantId: string;
  selected: MemberRow | undefined;
  note: (text: string) => void;
}>) {
  const { adapter } = useShell();
  // Classic `onInvited`: the list is read again (an invitation is not a member yet, but a re-read
  // shows any membership it replaced).
  const refetch = useMemberInvalidate(tenantId);
  if (!panel.panel || !isTeamPanel(panel.panel)) return null;
  if (panel.panel === MEMBER_INVITE) {
    return (
      <InviteSheet
        c={c}
        tenantName={adapter.tenantName}
        actor={actor}
        draft={draft}
        onClose={panel.close}
        onInvited={(email) => {
          note(c.memberInvited(email));
          void refetch();
          panel.close();
        }}
      />
    );
  }
  if (panel.panel === MEMBER_EDIT && selected && canEditMember(actor, selected)) {
    return (
      <EditMemberSheet
        key={selected.membershipId}
        c={c}
        tenantId={tenantId}
        actor={actor}
        row={selected}
        draft={draft}
        onClose={panel.close}
        onSaved={() => {
          note(c.memberUpdated);
          panel.close();
        }}
      />
    );
  }
  return null;
}

/** The Team view once the member list is read: the band, the table, the inspector and a sheet. */
function TeamRows({
  c,
  rows,
  sel,
  stores,
  tenantId,
  actor,
  panel,
  draft,
  note,
  close,
}: Readonly<{
  c: NetworkCopy;
  rows: readonly MemberRow[];
  sel: string | null;
  stores: readonly Store[] | null;
  /** Set only for a person who may write. */
  tenantId: string | null;
  actor: Actor;
  panel: ReturnType<typeof usePanel>;
  draft: ReturnType<typeof usePanelDraft>;
  note: (text: string) => void;
  close: () => void;
}>) {
  const [revoked, setRevoked] = useState(false);
  const selected = sel ? rows.find((r) => r.membershipId === sel) : undefined;
  // A revoke closes the inspector it was pressed in: focus goes to the Team heading, not <body>.
  useEffect(() => {
    if (!revoked || selected) return;
    setRevoked(false);
    const heading = document.getElementById("d-net-team-h");
    heading?.setAttribute("tabindex", "-1");
    heading?.focus({ preventScroll: true });
  }, [revoked, selected]);
  const open = () => panel.open(MEMBER_INVITE);
  const sheet = tenantId ? (
    <TeamSheet
      c={c}
      panel={panel}
      draft={draft}
      actor={actor}
      tenantId={tenantId}
      selected={selected}
      note={note}
    />
  ) : null;
  if (rows.length === 0) {
    return (
      <>
        <Message title={c.teamEmptyTitle} body={c.teamEmptyBody}>
          {tenantId ? <InviteButton c={c} onOpen={open} /> : null}
        </Message>
        {sheet}
      </>
    );
  }
  const actions: MemberActions | null = tenantId
    ? {
        tenantId,
        actor,
        onEdit: () => panel.open(MEMBER_EDIT),
        onRevoked: (text) => {
          setRevoked(true);
          note(text);
          close();
        },
      }
    : null;
  return (
    <div className="d-stack">
      <div className="d-net-teamhead">
        <Band c={c} rows={rows} />
        {tenantId ? <InviteButton c={c} onOpen={open} /> : null}
      </div>
      {sel && !selected ? (
        <Message title={c.notAvailableTitle} body={c.memberNotAvailable} />
      ) : null}
      <div className={selected ? "d-split d-prod-split" : undefined}>
        <Panel id="d-net-team-h" title={c.teamTitle}>
          <Table c={c} rows={rows} sel={selected ? sel : null} stores={stores} />
        </Panel>
        {selected ? (
          <MemberInspector c={c} row={selected} stores={stores} actions={actions} onClose={close} />
        ) : null}
      </div>
      {sheet}
    </div>
  );
}

export function Team({
  c,
  scope,
  note,
}: Readonly<{ c: NetworkCopy; scope: NetworkScope; note: (text: string) => void }>) {
  const today = useTodayCopy();
  const { adapter } = useShell();
  const [params, setParams] = useSearchParams();
  const sel = params.get("sel");
  const members = useMembers(scope.tenantId);
  const roster = useStoreList(scope.tenantId);
  const stores = roster.result?.kind === "rows" ? roster.result.rows : null;
  const writer = canSeeTeam(scope.role) && scope.tenantId !== null;
  // A linked sheet shows only for the roles that may write (RT-1744: decided before the read).
  const shows = (v: string) => writer && isTeamPanel(v);
  const panel = usePanel(TEAM_OPENERS, shows);
  const draft = usePanelDraft(panel, shows);
  const actor: Actor = { userId: adapter.userId, role: scope.role, limited: adapter.scope.limited };
  const close = () => setParams(new URLSearchParams(), { replace: true });

  if (members.isLoading) return <Loading label={c.loadingTeam} height={320} />;
  const result = members.result;
  if (result?.kind !== "rows") {
    // The member list maps every failed status to one result (classic RF-5 mapping), so the page
    // cannot tell a denial from an outage: it never blames the role, and always offers a retry.
    return (
      <section className="d-panel">
        <ReadError c={today} requestId={result?.requestId} retry={members.refetch} />
      </section>
    );
  }
  return (
    <TeamRows
      c={c}
      rows={result.rows}
      sel={sel}
      stores={stores}
      tenantId={writer ? scope.tenantId : null}
      actor={actor}
      panel={panel}
      draft={draft}
      note={note}
      close={close}
    />
  );
}
