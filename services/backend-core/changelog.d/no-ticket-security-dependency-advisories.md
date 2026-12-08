### Security
- `[GATED]`, owner authorization 2026-12-08: update OpenTelemetry to the 2.12 / 0.223 line
  (W3C Baggage unbounded memory, `@opentelemetry/core` < 2.8.0; sensitive data in logs,
  `@opentelemetry/instrumentation-http` < 0.222.0), and pin `cross-spawn` to 7.1.2 and `qs`
  to 6.17.1 through `pnpm.overrides`.
