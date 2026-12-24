### Added
- RTV-58: the support notice sender knows the three emails of an owner recovery (started, invitation sent, new owner
  joined). Its sign of life has a new Redis key (`support-notices:alive:2`), so an emergency
  entry is refused while the API and the worker run different versions.
