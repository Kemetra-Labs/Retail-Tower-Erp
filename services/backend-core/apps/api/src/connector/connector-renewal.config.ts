/**
 * RTV-119 — the switch of the Connector's own credential renewal, and when a renewal is due.
 *
 * | Variable                             | Meaning |
 * |--------------------------------------|---------|
 * | `CONNECTOR_SELF_RENEWAL_ENABLED`     | `true` turns it on; anything else is off (default). |
 * | `CONNECTOR_SELF_RENEWAL_LEAD_DAYS`   | How many days before the end a renewal is due. Default 21, 1 to 60; an invalid value is the default. |
 *
 * A credential issued for no longer than the lead time was meant to end, and is not renewed.
 *
 * 21 days leaves a week before the Connector's own expiry warning (14 days), so that warning means renewal is stuck. 60
 * stays below the 90-day life of a renewed credential, so a new one is never due at once.
 */
import { connectorCredentialDue, type AuthedRequest } from "../auth";
import { resolveDeploymentEnvironment } from "../common/deployment-environment";

type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_LEAD_DAYS = 21;
const MAX_LEAD_DAYS = 60;

export function connectorRenewalEnabled(env: Env = process.env): boolean {
  return env["CONNECTOR_SELF_RENEWAL_ENABLED"]?.trim().toLowerCase() === "true";
}

export function connectorRenewalLeadDays(env: Env = process.env): number {
  const raw = env["CONNECTOR_SELF_RENEWAL_LEAD_DAYS"]?.trim() ?? "";
  const days = /^\d{1,2}$/.test(raw) ? Number(raw) : 0;
  return days >= 1 && days <= MAX_LEAD_DAYS ? days : DEFAULT_LEAD_DAYS;
}

/**
 * Whether the heartbeat should ask this Connector to renew. Never for a registration of another deployment environment:
 * the renew route refuses it with 403, which the Connector reads as a refused credential and stops every call.
 */
export function connectorRenewalDue(connector: NonNullable<AuthedRequest["connector"]>, now: Date = new Date()): boolean {
  if (!connectorRenewalEnabled() || !connector.credential) return false;
  if (connector.environment !== resolveDeploymentEnvironment()) return false;
  const { issuedAt, expiresAt } = connector.credential;
  return connectorCredentialDue(issuedAt, expiresAt, connectorRenewalLeadDays(), now);
}
