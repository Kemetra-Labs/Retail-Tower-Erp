/**
 * The `connector` module's port (RT-1453 module boundaries). Other modules import from here, not from the files
 * inside.
 *
 * RT-1694: whether a tenant's site was adopted by the provisioner (the VAT switch's apply status), and the
 * provisioner-managed site bindings a `tenant.vat.apply` request is routed by.
 */
export { hasAdoptedProvisionerRegistration, readProvisionerSiteBindings } from "./adopted-registration.port";
/** RTV-119: whether the heartbeat should ask a Connector to renew its credential. */
export { connectorRenewalDue } from "./connector-renewal.config";
