### Added
- RT-1698 `[GATED: contract]` (RT-1645 slice a): the contract-only `pos-cashier-ai-sessions.openapi.yaml`
  1.0.0-draft. `posMintCashierAiSession` (`POST /api/pos/v1/cashier-ai-sessions`) mints a short-lived
  (300 s by default, never past the admission), AI-audience cashier session for a cashier who holds a
  live server admission on the calling device; `posEndCashierAiSession` ends it, idempotently and
  without disclosure. Device scheme only; scope comes from the device row. The contract also defines
  the `X-RT-AI-Session` header and the 401 `ai_session_invalid` (`expired` or `ended`) that every
  future Cashier Copilot route reuses. No runtime, table or POS change yet (RT-1645 slices b..e).
