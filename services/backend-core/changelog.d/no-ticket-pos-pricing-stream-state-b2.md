### Added
- RTV-20 slice B2 `[GATED: migration]`: migration `0163_pos_pricing_stream_state`
  adds the storage of the POS pricing stream: offline pricing settings per tenant
  and Store (`pricing_offline_policy_revisions`), what each till received, applied
  and failed to apply (`pricing_device_revision_state`), the clock problems a till
  reports (`pricing_device_clock_incidents`), and the `critical` flag on Change Sets
  and pricing revisions. Every table is isolated by tenant with FORCE RLS. Run
  `pos-pricing-stream-domain-grants.sql` and `pricing-domain-grants.sql` after
  `migrate up`. Nothing reads or writes it yet, and no tenant's pricing changes.
