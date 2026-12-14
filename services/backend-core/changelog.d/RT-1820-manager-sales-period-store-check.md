### Fixed
- RT-1820 (RT-1640 T-1, fixes F-1): Manager Sales no longer answers a different period or store set
  silently. The matcher compared only the length of a period word with the controls, so "yesterday" on
  today's 1-day controls, "this week" on an older 7-day range, or "all stores" on one selected store
  were answered with no notice. After the reads, `msx.question-check.ts` now verifies position words
  (today, yesterday, this or last week, this or last month; English, Egyptian, Gulf and MSA forms)
  against the store-local current business date the sales read returns, never the server clock. Stores
  on different business dates cannot verify a position word, and a year word is never verified. It
  also checks "all stores", "this store" and the name of an in-scope store the answer does not cover.
  An unverified word adds the existing `parameters_from_controls_only` notice. The check only adds the
  notice: figures, refs, template and charge are unchanged, and the parameters still come from the
  controls. Dataset `msx-eval/3`: cases 1 and 3 ("this week" on the completed week 2026-11-08..14 while
  the current business date is 2026-11-18) now carry the notice. No OpenAPI, migration, dependency or CI
  change.
