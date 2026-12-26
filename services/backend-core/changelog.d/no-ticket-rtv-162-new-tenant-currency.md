### Fixed
- RTV-162: a new tenant is created in EGP by both creation paths instead of the USD column default.
  `dist/cli/correct-tenant-currency.js` corrects an existing USD tenant that holds no stored amounts
  (dry run unless `--apply`; running it on live data needs the owner's yes).
