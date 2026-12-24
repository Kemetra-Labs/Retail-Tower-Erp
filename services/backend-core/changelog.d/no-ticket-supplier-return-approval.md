### Added
- RTV-46 `[GATED: contract, migration]`: a return to a supplier and a transfer closed
  short can wait for a second person, in the same list and under the same limit as
  write-offs. The person who asked never approves, nor does whoever dispatched the
  transfer, nor Retail Tower staff. New operations `consoleRequestSupplierReturn`
  (`console-purchasing.openapi.yaml` 1.3.0-draft) and `requestTransferShortClose`
  (`inventory/inventory.yaml` 1.40.0-draft); migration `0174_approval_request_kinds`.
- A write-off approval can now ask for confirmation after a return to a supplier of the
  same goods. The Admin Console release with RTV-46 names that case; deploy it right
  after the API.
- Somebody whose role is taken away while their request waits for a lock records nothing.
- The existing return and close operations do not change yet, so the limit is not
  enforced on them until a later release.
- Deploy: apply the migration, then `docs/operations/sql/approval-request-kinds-domain-grants.sql`,
  before the new API starts.
