### Changed
- RT-1710 (RTV-1 simplification lane): `MembershipsRepository` and `InvitationsRepository` no longer each carry a copy of
  the tenant role lookup and the tenant store-id validation. Both delegate to `memberships/tenant-lookups.ts`
  (`findTenantRoleId`, `findInvalidTenantStoreIds`), so membership updates and invitation creation validate a role
  code and store list with one query each.
  - Queries, tenant scoping, the soft-deleted-store exclusion and return values are unchanged; the repository methods
    and their callers keep their signatures.
