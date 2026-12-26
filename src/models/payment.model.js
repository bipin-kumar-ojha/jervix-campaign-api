import mongoose from "mongoose";

export const PAYMENT_STATUSES = [
  "created",
  "pending",
  "authorized",
  "paid",
  "captured",
  "failed",
  "refunded",
  "disputed",
];

const paymentSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
      index: true,
    },

    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },

    razorpayPaymentId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
      default: undefined,
    },

    amount: {
      type: Number,
      required: true,
      default: 58882,
    },

    baseAmount: {
      type: Number,
      default: 49900,
    },

    gstRatePercent: {
      type: Number,
      default: 18,
    },

    gstAmount: {
      type: Number,
      default: 8982,
    },

    currency: {
      type: String,
      required: true,
      default: "INR",
      uppercase: true,
      trim: true,
    },

    plan: {
      type: String,
      default: "pro_499",
      trim: true,
    },

    status: {
      type: String,
      enum: PAYMENT_STATUSES,
      default: "created",
      index: true,
    },

    webhookEventId: {
      type: String,
      default: null,
      index: true,
    },

    paidAt: {
      type: Date,
      default: null,
    },

    method: {
      type: String,
      trim: true,
      default: null,
    },

    planStartedAt: {
      type: Date,
      default: null,
    },

    planValidTill: {
      type: Date,
      default: null,
    },

    failureReason: {
      type: String,
      trim: true,
      default: null,
    },

    // Full Razorpay payment forensics & settlement metadata
    receipt: {
      type: String,
      trim: true,
      default: null,
    },
    razorpayEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: null,
    },
    razorpayContact: {
      type: String,
      trim: true,
      default: null,
    },
    bank: {
      type: String,
      trim: true,
      default: null,
    },
    wallet: {
      type: String,
      trim: true,
      default: null,
    },
    vpa: {
      type: String,
      trim: true,
      default: null,
    },
    cardLast4: {
      type: String,
      trim: true,
      default: null,
    },
    cardNetwork: {
      type: String,
      trim: true,
      default: null,
    },
    cardType: {
      type: String,
      trim: true,
      default: null,
    },
    fee: {
      type: Number,
      default: null,
    },
    tax: {
      type: Number,
      default: null,
    },
    errorCode: {
      type: String,
      trim: true,
      default: null,
    },
    errorStep: {
      type: String,
      trim: true,
      default: null,
    },
    errorSource: {
      type: String,
      trim: true,
      default: null,
    },
    errorReason: {
      type: String,
      trim: true,
      default: null,
    },
    verifiedVia: {
      type: String,
      trim: true,
      default: null,
    },
    authorizedAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
    lastReconciledAt: {
      type: Date,
      default: null,
    },
    // Refund tracking
    refundId: {
      type: String,
      trim: true,
      default: null,
    },
    refundAmount: {
      type: Number,
      default: null,
    },
    refundStatus: {
      type: String,
      trim: true,
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
    // Dispute / chargeback tracking
    disputed: {
      type: Boolean,
      default: false,
      index: true,
    },
    disputeId: {
      type: String,
      trim: true,
      default: null,
    },
    disputeStatus: {
      type: String,
      trim: true,
      default: null,
    },
    disputeReason: {
      type: String,
      trim: true,
      default: null,
    },
    // Security & anomaly flags (amount mismatch, hijack, replay, etc.)
    securityFlags: {
      type: [String],
      default: [],
      index: true,
    },

    // Request forensics
    ip: {
      type: String,
      trim: true,
      default: "",
    },
    userAgent: {
      type: String,
      trim: true,
      default: "",
    },

    // Invoice download tracking
    invoiceDownloaded: {
      type: Boolean,
      default: false,
    },
    invoiceDownloadedAt: {
      type: Date,
      default: null,
    },
    invoiceDownloadCount: {
      type: Number,
      default: 0,
    },
    invoiceLastFormat: {
      type: String,
      enum: ["pdf", "html", "print", null],
      default: null,
    },
    invoiceLastDownloadedBy: {
      type: String,
      trim: true,
      default: null,
    },

    // Immutable GST Invoice & Billing Snapshot (frozen at order creation / first invoice generation)
    invoiceNumber: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    supplierGstin: {
      type: String,
      trim: true,
      default: null,
    },
    supplierStateCode: {
      type: String,
      trim: true,
      default: "07",
    },
    supplierAddress: {
      type: String,
      trim: true,
      default: null,
    },
    sacCode: {
      type: String,
      trim: true,
      default: "998314",
    },
    buyerName: {
      type: String,
      trim: true,
      default: "",
    },
    buyerCompany: {
      type: String,
      trim: true,
      default: "",
    },
    buyerEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: "",
    },
    customerGstin: {
      type: String,
      uppercase: true,
      trim: true,
      default: "",
    },
    billingAddress: {
      type: {
        line1: { type: String, trim: true, default: "" },
        city: { type: String, trim: true, default: "" },
        state: { type: String, trim: true, default: "" },
        stateCode: { type: String, trim: true, default: "" },
        pincode: { type: String, trim: true, default: "" },
      },
      default: null,
    },
    billingSnapshotAt: {
      type: Date,
      default: null,
    },
    taxType: {
      type: String,
      enum: ["CGST_SGST", "IGST", "NONE", "UNSPECIFIED"],
      default: "UNSPECIFIED",
    },
    placeOfSupply: {
      type: String,
      trim: true,
      default: "",
    },
    cgstRatePercent: {
      type: Number,
      default: 0,
    },
    cgstAmount: {
      type: Number,
      default: 0,
    },
    sgstRatePercent: {
      type: Number,
      default: 0,
    },
    sgstAmount: {
      type: Number,
      default: 0,
    },
    igstRatePercent: {
      type: Number,
      default: 0,
    },
    igstAmount: {
      type: Number,
      default: 0,
    },

    metadata: {
      type: Object,
      default: {},
    },
  },
  {
    timestamps: true,
    collection: "campaign_payments",
  },
);

paymentSchema.index({ userId: 1, createdAt: -1 });
paymentSchema.index({ organizationId: 1, createdAt: -1 });

export const Payment = mongoose.model("Payment", paymentSchema);
export default Payment;
