### Added
- RTV-58: repair grants, the owner's second yes (`support-access.openapi.yaml` 1.1.0-draft, migration
  `0171_support_access_repairs`). Support staff with active view access ask for one group of technical
  repairs (tills, sync or connection); the owner approves it for a chosen time, and it ends with the
  view access. It records the permission only: what staff can open or change stays as it is. In
  `SUPPORT_ACCESS_MODE=report` the `grant` label also covers the repair classes.
