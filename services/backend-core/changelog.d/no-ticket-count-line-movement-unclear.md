### Added
- RTV-37 `[GATED: migration, contract]`: migration `0164_count_line_movement_unclear`
  lets a count line carry the reason `count_line_movement_unclear` (the stock of
  the product moved while it was being counted and the order is not certain) and
  adds `count_sessions.submit_snapshot`. `inventory/inventory.yaml` lists the new
  reason. Nothing writes either of them yet. No grant script to run.
