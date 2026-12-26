/**
 * The devices module's public port (RT-1453 port convention). Other modules import from here, not
 * from the files inside. Pricing (RT-1484) reads the active-device count of its target Stores,
 * (RTV-20) the tills of one Store for Pricing Health, and (RTV-21) the active Devices a cutover waits for.
 */
export { activeDeviceCountsByStore, activeDeviceIds, storeTills, tillSilentSince } from "./device-lookups";
