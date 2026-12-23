### Added
- RTV-21 (spec 044 §8.2 R2, §14.5 C1; legacy RT-1485): the API and the worker refuse to start while
  any tenant's pricing authority is not `legacy` (`cutover_in_progress` included, and a missing row),
  because this build does not declare full pricing support. The declaration is a code constant, set
  only by the change that completes the cutover. The check reads each tenant's row under its own RLS
  pin, before any provider starts. No migration, contract or configuration change; no effect while
  every tenant is `legacy`.
