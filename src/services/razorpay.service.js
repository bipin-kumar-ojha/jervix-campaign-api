import crypto from "crypto";
import mongoose from "mongoose";
import Razorpay from "razorpay";
import { env } from "../config/env.js";
import { ApiError } from "../utils/ApiError.js";
import { Payment } from "../models/payment.model.js";
import { User } from "../models/user.model.js";
import {
  PRO_PLAN_AMOUNT_PAISE,
  PRO_PLAN_BASE_AMOUNT_PAISE,
  PRO_PLAN_CURRENCY,
  PRO_PLAN_GST_AMOUNT_PAISE,
  PRO_PLAN_GST_RATE_PERCENT,
  PRO_PLAN_ID,
  computeNextPlanValidTill,
} from "../utils/subscription.util.js";

let razorpayClient = null;

export const setRazorpayClientForTesting = (client) => {
  razorpayClient = client;
};

export const hasRazorpayClientOrKeys = () =>
  Boolean(
    razorpayClient
    || (
      String(process.env.RAZORPAY_KEY_ID || env.razorpayKeyId || "").trim()
      && String(process.env.RAZORPAY_KEY_SECRET || env.razorpayKeySecret || "").trim()
    ),
  );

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

export const extractRazorpayPaymentDetails = (entity = {}) => {
  if (!entity || typeof entity !== "object") return {};
  const card = entity.card && typeof entity.card === "object" ? entity.card : null;
  const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const cleanNum = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

  return {
    method: clean(entity.method)?.toLowerCase() || null,
    bank: clean(entity.bank),
    wallet: clean(entity.wallet),
    vpa: clean(entity.vpa),
    cardLast4: clean(card?.last4),
    cardNetwork: clean(card?.network),
    cardType: clean(card?.type),
    razorpayEmail: clean(entity.email)?.toLowerCase() || null,
    razorpayContact: clean(entity.contact),
    fee: cleanNum(entity.fee),
    tax: cleanNum(entity.tax),
    errorCode: clean(entity.error_code),
    errorDescription: clean(entity.error_description),
    errorStep: clean(entity.error_step),
    errorSource: clean(entity.error_source),
    errorReason: clean(entity.error_reason),
  };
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
      baseAmount: String(PRO_PLAN_BASE_AMOUNT_PAISE),
      gstRatePercent: String(PRO_PLAN_GST_RATE_PERCENT),
      gstAmount: String(PRO_PLAN_GST_AMOUNT_PAISE),
      totalAmount: String(PRO_PLAN_AMOUNT_PAISE),
    },
  });

  return order;
};

export const fetchRazorpayPayment = async (paymentId) => {
  const client = getRazorpayClient();
  if (typeof client.payments?.fetch !== "function") return null;
  return client.payments.fetch(paymentId);
};

export const fetchRazorpayOrderPayments = async (orderId) => {
  const client = getRazorpayClient();
  if (typeof client.orders?.fetchPayments !== "function") return [];
  const res = await client.orders.fetchPayments(orderId);
  return Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
};

const pickNonNullFields = (obj = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && v !== undefined && v !== "") {
      out[k] = v;
    }
  }
  return out;
};

export const addPaymentSecurityFlag = async (orderId, flag) => {
  if (!orderId || !flag) return;
  const canPersist =
    mongoose.connection.readyState === 1
    || Payment.updateOne !== mongoose.Model.updateOne;
  if (!canPersist) return;

  await Payment.updateOne(
    { razorpayOrderId: orderId },
    { $addToSet: { securityFlags: flag } },
  ).catch(() => null);
};

