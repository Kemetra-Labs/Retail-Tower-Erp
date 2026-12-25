### Fixed
- RTV-131 `[GATED]`: a batch that ERPNext calls expired stops being sellable after the next stock run.
  Migration 0193 keeps ERPNext's last reported date of each batch, the stock import takes the batch's
  date from the Connector (`stock-import.yaml` 1.3.0-draft, additive), and tracked selling cannot be
  turned on until each live store's stock run reports batch tracking. Upgrade the Connector together
  with Backend-Core, and set the stock run to hourly before tracked selling goes on.
