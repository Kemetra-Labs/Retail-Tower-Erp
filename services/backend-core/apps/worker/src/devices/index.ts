/**
 * The worker's `devices` port (RT-1453 port convention). Other worker modules read devices through here, never with
 * their own SQL on `devices`.
 */
export { pairedTills, type PairedTill } from "./paired-tills";