export const activateUserSubscription = async ({
  userId = null,
  organizationId = null,
  orderId,
  paymentId,
  webhookEventId = null,
  method = null,
  paidAmount = null,
  paidCurrency = null,
  verifiedVia = null,
  razorpayDetails = {},
  metadata = {},
}) => {
  const now = new Date();

  const existingPayment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  const resolvedUserId = existingPayment?.userId || userId;
  const resolvedOrgId = existingPayment?.organizationId || organizationId || null;

  if (!existingPayment && !resolvedUserId) {
    throw new ApiError(404, "Payment order not found");
  }

  // Prevent reusing the same razorpayPaymentId across different orders
  if (
    paymentId
    && (mongoose.connection.readyState === 1 || Payment.findOne !== mongoose.Model.findOne)
  ) {
    const reusedPayment = await Payment.findOne({ razorpayPaymentId: paymentId }).lean();
    if (reusedPayment && reusedPayment.razorpayOrderId !== orderId) {
      await addPaymentSecurityFlag(orderId, "PAYMENT_ID_REUSE_ATTEMPT");
      throw new ApiError(
        409,
        "Payment ID is already linked to a different order.",
        true,
        "PAYMENT_ID_REUSE",
      );
    }
  }

  // Strictly validate amount & currency when known
  const expectedAmount = Number(existingPayment?.amount ?? PRO_PLAN_AMOUNT_PAISE);
  const expectedCurrency = String(existingPayment?.currency || PRO_PLAN_CURRENCY).toUpperCase();
  if (paidAmount !== null && paidAmount !== undefined && Number.isFinite(Number(paidAmount))) {
    if (Number(paidAmount) !== expectedAmount) {
      await addPaymentSecurityFlag(orderId, "AMOUNT_MISMATCH");
      throw new ApiError(
        400,
        `Payment amount mismatch: expected ${expectedAmount} paise, got ${paidAmount} paise.`,
        true,
        "PAYMENT_AMOUNT_MISMATCH",
      );
    }
  }
  if (paidCurrency && String(paidCurrency).trim().toUpperCase() !== expectedCurrency) {
    await addPaymentSecurityFlag(orderId, "CURRENCY_MISMATCH");
    throw new ApiError(
      400,
      `Payment currency mismatch: expected ${expectedCurrency}, got ${paidCurrency}.`,
      true,
      "PAYMENT_CURRENCY_MISMATCH",
    );
  }

  // Already paid -> idempotent no-op (backfill missing validity fields for legacy paid rows)
  if (existingPayment && (existingPayment.status === "paid" || existingPayment.status === "captured")) {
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

  const forensicFields = pickNonNullFields({
    method: method ? String(method).trim().toLowerCase() : razorpayDetails?.method,
    bank: razorpayDetails?.bank,
    wallet: razorpayDetails?.wallet,
    vpa: razorpayDetails?.vpa,
    cardLast4: razorpayDetails?.cardLast4,
    cardNetwork: razorpayDetails?.cardNetwork,
    cardType: razorpayDetails?.cardType,
    razorpayEmail: razorpayDetails?.razorpayEmail,
    razorpayContact: razorpayDetails?.razorpayContact,
    fee: razorpayDetails?.fee,
    tax: razorpayDetails?.tax,
    verifiedVia,
  });

  let updatedPayment = null;
  if (existingPayment) {
    updatedPayment = await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $nin: ["paid", "captured"] } },
      {
        $set: {
          status: "paid",
          razorpayPaymentId: paymentId,
          paidAt: now,
          planStartedAt: nextStartedAt,
          planValidTill: nextValidTill,
          failureReason: null,
          ...forensicFields,
          ...(webhookEventId ? { webhookEventId } : {}),
          ...(Object.keys(metadata).length > 0
            ? { metadata: { ...(existingPayment.metadata || {}), ...metadata } }
            : {}),
        },
      },
      { new: true },
    ).lean();

    if (!updatedPayment) {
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
    updatedPayment = await Payment.create({
      userId: resolvedUserId,
      organizationId: resolvedOrgId,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      amount: PRO_PLAN_AMOUNT_PAISE,
      baseAmount: PRO_PLAN_BASE_AMOUNT_PAISE,
      gstRatePercent: PRO_PLAN_GST_RATE_PERCENT,
      gstAmount: PRO_PLAN_GST_AMOUNT_PAISE,
      currency: PRO_PLAN_CURRENCY,
      plan: PRO_PLAN_ID,
      status: "paid",
      webhookEventId,
      paidAt: now,
      planStartedAt: nextStartedAt,
      planValidTill: nextValidTill,
      ...forensicFields,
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

export const reconcileOrderWithRazorpay = async (orderId, { verifiedVia = "reconcile" } = {}) => {
  const existingPayment = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existingPayment) {
    throw new ApiError(404, "Payment order not found");
  }

  const now = new Date();
  const razorpayPayments = await fetchRazorpayOrderPayments(orderId);

  const captured = razorpayPayments.find((p) => p?.status === "captured");
  if (captured) {
    const details = extractRazorpayPaymentDetails(captured);
    const result = await activateUserSubscription({
      userId: existingPayment.userId,
      organizationId: existingPayment.organizationId,
      orderId,
      paymentId: captured.id,
      paidAmount: captured.amount,
      paidCurrency: captured.currency,
      verifiedVia,
      razorpayDetails: details,
      metadata: { reconciledAt: now.toISOString(), razorpayStatus: "captured" },
    });
    await Payment.updateOne({ razorpayOrderId: orderId }, { $set: { lastReconciledAt: now } }).catch(() => null);
    return { outcome: "captured", ...result };
  }

  const refunded = razorpayPayments.find((p) => p?.status === "refunded");
  if (refunded) {
    const details = extractRazorpayPaymentDetails(refunded);
    const updated = await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId },
      {
        $set: {
          status: "refunded",
          razorpayPaymentId: refunded.id,
          refundAmount: refunded.amount_refunded ?? refunded.amount ?? null,
          refundedAt: now,
          lastReconciledAt: now,
          ...pickNonNullFields(details),
        },
      },
      { new: true },
    ).lean();
    return { outcome: "refunded", alreadyProcessed: false, payment: updated, user: null };
  }

  const authorized = razorpayPayments.find((p) => p?.status === "authorized");
  if (authorized) {
    const details = extractRazorpayPaymentDetails(authorized);
    const updated = await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $nin: ["paid", "captured"] } },
      {
        $set: {
          status: "authorized",
          razorpayPaymentId: authorized.id,
          authorizedAt: now,
          lastReconciledAt: now,
          ...pickNonNullFields(details),
        },
      },
      { new: true },
    ).lean();
    return { outcome: "authorized", alreadyProcessed: false, payment: updated || existingPayment, user: null };
  }

  const failed = razorpayPayments
    .filter((p) => p?.status === "failed")
    .sort((a, b) => Number(b.created_at || 0) - Number(a.created_at || 0))[0];

  if (failed) {
    const details = extractRazorpayPaymentDetails(failed);
    const failureReason = details.errorDescription || details.errorReason || details.errorCode || "Payment failed";
    const updated = await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $nin: ["paid", "captured", "refunded"] } },
      {
        $set: {
          status: "failed",
          razorpayPaymentId: failed.id,
          failureReason,
          failedAt: now,
          lastReconciledAt: now,
          ...pickNonNullFields(details),
        },
      },
      { new: true },
    ).lean();
    return { outcome: "failed", alreadyProcessed: false, payment: updated || existingPayment, user: null };
  }

  await Payment.updateOne({ razorpayOrderId: orderId }, { $set: { lastReconciledAt: now } }).catch(() => null);
  return {
    outcome: razorpayPayments.length === 0 ? "no_payment_attempt" : "pending",
    alreadyProcessed: false,
    payment: existingPayment,
    user: null,
  };
};
