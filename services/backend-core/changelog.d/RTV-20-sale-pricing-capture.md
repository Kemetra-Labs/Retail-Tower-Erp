### Added
- RTV-20 (B5, spec 043 §9.1): sale capture accepts `pricingCapture` on a line and `pricingContext` on the sale and
  stores them as sent, outside the payload hash (migration 0198, two append-only tables). Deploy: run
  `sale-pricing-capture-domain-grants.sql` in step 2; the API refuses to boot without the grants. No till sends
  these fields yet.
