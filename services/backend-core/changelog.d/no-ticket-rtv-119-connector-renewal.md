### Added
- RTV-119 `[GATED: contract, migration]`: an ERPNext Connector can renew its own credential before it ends
  (`erpnext-connector/credential-renewal.yaml`; `connector-health.yaml` 1.7.0-draft). The heartbeat answer says when a
  renewal is due, the old credential keeps working until the new one is used for the first time, and that first use ends
  the old one. A person's rotate or disable, and a revoke of the current credential, also end a replacement that still
  waits; revoking a credential that had already ended changes nothing. Off by default:
  `CONNECTOR_SELF_RENEWAL_ENABLED=true` turns it on for the API, and `CONNECTOR_SELF_RENEWAL_LEAD_DAYS` (default 21) sets
  how early. A credential issued for no longer than that, and a suspended or deleted tenant, are not renewed.
  Migrations 0175 to 0178 let a registration hold one current and one waiting credential. Turn it on only with a
  Connector that knows how to renew; an older one ignores the request.
