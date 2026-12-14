### Added
- RT-1821 (RT-1640 L-5): `AnthropicModelProvider`, a hardened adapter behind `ModelProviderPort`
  that maps one `ModelRequest` to one Messages API call (API version `2026-10-21`, built-in `fetch`,
  no SDK, owner decision K-3) and maps the answer back to a `ModelResult`. It is NOT wired: no module
  binds it, no route allowlists it, no key exists, and `AiModule` still binds `DisabledModelProvider`
  with an empty allowlist. It never retries; uses a fixed host with redirects refused; reads the key
  from an injected supplier per call and never stores, logs or returns it; makes no call for an
  aborted signal, an oversized input, a missing key, a route of another provider, a route that is not
  synthetic-only, a route without native structured output, or an output schema it does not hold;
  adds its own route deadline; caps the response body; and never echoes an error body. Statuses and
  `stop_reason` map to the port's variants (`refusal` → refused, `max_tokens` → truncated). Structured
  output uses `output_config.format` with `effort: low` and thinking disabled; the Gateway's Zod check
  stays authoritative. New `understand.json-schema.ts` gives the provider-neutral JSON Schema of
  `lang-understand/1`, held to the Zod schema by a parity test. The adapter passes the shared port
  conformance suite (which gains an optional per-suite request override) with a fake transport. No
  OpenAPI, migration, dependency or CI change, and no network call in any test.
