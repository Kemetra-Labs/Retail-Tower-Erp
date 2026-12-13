### Added
- RT-1818 (RT-1640 slice L-2): the AI Gateway runs an optional `assist.understand` step for a Tier-0
  feature. When the deterministic preflight declines with a code the step rescues, the same run may
  make ONE provider attempt to classify the question into a typed intent, then answers
  deterministically. It continues only when the Understand route resolves (allowlist, E-9,
  capabilities) and the metered budget passes; otherwise, and when the run cannot reserve, the
  unchanged pre-reserve decline is returned. After the reservation the step gets a gateway-owned
  frozen params copy, a strict output check, an `apply` that may change only `intent`, and an
  authorization and policy-input re-check. A second provider attempt in one run is refused
  (`internal_error`). Settlement follows the existing ledger outcomes: a validated interpretation
  commits (including a decline, marked `reserved`), every failure releases. Fake and recorded
  adapters only; no feature uses it yet, and the AiModule defaults (empty allowlist, disabled
  provider, fail-closed budget, kill switch off) are unchanged, so behaviour is exactly Tier 0.
  No OpenAPI, migration, dependency or metric-label change.
