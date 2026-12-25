/**
 * The `connector` module's port (RT-1453 module boundaries). Other modules import from here, not from the files
 * inside.
 *
 * RT-1694: whether a tenant's site was adopted by the provisioner (the VAT switch's apply status), and the
 * provisioner-managed site bindings a `tenant.vat.apply` request is routed by.
 * RTV-87: how many registrations are, or lately were, active (the books start date needs the answer to come from one site).
 */
export { countRecentConnectorRegistrations } from "./active-registrations.port";
export { hasAdoptedProvisionerRegistration, readProvisionerSiteBindings } from "./adopted-registration.port";
/** RTV-119: whether the heartbeat should ask a Connector to renew its credential. */
export { connectorRenewalDue } from "./connector-renewal.config";
