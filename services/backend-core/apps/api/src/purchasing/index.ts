/**
 * The public surface of `purchasing` (RT-1453): the only file other api modules import (besides its `*.module.ts`).
 * A port that touches the database takes the caller's `PoolClient`. `tools/module-boundaries` enforces this.
 */
export { supplierNames } from "./opening-parties";
