/**
 * The devices module's public port (RT-1453 port convention). Other modules import from here, not
 * from the files inside. Pricing (RT-1484) reads the active-device count of its target Stores, and
 * (RTV-20) the tills of one Store for Pricing Health.
 */
export { activeDeviceCountsByStore, storeTills, tillSilentSince } from "./device-lookups";
