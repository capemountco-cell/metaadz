// Shared domain types for backend core logic.

export type ConversionDefinition = "one_time_purchase" | "first_subscription_payment" | "any_paid_checkout";
export type PaymentKind = "one_time" | "subscription_first" | "subscription_renewal";

export interface PaymentFact {
  type: "payment";
  ledgerKey: string;
  kind: PaymentKind;
  amountCents: number;
  currency: string;
  paidAt: string; // ISO
  checkoutSessionId?: string;
  paymentIntentId?: string;
  invoiceId?: string;
  subscriptionId?: string;
  customerId?: string;
  chargeId?: string;
  attributionId?: string;
  anonymousId?: string;
  userId?: string;
  email?: string; // raw, only in memory: hashed before storage / CAPI
  country?: string;
  postalCode?: string;
  eventSourceUrl?: string;
  clientUserAgent?: string;
  livemode: boolean;
}

export interface AdjustmentFact {
  type: "adjustment";
  kind: "refund" | "dispute_opened" | "dispute_won" | "dispute_lost";
  stripeObjectId: string;
  amountCents: number;
  currency: string;
  chargeId?: string;
  paymentIntentId?: string;
  occurredAt: string;
  /** For refunds: cumulative refunded amount on the charge (idempotent to apply). */
  cumulativeRefundedCents?: number;
}

export interface IgnoreFact {
  type: "ignore";
  reason: string;
}

export type LedgerFact = PaymentFact | AdjustmentFact | IgnoreFact;

export function isAcquisitionKind(kind: PaymentKind, def: ConversionDefinition): boolean {
  switch (def) {
    case "one_time_purchase":
      return kind === "one_time";
    case "first_subscription_payment":
      return kind === "subscription_first";
    case "any_paid_checkout":
      return kind === "one_time" || kind === "subscription_first";
  }
}
