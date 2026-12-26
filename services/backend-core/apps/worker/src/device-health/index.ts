/**
 * The worker's `device-health` port (RT-1453 port convention). Other worker modules read till heartbeats through here,
 * never with their own SQL on `device_health`.
 */
export { lastTillReports, type TillReport } from "./last-reports";
