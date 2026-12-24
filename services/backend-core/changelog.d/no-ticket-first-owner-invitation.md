### Added
- RTV-58: platform staff can invite the first owner of a tenant that never had a member
  (`first-owner-invitation.openapi.yaml`, migration `0181_support_owner_invitations`). Answers 503 until the
  support access grant script is run again after 0181. Ordinary invitations are unchanged.
