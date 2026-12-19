### Fixed
- RT-1485 (pricing bundle B, review round): under Pricing the read-down cursor also carries the
  store's time zone, so a time-zone change (which moves every `store_local` price bound with no
  change-log row and no new revision) makes the next delta read answer `snapshot_required`. Every
  page of one snapshot now prices under the state and instant pinned on its first page, so a
  publish, a zone change or a passed boundary mid-walk can no longer mix two pricing states under
  one cursor. The next-boundary scan runs only for the read-down; other sell-path reads skip it
  and reuse the state's zone. The equivalence sweep reads a Zone event's next start only for the
  Stores of that Zone (never the Book-layer key) and loads each product batch's events once for
  both passes. The cursor stays opaque: no contract change.
