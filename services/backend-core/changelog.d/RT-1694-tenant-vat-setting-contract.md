### Added
- RT-1694 `[GATED: contract]`, W10 I-9b (owner decision RT-1685; plan
  Confluence 105807873 section 3): contract-only OpenAPI for the per-tenant
  "VAT registered" switch. `tenant-vat-setting.openapi.yaml` (1.0.0-draft)
  reads the switch with its apply status on the ERP site and lists its
  revisions (owner and tenant admin), and publishes a change (owner only,
  idempotent, concurrency-checked, with the accountant confirmation and a
  `tenant_vat_setting.changed` audit row). Default off; a change applies to
  sales posted after the site confirms it and nothing is re-posted.
  `erpnext-connector/provisioning-feed.yaml` 1.3.0-draft adds the optional
  `vatRegistered` and `vatRevisionId` request fields and RESERVES the
  `tenant.vat.apply` kind (`RequestKind` unchanged; Backend-Core must not offer
  it). No runtime, route, migration or consumer change.
