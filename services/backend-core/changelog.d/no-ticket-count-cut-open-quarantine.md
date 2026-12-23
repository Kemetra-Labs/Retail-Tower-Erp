### Fixed
- RTV-33 `[GATED: contract]`: the Count Cut is refused (409 `count_cut_barrier_not_met`) while a refused or
  held sale of the store is `open` in the sale quarantine. A till stops counting such a sale once it has
  uploaded it, so the cut could be taken although the goods may have left the shelf with no stock effect. The
  till that uploaded it is named with the existing reason `queue_pending`, also when it is revoked by now;
  a successful repair or a write-off clears it. `inventory.yaml` 1.28.0-draft; no schema shape change and no migration.
