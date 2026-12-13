### Changed
- RT-1816 (RT-1640 slice L-1): the text-normalization and lexicon primitives of the Manager Sales
  skill (`normalizeText`, `fold`, `compile`, `hits`, `stripBidi`) move verbatim to a shared
  `src/ai/language/lexicon.ts`, with the `ResolvedIntent` and `SkillDescriptor` types beside them;
  `msx.text.ts` is removed and Ops, Catalog and Shift change only their import paths. Manager Sales
  now resolves the request's intent once, in the route, and carries it server-side to the preflight
  and the evidence build (before, an answer matched the question twice). A client-sent `intent`
  is still a 400. No behaviour, refusal, golden or contract change; `msx-match/1` is unchanged.
