/**
 * Money review item 3: a chat hire card kept the dollar figures it first drew.
 * Refresh quote keeps the request's id and SOL price but brings new dollars,
 * fees and expiry, so the card draws the live request and keys on those too.
 */

import type { ApprovalView } from "../../../../vendor/agenc-wallet/types.js";
import { servicePaymentNote } from "../../market.js";

function moneyKey(money: { readonly lamports: string; readonly usdCents: number | null } | undefined): string {
  return money === undefined ? "" : `${money.lamports}/${money.usdCents ?? ""}`;
}

/** What makes a waiting hire card redraw: its id and every figure it shows. */
export function approvalCardKey(approvals: readonly ApprovalView[]): string {
  return approvals.map((approval) => [
    approval.id,
    approval.service?.listing,
    approval.service?.provider,
    approval.service?.availability?.identity.provider,
    approval.terms?.inquiry?.provider,
    approval.terms?.inquiry?.listing,
    moneyKey(approval.price),
    moneyKey(approval.deposits),
    moneyKey(approval.fees),
    moneyKey(approval.fromMain),
    moneyKey(approval.total),
    servicePaymentNote(approval),
    approval.expiresAt,
  ].join(":")).join("|");
}

/** The request as the wallet has it now, or the kept copy once it left the queue. */
export function liveApproval(approval: ApprovalView, waiting: readonly ApprovalView[]): ApprovalView {
  return waiting.find((now) => now.id === approval.id) ?? approval;
}
