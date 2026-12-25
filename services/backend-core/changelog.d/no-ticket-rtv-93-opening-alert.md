### Added
- RTV-93: the sync-failure alert also covers the opening balances of the whole business: an email when ERPNext refused
  a part of the latest opening, or when the opening has not posted 3 full days after the books start date. It goes to the
  owner and business admins only. A refused opening stock part is no longer counted in the branch's "sale record" email.
  Failure emails stay off by default.
- Migration 0195. An environment whose alert database role already exists needs one extra `GRANT SELECT` before the new
  worker starts (`docs/operations/database-roles.md`).
