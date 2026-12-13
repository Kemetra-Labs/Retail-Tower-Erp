### Changed
- RT-1817 (closes the RT-848 S8-C3 HOLD): provider-bound and harness evidence is built from explicit
  field projections, never by forwarding a whole object. Manager Ops `diagnosisItem` emits its four
  Diagnosis fields one by one (behaviour-preserving; `parseDiagnosis` unchanged). The RT-648 E1
  test-tree pack builder projects R1 `erpPosting`, R2, R3 and the matched R4 backlog row to exactly
  the E1-EP v1 field set frozen by RT-647, so the RT-848 schema-drift canaries under those objects
  are now dropped; contract fields added later (SaleSyncStatus `syncStatusVersion`,
  AuditTimelineEntry `correlationId`) are deliberately dropped too and pinned as drift canaries
  (the E1-EP v1 field set, the E1 dataset hash and every golden are unchanged). A shared test guard
  (`test/ai/_support/evidence-allowlist.ts`) carries the RT-848 path normalizer and the allowlist and
  canary checks; new specs pin the Manager Sales evidence pack and every captured Understand
  `ModelRequest` (L-3) against explicit, tight path allowlists. Test and evidence-building code
  only: no provider call, OpenAPI, migration, dependency or behaviour change.
