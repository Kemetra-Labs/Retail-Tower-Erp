### Fixed

- **RTV-76: a write whose answer to COMMIT was lost no longer applies twice when it is sent again.**
  `runWithTenantContext` marks the error of a COMMIT whose outcome is unknown (`isCommitOutcomeUnknown`); a COMMIT the
  server refused, or that was never sent, is not marked. Six routes keep their idempotency claim in that case: manual movement, immediate
  count, write-off request, goods receipt, supplier payment and supplier return. A resend with the same key then
  answers 425, as it already did after a crash, instead of recording stock or money a second time. Every other error
  still releases the claim. No contract change and no migration.
