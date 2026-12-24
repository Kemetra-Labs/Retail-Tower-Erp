### Added

- RTV-58: support staff can enter a shop for one hour without its owner's approval when selling has stopped and no
  owner can be reached (`POST /platform/support-access/emergency`), with a reason and at least two contact attempts.
  The entry, a notice to each owner and tenant admin and the audit row are written together, and it is refused while
  the worker is not sending notices (off by default) and for a day after an owner stopped or reviewed one. Staff report it, an owner closes its review, and each person
  sees their own notices. It records permission only: it does not change what any other route admits.
