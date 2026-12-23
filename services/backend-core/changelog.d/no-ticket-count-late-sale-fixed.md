### Fixed
- RTV-37: a sale that reached Backend-Core late, or was made between the cut and
  the count, is no longer written off twice. A product whose count line was
  refused no longer stays locked in the approved session.
