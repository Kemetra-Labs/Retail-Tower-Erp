### Added
- RTV-133 `[GATED]`: VAT per product, the Backend-Core half, off until
  `RT_VAT_LINE_TREATMENT_ENABLED=true`. Each posting resolution line keeps the VAT category
  its product had at the store (migration 0194). While the switch is on, the
  posting feed sends it as `vatTreatment` (contract 1.26.0-draft; the Connector
  must accept it first, and its VAT step must have been run again on every site
  with VAT on), and "VAT registered" cannot be turned on while a branch
  carries a product whose category cannot be posted (contract 1.1.0-draft).
  Repair and re-resolve accept `readVatTreatmentAgain` (contract 1.12.0-draft).
