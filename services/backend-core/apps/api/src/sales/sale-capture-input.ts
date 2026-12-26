/**
 * The input of one sale capture (`captureSale`, the Console repair of a quarantined sale). Moved here from
 * `sales.service.ts` unchanged (RT-1463), which re-exports it.
 */
import type { CaptureSaleReceiptDto, CaptureSaleRequestDto } from "./dto/capture-sale-request.dto";
import type { SaleAttribution } from "./sale-attribution";
import type { SalePricingEvidence } from "./sale-pricing-capture";

/**
 * RT-451 S3 (RT-50 G7-7): the till's safety provenance, as sent. Not hashed;
 * stored with a FIRST capture only (a provenance replay never rewrites it).
 */
interface CaptureSafetyProvenance {
  readonly safetyRevision?: number;
  readonly safetySyncedAt?: string;
}

export interface CaptureSaleInput {
  readonly tenantId: string;
  readonly storeId: string;
  readonly actorUserId: string;
  /**
   * RT-77 (RT-10 D7(i)): the envelope guard's bound device
   * (`request.posDeviceId`), stored on `sales.device_id`. Never a body field.
   */
  readonly deviceId: string;
  /**
   * RT-418: which captureSale credential the request used (sales.yaml 1.5.0:
   * `operatorUserId` in the body selects the RT-224 device path). Credit
   * (`responsibilities`) is accepted on the envelope path only.
   */
  readonly authPath: "envelope" | "device";
  /** The hashed sale facts: the controller has dropped the claim, the window instant and `receipt`. */
  readonly body: CaptureSaleRequestDto;
  /**
   * RT-539 (sales.yaml 1.9.0-draft): the receipt snapshot, stored with a FIRST
   * capture only (a provenance replay never rewrites it) and never hashed.
   */
  readonly receipt?: CaptureSaleReceiptDto;
  /** RT-451 S3: `safetyRevision` / `safetySyncedAt`, dropped from the hashed body by the controller. */
  readonly safety?: CaptureSafetyProvenance;
  /**
   * RT-1565: the sellers and payment receivers the body named, split out of the hashed body
   * (`splitSaleAttribution`). Checked and stored with a FIRST capture only; a replay ignores them.
   */
  readonly attribution?: SaleAttribution;
  /** RTV-20 B5: what the till recorded about its pricing (`splitSalePricingEvidence`); stored, not hashed. */
  readonly pricing?: SalePricingEvidence;
  /**
   * 0161: true when `actorUserId` is not the till's operator (a Console repair of an envelope-path sale records
   * the repairer), so a `manager_session` discount's approver is unknown and reads `approver_not_sent`.
   */
  readonly tillOperatorUnknown?: boolean;
}
