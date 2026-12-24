/**
 * RTV-119 — the `auth_tokens` side of a Connector's own credential renewal (`erpnext-connector/credential-renewal.yaml`).
 *
 * A registration holds at most one CURRENT unrevoked credential (no `pending_rotation_kind`) and at most one waiting
 * replacement (0176, 0177). `issueConnectorRenewal` writes the replacement beside the current one, which keeps working;
 * `promoteConnectorRenewal` runs on the first request authenticated with the replacement and revokes the old one in the
 * same transaction. The raw secret is returned once and only its hash is stored.
 *
 * Every writer locks the rows in one order, current before waiting (`lockConnectorCredentials`), so a promotion, a
 * renewal, a rotation and a revoke of one registration run one after the other. A lock that had to wait does not show
 * rows added meanwhile, so read again after it.
 */
import { generateRawToken, hashToken } from "@data-pulse-2/auth";
import { newId } from "@data-pulse-2/shared";
import type { PoolClient } from "pg";

const RENEWAL_KIND = "connector.renew";

/**
 * A replacement younger than this is not replaced again. The Connector may still be storing it, and a Connector that can
 * never store one must not add a row every minute. Not applied when the current credential ends sooner than that: waiting
 * would then lock the Connector out.
 */
const REISSUE_AFTER_MINUTES = 60;

type Client = Pick<PoolClient, "query">;

export interface ConnectorCredentialRef {
  readonly tenantId: string;
  readonly registrationId: string;
  /** The `auth_tokens.id` the request was authenticated with. */
  readonly tokenId: string;
}

interface IssuedConnectorRenewal {
  readonly credentialId: string;
  readonly secret: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
}

export type ConnectorRenewalResult =
  | { readonly kind: "issued"; readonly credential: IssuedConnectorRenewal }
  | { readonly kind: "not_due" }
  | { readonly kind: "recently_issued" };

/**
 * Whether a credential should be renewed now: it ends within `leadDays`, and it was issued for longer than that. One
 * issued for a shorter time was meant to end, so it is never renewed.
 */
export function connectorCredentialDue(issuedAt: Date, expiresAt: Date, leadDays: number, now: Date): boolean {
  const lead = leadDays * 86_400_000;
  return expiresAt.getTime() - now.getTime() <= lead && expiresAt.getTime() - issuedAt.getTime() > lead;
}

interface LockedCredential {
  id: string;
  user_id: string;
  pending_rotation_kind: string | null;
  due: boolean;
  recent: boolean;
  ends_first: boolean;
  live: boolean;
}

/** Lock the registration's unrevoked connector credentials, the current one first. */
export async function lockConnectorCredentials(
  client: Client,
  ref: Pick<ConnectorCredentialRef, "tenantId" | "registrationId">,
  leadDays = 0,
): Promise<readonly LockedCredential[]> {
  const r = await client.query<LockedCredential>(
    `SELECT id, user_id, pending_rotation_kind,
            expires_at > now() AS live,
            expires_at <= now() + make_interval(days => $3) AND expires_at - issued_at > make_interval(days => $3) AS due,
            issued_at > now() - make_interval(mins => $4) AS recent,
            expires_at <= now() + make_interval(mins => $4) AS ends_first
       FROM auth_tokens
      WHERE connector_registration_id = $1 AND tenant_id = $2 AND scope = 'connector' AND revoked_at IS NULL
      ORDER BY (pending_rotation_kind IS NOT NULL), id
        FOR UPDATE`,
    [ref.registrationId, ref.tenantId, leadDays, REISSUE_AFTER_MINUTES],
  );
  return r.rows;
}

/**
 * Issue the replacement of the credential the caller authenticated with. The caller holds the registration row lock, so
 * two renewals of one registration never overlap. `not_due` covers every reason the caller's credential may not be
 * renewed: more than `leadDays` left, issued for no longer than that, no longer the current one, or a rotation request
 * already waiting. The replacement lasts `lifetimeDays`, or as long as the current one was issued for if that is shorter.
 */
