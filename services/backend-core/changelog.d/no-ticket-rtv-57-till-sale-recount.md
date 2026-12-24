### Changed
- RTV-57 (`inventory.yaml` 1.42.0-draft): the late-event finding of a till sale
  can no longer be corrected in one step (`resolveCountLateEvent` answers 409
  `compensation_link_invalid`). A till with a wrong clock made a new sale look
  like a late one, and the correction then made right stock wrong. Counting the
  product again settles the finding.
