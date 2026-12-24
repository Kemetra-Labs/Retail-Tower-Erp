### Added
- RTV-114 `[GATED: contract]`: a refused bare follow-up ("and yesterday?", "وامبارح؟") in Ask about sales and Ask about
  shifts now says which period it named (`followUp.period`, a closed value), so the Console can move its own period and
  ask the earlier question again. The server still answers only for the period in the request; a refusal still reads and
  charges nothing. `ai-manager-sales-explain` and `ai-manager-shift-explain` 1.1.0-draft (additive).
