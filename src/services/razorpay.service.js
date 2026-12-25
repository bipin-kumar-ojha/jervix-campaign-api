import crypto from "crypto";
import Razorpay from "razorpay";
import { env } from "../config/env.js";
import { ApiError } from "../utils/ApiError.js";
import { Payment } from "../models/payment.model.js";
import { User } from "../models/user.model.js";
import {
  PRO_PLAN_AMOUNT_PAISE,
  PRO_PLAN_CURRENCY,
  PRO_PLAN_ID,
  computeNextPlanValidTill,
} from "../utils/subscription.util.js";

let razorpayClient = null;

export const setRazorpayClientForTesting = (client) => {
  razorpayClient = client;
};

export const getRazorpayClient = () => {
  if (razorpayClient) return razorpayClient;

  const keyId = String(process.env.RAZORPAY_KEY_ID || env.razorpayKeyId || "").trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || env.razorpayKeySecret || "").trim();

  if (!keyId || !keySecret) {
    throw new ApiError(503, "Razorpay billing is not configured on the server.");
  }

  razorpayClient = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });

  return razorpayClient;
};

const timingSafeEqualHex = (expectedHex, providedHex) => {
  const expected = String(expectedHex || "").trim().toLowerCase();
  const provided = String(providedHex || "").trim().toLowerCase();
  if (!expected || !provided || expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(provided, "utf8"));
};

export const verifyPaymentSignature = ({ orderId, paymentId, signature }) => {
  const secret = String(process.env.RAZORPAY_KEY_SECRET || env.razorpayKeySecret || "").trim();
  if (!secret || !orderId || !paymentId || !signature) return false;

  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  return timingSafeEqualHex(expected, signature);
};

export const verifyWebhookSignature = ({ rawBody, signature }) => {
  const secret = String(process.env.RAZORPAY_WEBHOOK_SECRET || env.razorpayWebhookSecret || "").trim();
  if (!secret || !rawBody || !signature) return false;

  const payloadBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody), "utf8");
  const expected = crypto
    .createHmac("sha256", secret)
    .update(payloadBuffer)
    .digest("hex");

  return timingSafeEqualHex(expected, signature);
};

export const createSubscriptionOrder = async ({ userId, organizationId, email }) => {
  const client = getRazorpayClient();
  const receipt = `jm_${String(userId).slice(-8)}_${Date.now()}`;

  const order = await client.orders.create({
    amount: PRO_PLAN_AMOUNT_PAISE,
    currency: PRO_PLAN_CURRENCY,
    receipt,
    notes: {
      userId: String(userId),
      organizationId: organizationId ? String(organizationId) : "",
      email: String(email || "").toLowerCase(),
      plan: PRO_PLAN_ID,
    },
  });

  return order;
};

export const activateUserSubscription = async ({
  userId = null,
  organizationId = null,
  orderId,
  paymentId,
  webhookEventId = null,
  method = null,
  metadata = {},
}) => {
  const now = new Date();

  const existingPayment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  const resolvedUserId = existingPayment?.userId || userId;
  const resolvedOrgId = existingPayment?.organizationId || organizationId || null;

  if (!existingPayment) {
    if (!resolvedUserId) {
      throw new ApiError(404, "Payment order not found");
    }
  }

  // Already paid with same (or recorded) paymentId -> idempotent no-op
  // (backfill missing validity fields for legacy paid rows without double-extending)
  if (existingPayment && existingPayment.status === "paid") {
    const userDoc = await User.findById(resolvedUserId)
      .select("name email companyName role organizationId isSuperAdmin approvalStatus plan subscriptionStatus planStartedAt planValidTill razorpayOrderId razorpayPaymentId")
      .lean();

    let paymentOut = existingPayment;
    if (!existingPayment.planStartedAt || !existingPayment.planValidTill) {
      const basePaidAt = existingPayment.paidAt ? new Date(existingPayment.paidAt) : now;
      const validBase = Number.isNaN(basePaidAt.getTime()) ? now : basePaidAt;
      const backfilledStart = existingPayment.planStartedAt || userDoc?.planStartedAt || validBase;
      const backfilledValidTill =
        existingPayment.planValidTill
        || userDoc?.planValidTill
        || computeNextPlanValidTill(null, validBase);
      paymentOut = {
        ...existingPayment,
        planStartedAt: backfilledStart,
        planValidTill: backfilledValidTill,
      };
      await Payment.updateOne(
        { _id: existingPayment._id },
        { $set: { planStartedAt: backfilledStart, planValidTill: backfilledValidTill } },
      ).catch(() => null);
    }

    return {
      alreadyProcessed: true,
      payment: paymentOut,
      user: userDoc,
    };
  }

  const currentUser = await User.findById(resolvedUserId)
    .select("planStartedAt planValidTill subscriptionStatus")
    .lean();

  if (!currentUser) {
    throw new ApiError(404, "User not found for payment");
  }

  const nextValidTill = computeNextPlanValidTill(currentUser.planValidTill, now);
  // Preserve original first payment timestamp so renewals never restart the 2-day warm-up
  const nextStartedAt = currentUser.planStartedAt || now;

  let updatedPayment = null;
  if (existingPayment) {
    updatedPayment = await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $ne: "paid" } },
      {
        $set: {
          status: "paid",
          razorpayPaymentId: paymentId,
          paidAt: now,
          planStartedAt: nextStartedAt,
          planValidTill: nextValidTill,
          ...(method ? { method: String(method).trim().toLowerCase() } : {}),
          ...(webhookEventId ? { webhookEventId } : {}),
          ...(Object.keys(metadata).length > 0
            ? { metadata: { ...(existingPayment.metadata || {}), ...metadata } }
            : {}),
        },
      },
      { new: true },
    ).lean();

    if (!updatedPayment) {
      // Concurrent webhook/verify already flipped this order to paid
      const freshPayment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
      const userDoc = await User.findById(resolvedUserId)
        .select("name email companyName role organizationId isSuperAdmin approvalStatus plan subscriptionStatus planStartedAt planValidTill razorpayOrderId razorpayPaymentId")
        .lean();
      return {
        alreadyProcessed: true,
        payment: freshPayment,
        user: userDoc,
      };
    }
  } else {
    // Webhook arrived before local Payment row existed (rare race) -> create paid record
    updatedPayment = await Payment.create({
      userId: resolvedUserId,
      organizationId: resolvedOrgId,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      amount: PRO_PLAN_AMOUNT_PAISE,
      currency: PRO_PLAN_CURRENCY,
      plan: PRO_PLAN_ID,
      status: "paid",
      webhookEventId,
      method: method ? String(method).trim().toLowerCase() : null,
      paidAt: now,
      planStartedAt: nextStartedAt,
      planValidTill: nextValidTill,
      metadata,
    });
  }

  // None of these billing fields are in PROTECTED_SUPERADMIN_FIELDS
  const updatedUser = await User.findByIdAndUpdate(
    resolvedUserId,
    {
      $set: {
        plan: PRO_PLAN_ID,
        subscriptionStatus: "active",
        planStartedAt: nextStartedAt,
        planValidTill: nextValidTill,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
      },
    },
    { new: true },
  )
    .select(
      "name email companyName role organizationId isSuperAdmin approvalStatus " +
      "plan subscriptionStatus planStartedAt planValidTill razorpayOrderId razorpayPaymentId",
    )
    .lean();

  return {
    alreadyProcessed: false,
    payment: updatedPayment,
    user: updatedUser,
  };
};
