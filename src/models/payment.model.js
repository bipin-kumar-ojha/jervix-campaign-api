import mongoose from "mongoose";

export const PAYMENT_STATUSES = ["created", "pending", "paid", "captured", "failed", "refunded"];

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
      default: 49900,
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
