### Fixed
- RTV-43: a manual stock decrease dated before the last count of an approved
  Count Session is refused with 409 `adjustment_superseded`, as the write-off
  requests already do. The count had taken that loss off, so it was taken off
  twice and the session went to `needs_attention`.