export async function issueConnectorRenewal(
  client: Client,
  ref: ConnectorCredentialRef,
  terms: { readonly leadDays: number; readonly lifetimeDays: number },
): Promise<ConnectorRenewalResult> {
  const rows = await lockConnectorCredentials(client, ref, terms.leadDays);
  const current = rows.find((row) => row.id === ref.tokenId && row.pending_rotation_kind === null);
  if (!current?.live || !current.due) return { kind: "not_due" };

  const waiting = rows.find((row) => row.pending_rotation_kind !== null);
  if (waiting) {
    if (waiting.pending_rotation_kind !== RENEWAL_KIND) return { kind: "not_due" };
    if (waiting.recent && !current.ends_first) return { kind: "recently_issued" };
    // Never presented (the first use would have promoted it): its answer was lost, so nobody holds it.
    await client.query(`UPDATE auth_tokens SET revoked_at = now() WHERE id = $1`, [waiting.id]);
  }

  const secret = generateRawToken();
  const credentialId = newId();
  const inserted = await client.query<{ issued_at: Date; expires_at: Date }>(
    `INSERT INTO auth_tokens (id, token_hash, tenant_id, user_id, scope, expires_at, connector_registration_id, pending_rotation_kind)
     SELECT $1, $2, $3, $4, 'connector', now() + LEAST(make_interval(days => $5), t.expires_at - t.issued_at), $6, '${RENEWAL_KIND}'
       FROM auth_tokens t WHERE t.id = $7
     RETURNING issued_at, expires_at`,
    [credentialId, hashToken(secret), ref.tenantId, current.user_id, terms.lifetimeDays, ref.registrationId, current.id],
  );
  const row = inserted.rows[0]!;
  return { kind: "issued", credential: { credentialId, secret, issuedAt: row.issued_at, expiresAt: row.expires_at } };
}

/**
 * The first request authenticated with a waiting replacement: revoke the credential it replaces and make it the current
 * one. True when it is now current (also when a request at the same moment did it first); false when it was revoked
 * meanwhile, and the request must be refused.
 */
export async function promoteConnectorRenewal(client: Client, ref: ConnectorCredentialRef): Promise<boolean> {
  const rows = await lockConnectorCredentials(client, ref);
  const presented = rows.find((row) => row.id === ref.tokenId);
  if (!presented?.live) return false;
  if (presented.pending_rotation_kind === null) return true;
  // The unique index on the current credential is never deferred: revoke first, then clear the marker.
  await client.query(
    `UPDATE auth_tokens SET revoked_at = now()
      WHERE connector_registration_id = $1 AND scope = 'connector' AND revoked_at IS NULL AND pending_rotation_kind IS NULL`,
    [ref.registrationId],
  );
  await client.query(`UPDATE auth_tokens SET pending_rotation_kind = NULL WHERE id = $1`, [ref.tokenId]);
  return true;
}

/**
 * A person revokes one credential. When it is still the current one, the Connector's own replacement ends with it,
 * waiting or just promoted; a rotation request keeps its own. The caller holds the registration row lock, so no
 * replacement is added and nobody rotates between the two reads. A credential without a registration is revoked alone.
 */
export async function revokeConnectorCredential(
  client: Client,
  ref: { readonly tenantId: string; readonly registrationId: string | null; readonly tokenId: string },
): Promise<void> {
  const ids = [ref.tokenId];
  if (ref.registrationId !== null) {
    const status = await client.query<{ current: boolean }>(
      `SELECT revoked_at IS NULL AND pending_rotation_kind IS NULL AS current FROM auth_tokens WHERE id = $1`,
      [ref.tokenId],
    );
    const live = await lockConnectorCredentials(client, { tenantId: ref.tenantId, registrationId: ref.registrationId });
    if (status.rows[0]?.current) {
      ids.push(...live.filter((row) => row.pending_rotation_kind === null || row.pending_rotation_kind === RENEWAL_KIND).map((row) => row.id));
    }
  }
  await client.query(`UPDATE auth_tokens SET revoked_at = now() WHERE id = ANY($1::uuid[]) AND revoked_at IS NULL`, [ids]);
}
