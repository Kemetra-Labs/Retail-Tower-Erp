### Added
- RT-1844 (RT-1843) `[GATED: OpenAPI, auth]`: `posCaptureLostDemand` (`catalog/lost-demand.yaml` 1.1.0-draft)
  also accepts the paired terminal's device token with the cashier claim `operator_user_id`, verified by the
  captureSale attribution verifier at `captured_at` (`LostDemandCaptureAuthGuard` on `CompositePosAuthGuard`).
  A cashier who signed in with a PIN can now deliver lost-demand events; a refused claim is 403 `refused`. The
  envelope path is unchanged.
