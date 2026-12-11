import { roleKey, useT } from "@/i18n";
import { groupMembers, memberCounts, memberOpenName } from "@/lib/memberGroups";
import { type MemberRow, useMembers } from "@/lib/useMembers";
import { type Store, useStoreList } from "@/lib/useStoreList";
import { Link, useSearchParams } from "react-router";
import { InspectorFrame } from "../products/InspectorFrame";
import { Message } from "../products/parts";
import { Mono } from "../sales/writeParts";
import { ScrollRegion } from "../table";
import { shortRef } from "../today/format";
import { Panel } from "../today/parts";
import { Num, Pill } from "../ui";
import type { NetworkCopy } from "./copy";
import { Loading, type NetworkScope } from "./parts";
import "../products/products.css";
import "./network.css";

/**
 * RT-1779 (N1) the Team view (RT-1747 section 3.1): the active tenant's memberships (`GET
 * /tenants/:id/members`, unpaged, owner and organization admin only, D10), grouped by role in the
 * classic order (`groupMembers`: widest authority first, an unknown role code last as "Unknown
 * role", never the raw code), revoked memberships after the active ones. A row opens the inspector
 * at `?sel=<membershipId>` (no request). Read only: invite, edit and revoke come with N4 and stay in
 * the current console until then.
 */

function StoreAccess({ row }: Readonly<{ row: MemberRow }>) {
  const t = useT();
  if (row.storeAccessKind === "all") return <>{t("operators.storeAccess.all")}</>;
  return <Num>{t("operators.storeAccess.count", { count: row.accessibleStoreIds.length })}</Num>;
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
}: Readonly<{ c: NetworkCopy; rows: readonly MemberRow[]; sel: string | null }>) {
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
                  <StoreAccess row={row} />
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

function MemberInspector({
  c,
  row,
  stores,
  manage,
  onClose,
}: Readonly<{
  c: NetworkCopy;
  row: MemberRow;
  stores: readonly Store[] | null;
  manage: boolean;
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
      footer={
        manage ? (
          <Link className="d-btn" to="/operators">
            {c.manageInClassic}
          </Link>
        ) : undefined
      }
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

export function Team({
  c,
  scope,
  manage,
  retry,
}: Readonly<{ c: NetworkCopy; scope: NetworkScope; manage: boolean; retry: () => void }>) {
  const [params, setParams] = useSearchParams();
  const sel = params.get("sel");
  const members = useMembers(scope.tenantId);
  const roster = useStoreList(scope.tenantId);
  const stores = roster.result?.kind === "rows" ? roster.result.rows : null;

  if (members.isLoading) return <Loading label={c.loadingTeam} height={320} />;
  const result = members.result;
  if (result?.kind === "not-found") {
    return (
      <Message title={c.notAvailableTitle} body={c.teamNoAccessBody} alert>
        {result.requestId ? (
          <p className="d-muted">
            <Mono value={result.requestId} />
          </p>
        ) : null}
      </Message>
    );
  }
  if (result?.kind !== "rows") {
    return (
      <Message title={c.notAvailableTitle} body={c.teamLoadFailed} alert>
        <button type="button" className="d-btn d-btn--sm" onClick={retry}>
          {c.retry}
        </button>
      </Message>
    );
  }
  if (result.rows.length === 0) return <Message title={c.teamEmptyTitle} body={c.teamEmptyBody} />;
  const selected = sel ? result.rows.find((r) => r.membershipId === sel) : undefined;
  const close = () => setParams(new URLSearchParams(), { replace: true });
  return (
    <div className="d-stack">
      <Band c={c} rows={result.rows} />
      {sel && !selected ? (
        <Message title={c.notAvailableTitle} body={c.memberNotAvailable} />
      ) : null}
      <div className={selected ? "d-split d-prod-split" : undefined}>
        <Panel id="d-net-team-h" title={c.teamTitle}>
          <Table c={c} rows={result.rows} sel={selected ? sel : null} />
        </Panel>
        {selected ? (
          <MemberInspector c={c} row={selected} stores={stores} manage={manage} onClose={close} />
        ) : null}
      </div>
    </div>
  );
}
