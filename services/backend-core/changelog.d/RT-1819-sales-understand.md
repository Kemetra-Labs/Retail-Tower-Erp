### Added
- RT-1819 (RT-1640 slice L-3): Manager Sales declares the Gateway's `assist.understand` step (route
  `language.manager@v1`, rescues only `unsupported_question`). On a lexicon miss, a model may classify
  the question into a strict typed intent (`src/ai/language/understand.ts`, prompt
  `lang.understand.manager_sales` v1). It sees only the sanitized question, marked untrusted, and three
  control counts, never an id, a store name, a currency or a figure. The answer is still rendered
  deterministically from evidence read with the controls' params. The merge is monotonic: the floor
  wins, a model refusal or clarification declines, and a template is re-validated as a chip and must
  agree with the controls. It never answers another period, store or comparison than requested (C4);
  T-06 and T-07 always read the previous period, so a model choosing them needs controls that ask for
  that comparison, and any other template is refused when the controls ask for one. A miss whose text
  already names a period the controls do not hold, or that does not fit the pack whole after
  normalization, is never rescued. The HTTP mapper
  turns any model-assisted result into a fault (`model_assisted_not_exposed`), never a 200, until a
  gated OpenAPI decision. Production is unchanged: the route is in no allowlist and the fail-closed
  budget denies it, so every Manager Sales request is answered exactly as before, with 0 provider
  calls. Fake and recorded adapters only; no OpenAPI, migration, dependency or CI change.
