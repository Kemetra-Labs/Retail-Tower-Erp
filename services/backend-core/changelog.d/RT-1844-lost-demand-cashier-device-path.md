### Added
- RT-1844 (RT-1843) `[GATED: OpenAPI, auth]`: `posCaptureLostDemand` (`catalog/lost-demand.yaml` 1.1.0-draft)
  also accepts the paired terminal's device token with the cashier claim `operator_user_id`, verified by the
  captureSale attribution verifier at `captured_at` (`LostDemandCaptureAuthGuard` on `CompositePosAuthGuard`).
  A cashier who signed in with a PIN can now deliver lost-demand events; a refused claim is 403 `refused`. The
  RT-1619 revoked-admission exception for sales does not apply (no `late_sale_verified` row; a revoked cashier is
  refused). Both credentials now share a per-device write limit (`posWriteLostDemand`, 300 per hour, 429
  `RATE_LIMITED`).
