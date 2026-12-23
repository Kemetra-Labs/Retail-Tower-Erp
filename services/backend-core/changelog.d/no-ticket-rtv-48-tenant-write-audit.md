### Fixed
- RTV-48: creating, updating and deleting a tenant now each write an audit row
  in the same transaction as the change, as FR-AUDIT-1 requires. An update
  records which fields changed, and the status before and after. No migration
  and no contract change.
