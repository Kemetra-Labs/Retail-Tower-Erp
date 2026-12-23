### Fixed
- RTV-22 (legacy RT-1312, RT-1636): repairing a quarantined sale whose stored body carries `deviceSeq` no longer
  hashes that field, so the repaired sale has the same `payload_hash` as the till's own capture. Before, a till
  resend of the repaired sale was refused with 409, and repairing a sale the till had already captured stayed
  `open` instead of resolving as `already-captured`. The current POS upload does not
  include the field, so this closes a gap for a body the contract allows. No stored hash is changed.
