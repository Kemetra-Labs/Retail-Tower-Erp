### Added
- RT-1699 `[GATED: migration]` (RT-1645 slice b): migration 0152 adds the `ai_operator_sessions` table.
  One row per cashier AI operator session, bound to one live cashier admission on one device. It stores
  only the SHA-256 of the opaque token, a lifetime of at most 900 s, at most one live session per
  admission and the closed server-side `end_reason` set. Tenant RLS is forced, with no DELETE policy.
  No runtime reads or writes it yet (slice d).
