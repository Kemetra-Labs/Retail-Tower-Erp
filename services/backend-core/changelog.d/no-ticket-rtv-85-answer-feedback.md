### Added
- RTV-85 `[GATED: OpenAPI]`: "was this right?" on an Ask answer, `POST /api/v1/ai/answer-feedback`
  (`consoleRateAiAnswer`, new contract `ai-answer-feedback.openapi.yaml` 1.0.0-draft). It takes the Ask, the
  answered template, `right` or `wrong` and an optional closed reason, and writes one `ai.answer.rated` audit
  event: no free text, question, figure or store, and no new table. The roles are those of the rated Ask; with
  the AI kill switch off it is a 404. A new counter `ai_gateway_decline_total` (`feature`, `reason`) says why an
  Ask refused, so questions no Ask can read are counted without a tenant or their words.
