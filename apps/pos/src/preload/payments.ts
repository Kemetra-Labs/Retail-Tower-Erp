import { ipcRenderer } from 'electron';

import type {
  PaymentsBridgeAPI,
  PaymentsCancelRequest,
  PaymentsCancelResponse,
  PaymentsConfirmRequest,
  PaymentsConfirmResponse,
  PaymentsListSetAsideResponse,
  PaymentsReadRequest,
  PaymentsReadResponse,
  PaymentsResumeSetAsideResponse,
  PaymentsSetAsideRequest,
  PaymentsSetAsideResponse,
  PaymentsStartRequest,
  PaymentsStartResponse,
  PaymentsSubscribeRequest,
  PaymentsSubscribeResponse,
  TenderApplyRequest,
  TenderApplyResponse,
  TenderBridgeAPI,
  TenderReadRequest,
  TenderReadResponse,
  TenderReverseRequest,
  TenderReverseResponse,
  VouchersBridgeAPI,
  VouchersValidateRequest,
  VouchersValidateResponse,
} from '../shared/bridge-api.js';
import {
  PAYMENTS_IPC_CHANNELS,
  TENDER_IPC_CHANNELS,
  VOUCHERS_IPC_CHANNELS,
} from '../shared/payments/channels.js';

/**
 * T142 — 006-payments-tender Slice 3 preload bridge.
 *
 * Thin contextBridge surface — every handler delegates to
 * `ipcRenderer.invoke` with a typed channel constant. Main-process
 * `requireOperatorSession` is the load-bearing security boundary;
 * renderer-side type checks are secondary UX defence only.
 *
 * Security (Constitution §VII / contracts/bridge-api.md):
 *   • RT-442: the internal `payments.discardOnSessionEnd` is deleted (no
 *     session end reverses tender); it was never on this surface.
 *   • RT-1232: `payments.forceFail` is not exposed to the renderer and has
 *     no IPC channel. A renderer cannot force a payment failure.
 *   • `vouchers.validate` is Wave 4 (§A4-B authorisation 2026-05-25);
 *     `vouchers.redeem` / `vouchers.reverse` are intentionally absent
 *     — main fires them for `payments.confirm` and when a voucher is given
 *     back (RTV-102), never directly from the renderer (AD-3 / FR-017).
 *   • No PII, voucher tokens, card data, Clerk JWTs, or device tokens
 *     cross this bridge in either direction. Refusal envelopes use the
 *     generic closed RefusalReason enum.
 */
export const payments: PaymentsBridgeAPI = {
  start: (req: PaymentsStartRequest) =>
    ipcRenderer.invoke(PAYMENTS_IPC_CHANNELS.START, req) as Promise<PaymentsStartResponse>,
  confirm: (req: PaymentsConfirmRequest) =>
    ipcRenderer.invoke(PAYMENTS_IPC_CHANNELS.CONFIRM, req) as Promise<PaymentsConfirmResponse>,
  cancel: (req: PaymentsCancelRequest) =>
    ipcRenderer.invoke(PAYMENTS_IPC_CHANNELS.CANCEL, req) as Promise<PaymentsCancelResponse>,
  subscribe: (req: PaymentsSubscribeRequest) =>
    ipcRenderer.invoke(PAYMENTS_IPC_CHANNELS.SUBSCRIBE, req) as Promise<PaymentsSubscribeResponse>,
  read: (req: PaymentsReadRequest) =>
    ipcRenderer.invoke(PAYMENTS_IPC_CHANNELS.READ, req) as Promise<PaymentsReadResponse>,
  // RTV-116 — a sale with an unrecorded card charge.
  setAside: (req: PaymentsSetAsideRequest) =>
    ipcRenderer.invoke(PAYMENTS_IPC_CHANNELS.SET_ASIDE, req) as Promise<PaymentsSetAsideResponse>,
  resumeSetAside: (req: PaymentsSetAsideRequest) =>
    ipcRenderer.invoke(
      PAYMENTS_IPC_CHANNELS.RESUME_SET_ASIDE,
      req,
    ) as Promise<PaymentsResumeSetAsideResponse>,
  listSetAside: () =>
    ipcRenderer.invoke(
      PAYMENTS_IPC_CHANNELS.LIST_SET_ASIDE,
    ) as Promise<PaymentsListSetAsideResponse>,
};

export const tender: TenderBridgeAPI = {
  apply: (req: TenderApplyRequest) =>
    ipcRenderer.invoke(TENDER_IPC_CHANNELS.APPLY, req) as Promise<TenderApplyResponse>,
  reverse: (req: TenderReverseRequest) =>
    ipcRenderer.invoke(TENDER_IPC_CHANNELS.REVERSE, req) as Promise<TenderReverseResponse>,
  read: (req: TenderReadRequest) =>
    ipcRenderer.invoke(TENDER_IPC_CHANNELS.READ, req) as Promise<TenderReadResponse>,
};

export const vouchers: VouchersBridgeAPI = {
  validate: (req: VouchersValidateRequest) =>
    ipcRenderer.invoke(VOUCHERS_IPC_CHANNELS.VALIDATE, req) as Promise<VouchersValidateResponse>,
};
