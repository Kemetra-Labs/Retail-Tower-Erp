### Fixed
- RTV-60 `[GATED: contract]`: an immediate stock count of a product with damaged,
  held or back-room stock is refused with 409 `count_position_ambiguous` whatever
  it counts. Before, a count that matched or raised stock was accepted and left
  the sellable figure too low. `inventory/inventory.yaml` 1.38.0-draft.
