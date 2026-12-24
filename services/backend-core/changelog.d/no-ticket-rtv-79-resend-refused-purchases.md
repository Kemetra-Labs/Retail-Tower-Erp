### Fixed
- RTV-79: `repairPosting` sends a goods receipt, supplier invoice or supplier return that ERPNext refused again, once
  its cause is fixed. Before, it always answered `still_failing` for them. A refused receipt or direct invoice takes the
  current item and warehouse mapping; amounts and dates never change. A payment, a document that needs
  reconciliation and one of a tenant with purchase posting off are not sent again; the audit row says why.
