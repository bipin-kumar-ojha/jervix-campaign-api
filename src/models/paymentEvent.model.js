import mongoose from "mongoose";

export const PAYMENT_EVENT_SEVERITIES = ["info", "warning", "critical"];
export const PAYMENT_EVENT_SOURCES = ["client", "webhook", "reconcile", "admin", "system"];

const paymentEventSchema = new mongoose.Schema(
  {
    payment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Payment",
      default: null,
      index: true,
    },

    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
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
      trim: true,
      default: "",
      index: true,
    },

    razorpayPaymentId: {
      type: String,
      trim: true,
      default: "",
      index: true,
    },

    webhookEventId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
      default: undefined,
    },

    eventType: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },

    source: {
      type: String,
      enum: PAYMENT_EVENT_SOURCES,
      default: "system",
      index: true,
    },

    severity: {
      type: String,
      enum: PAYMENT_EVENT_SEVERITIES,
      default: "info",
      index: true,
    },

    status: {
      type: String,
      trim: true,
      default: "",
    },

    amount: {
      type: Number,
      default: null,
    },

    currency: {
      type: String,
      trim: true,
      default: "",
    },

    message: {
      type: String,
      trim: true,
      default: "",
    },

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

    requestId: {
      type: String,
      trim: true,
      default: "",
    },

    payload: {
      type: Object,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "campaign_payment_events",
  },
);

paymentEventSchema.index({ createdAt: -1 });
paymentEventSchema.index({ razorpayOrderId: 1, createdAt: -1 });
paymentEventSchema.index({ userId: 1, createdAt: -1 });
paymentEventSchema.index({ severity: 1, createdAt: -1 });

// Immutable append-only audit trail: block accidental updates/deletes
paymentEventSchema.pre(["updateOne", "updateMany", "findOneAndUpdate", "deleteOne", "deleteMany", "findOneAndDelete"], function () {
  throw new Error("PaymentEvent audit records are immutable and cannot be modified or deleted.");
});

export const PaymentEvent = mongoose.model("PaymentEvent", paymentEventSchema);
export default PaymentEvent;
