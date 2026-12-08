### Added
- RT-1700 `[GATED: security/auth, migration, contract]` (RT-1645 slice d): Backend-Core serves
  `posMintCashierAiSession` and `posEndCashierAiSession` (`pos-cashier-ai-sessions` 1.1.0-draft). A
  mint runs under the admission's own locks and binds a 300 s (60 to 900 s) session to one live
  admission on one device. `AiOperatorAuthGuard` re-checks the session, admission, eligibility and
  suspension on every call and answers 401 `ai_session_invalid`. The new `ai_operator` principal is
  accepted by the AI Gateway and the entitlement checker only for the static POS cashier features
  and exactly the device's store. Migration 0160 adds the mint idempotency key digest; the domain
  role gets SELECT, INSERT and UPDATE on `ai_operator_sessions`
  (`docs/operations/sql/ai-operator-sessions-domain-grants.sql`).
