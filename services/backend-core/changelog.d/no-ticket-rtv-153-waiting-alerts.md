### Added
- RTV-153: the failure alert email can also report what is waiting: a till whose oldest unsent sale was more than 2
  hours old at its last report (sent only if it still holds 30 minutes later); a till that sold in the week before and has not been in contact for 72 hours (48 hours
  when it held unsent sales); and postings that have waited more than 4 hours for ERPNext while nothing else of the
  business posted (credit sales are not counted). A condition that clears and
  comes back within 24 hours sends no second email. A till that is offline while selling cannot report its sales, so
  it is caught only by the silent-till limit. It is off unless `SYNC_FAILURE_ALERT_WAITING_ENABLED=true` and the
  failure alert itself is on.
- Migration 0196. An environment whose alert database role already exists needs extra `SELECT` grants before the new
  worker starts (`docs/operations/database-roles.md`).
