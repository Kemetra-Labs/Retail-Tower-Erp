/**
 * `pos_contract_revision` (RT-327, AD-DEVICE-001 D-3): a single integer that
 * Backend-Core increments whenever it ships a POS-facing API change a POS
 * release may depend on. The POS CompatGate (RT-322) installs an update only
 * when its latest `HeartbeatAck` carries a revision at least the release's
 * `requires_pos_contract_revision`.
 *
 * RULES
 *   - It is a constant in the runtime, never configuration and never stored.
 *   - Increment it in the SAME pull request as the OpenAPI change that adds
 *     the capability (an additive POS-facing field, operation or header a
 *     release may rely on). It never decreases.
 *   - 1 is the first value: the revision that ships the heartbeat itself.
 *
 * HISTORY
 *   1  RT-327: the heartbeat itself.
 *   2  RT-1312 F1: the heartbeat accepts `sale_queue`. A POS sends it only
 *      once a reply carried revision 2 or more: an older Backend-Core refuses
 *      the unknown key with a 400.
 *   3  RT-1312 Phase 3: `posQuarantineSale` (`pos-sales/sale-quarantine.yaml`)
 *      is live, and the Console can show and close its queue. A till uploads
 *      a refused or held sale only once a reply carried revision 3 or more
 *      (POS `QUARANTINE_UPLOAD_MIN_REVISION`), because an uploaded row stops
 *      being counted in its heartbeat `sale_queue`. That contract leaves the
 *      number to the runtime ("Rollout order"), so this bump lands on its own,
 *      after the runtime (#508, #723) and the Console queue (#731).
 *   4  RT-1635: the heartbeat accepts `void_queue` and `return_queue`. A POS
 *      sends them only once a reply carried revision 4 or more: an older
 *      Backend-Core refuses the unknown keys with a 400.
 *   5  RT-1636: the heartbeat accepts `device_seq`, and the sale capture,
 *      void, cashier void and return bodies accept `deviceSeq`. A POS sends
 *      them only once a reply carried revision 5 or more: an older
 *      Backend-Core refuses the unknown keys with a 400.
 *   6  RTV-101: `closeShift` accepts `cashVoidPayouts` and `cashVoidExceptions`.
 *      A POS records both in every close and holds that close until a reply
 *      carried revision 6 or more: an older Backend-Core refuses the unknown
 *      keys with a 400.
 */
export const POS_CONTRACT_REVISION = 6;
