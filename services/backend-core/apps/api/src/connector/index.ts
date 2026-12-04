/**
 * The `connector` module's port (RT-1453 module boundaries). Other modules import from here, not from the files
 * inside.
 *
 * RT-1694: whether a tenant's site was adopted by the provisioner (the VAT switch's apply status).
 */
export { hasAdoptedProvisionerRegistration } from "./adopted-registration.port";
