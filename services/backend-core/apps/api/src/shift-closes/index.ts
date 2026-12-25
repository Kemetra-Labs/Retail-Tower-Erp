/**
 * The public surface of `shift-closes` (RT-1453): the only file other api modules import (besides
 * `shift-closes.module.ts`). A port that touches the database takes the caller's `PoolClient`.
 */
export { readCountedDifferenceToPost } from "./counted-difference";
