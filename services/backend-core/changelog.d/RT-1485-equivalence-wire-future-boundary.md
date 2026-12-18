### Added
- RT-1485 (pricing bundle B): the legacy-vs-Pricing equivalence sweep also checks the wire
  amount — for a priced pair, the amount string the read-down emits must be the same decimal as
  the resolver amount — and runs a second pass at the next future event boundary, reported as
  `futureBoundary`. A wire mismatch or a blocking pair at the boundary makes the sweep not
  cutover-ready (CLI exit 4), exactly like a blocking §5.3 class.
