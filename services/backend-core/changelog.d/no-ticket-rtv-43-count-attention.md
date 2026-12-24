### Added
- RTV-43 (`inventory.yaml` 1.36.0-draft, migration 0169): a stock count that
  needs attention shows its way out. A review line says why ERPNext refused it
  (`erpRefusal`), and a late-event finding names the later count that settled it
  (`settledBySessionId`). `erpChange.reasons` gains `late_event`.
