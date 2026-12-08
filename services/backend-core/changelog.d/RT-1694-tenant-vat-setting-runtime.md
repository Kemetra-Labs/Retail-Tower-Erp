### Added
- RT-1694 `[GATED: migration]`, W10 I-9b: the Backend-Core runtime of the
  per-tenant "VAT registered" switch (`tenant-vat-setting.openapi.yaml`
  1.0.0-draft, no longer contract-only). Migration 0156 adds the append-only,
  FORCE-RLS `tenant_vat_setting_revisions` table and the VAT pair
  (`vat_registered`, `vat_revision_id`) on `erp_provisioning_request`, admits
  the reserved `tenant.vat.apply` kind in the CHECKs (nothing creates one yet)
  and 0157 builds its one-open-per-tenant index CONCURRENTLY. The Console reads
  the switch, its apply status and its revisions (owner and tenant admin) and
  the owner publishes a change (idempotent, concurrency-checked, accountant
  confirmation, `tenant_vat_setting.changed` audit row in the same
  transaction). A `tenant.provision` offer now carries `vatRegistered` and
  `vatRevisionId` (provisioning-feed.yaml 1.3.0-draft), stamped while the
  request is unclaimed; a change to an existing site stays `pending` until the
  `tenant.vat.apply` kind is switched on. Default off: posting is unchanged
  until the Connector applies the value on the site.
