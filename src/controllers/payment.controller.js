import { env } from "../config/env.js";
import { Payment, PAYMENT_STATUSES } from "../models/payment.model.js";
import { User } from "../models/user.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { getEffectiveApprovalStatus } from "../utils/approval.util.js";
import {
  PRO_PLAN_AMOUNT_PAISE,
  PRO_PLAN_CURRENCY,
  PRO_PLAN_ID,
  computeNextPlanValidTill,
  formatSubscriptionSummary,
  hasActiveSubscription,
} from "../utils/subscription.util.js";
import {
  activateUserSubscription,
  createSubscriptionOrder,
  verifyPaymentSignature,
  verifyWebhookSignature,
} from "../services/razorpay.service.js";
import { logActivity } from "../services/activityLog.service.js";

const getRazorpayKeyId = () =>
  String(process.env.RAZORPAY_KEY_ID || env.razorpayKeyId || "").trim();

const formatPaymentRecord = (doc) => {
  const isPaidLike = doc.status === "paid" || doc.status === "captured";
  const paidAtDate = doc.paidAt ? new Date(doc.paidAt) : null;
  const validPaidAt = paidAtDate && !Number.isNaN(paidAtDate.getTime()) ? paidAtDate : null;
  const derivedStart = doc.planStartedAt || (isPaidLike && validPaidAt ? validPaidAt : null);
  const derivedValidTill =
    doc.planValidTill
    || (isPaidLike && validPaidAt ? computeNextPlanValidTill(null, validPaidAt) : null);

  return {
    id: String(doc._id),
    _id: doc._id,
    orderId: doc.razorpayOrderId || "",
    paymentId: doc.razorpayPaymentId || null,
    plan: doc.plan || PRO_PLAN_ID,
    amount: Number(doc.amount ?? PRO_PLAN_AMOUNT_PAISE),
    currency: String(doc.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    status: doc.status || "created",
    method: doc.method || doc.metadata?.method || null,
    createdAt: doc.createdAt || null,
    paidAt: doc.paidAt || null,
    planStartedAt: derivedStart,
    planValidTill: derivedValidTill,
    failureReason: doc.failureReason || doc.metadata?.errorDescription || null,
  };
};

export const getPaymentHistory = asyncHandler(async (req, res) => {
  const rawLimit = Number.parseInt(String(req.query.limit || "100"), 10);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 100;

  const email = String(req.user?.email || "").trim().toLowerCase();
  const isSuperAdmin = req.user?.isSuperAdmin === true && email === env.superAdminEmail;
  const scopeAll = isSuperAdmin && String(req.query.scope || "").trim().toLowerCase() === "all";

  const filter = scopeAll ? {} : { userId: req.user._id };

  const rawStatus = typeof req.query.status === "string"
    ? req.query.status.trim().toLowerCase()
    : "";
  if (rawStatus && rawStatus !== "all" && PAYMENT_STATUSES.includes(rawStatus)) {
    filter.status = rawStatus;
  }

  const records = await Payment.find(filter)
    .select(
      "userId organizationId razorpayOrderId razorpayPaymentId plan amount currency " +
      "status method paidAt planStartedAt planValidTill failureReason metadata createdAt updatedAt",
    )
    .sort({ createdAt: -1 })
    .limit(limit)
    .lean();

  res.status(200).json({
    success: true,
    payments: records.map(formatPaymentRecord),
  });
});

export const createOrder = asyncHandler(async (req, res) => {
  const approvalStatus = getEffectiveApprovalStatus(req.user);
  if (approvalStatus !== "approved") {
    throw new ApiError(403, "Your account must be approved before purchasing a subscription.");
  }

  const order = await createSubscriptionOrder({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    email: req.user.email,
  });

  await Payment.create({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    razorpayOrderId: order.id,
    amount: Number(order.amount ?? PRO_PLAN_AMOUNT_PAISE),
    currency: String(order.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    plan: PRO_PLAN_ID,
    status: "created",
    metadata: { receipt: order.receipt || null },
  });

  const userUpdate = { razorpayOrderId: order.id };
  if (!hasActiveSubscription(req.user)) {
    userUpdate.subscriptionStatus = "pending";
  }

  await User.findByIdAndUpdate(req.user._id, { $set: userUpdate });

  await logActivity({
    userId: req.user._id,
    action: "PAYMENT_ORDER_CREATED",
    category: "payment",
    status: "success",
    statusCode: 201,
    resource: "Payment",
    resourceId: order.id,
    description: `Created Razorpay order ${order.id} (₹499/month)`,
    metadata: { orderId: order.id, amount: order.amount, currency: order.currency, plan: PRO_PLAN_ID },
    req,
  });

  res.status(201).json({
    success: true,
    orderId: order.id,
    amount: Number(order.amount ?? PRO_PLAN_AMOUNT_PAISE),
    currency: String(order.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    keyId: getRazorpayKeyId(),
  });
});

export const verifyPayment = asyncHandler(async (req, res) => {
  const orderId = String(req.body.razorpay_order_id || "").trim();
  const paymentId = String(req.body.razorpay_payment_id || "").trim();
  const signature = String(req.body.razorpay_signature || "").trim();

  if (!orderId || !paymentId || !signature) {
    throw new ApiError(400, "razorpay_order_id, razorpay_payment_id, and razorpay_signature are required");
  }

  const isValid = verifyPaymentSignature({ orderId, paymentId, signature });
  if (!isValid) {
    await logActivity({
      userId: req.user._id,
      action: "PAYMENT_SIGNATURE_FAILED",
      category: "payment",
      status: "blocked",
      statusCode: 400,
      resource: "Payment",
      resourceId: orderId,
      description: `Invalid Razorpay signature for order ${orderId}`,
      metadata: { orderId, paymentId },
      req,
    });
    throw new ApiError(400, "Invalid payment signature");
  }

  const existingOrder = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existingOrder) {
    throw new ApiError(404, "Payment order not found");
  }
  if (String(existingOrder.userId) !== String(req.user._id)) {
    throw new ApiError(403, "Forbidden: payment order does not belong to this user");
  }

  const result = await activateUserSubscription({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    orderId,
    paymentId,
    method: typeof req.body.method === "string" ? req.body.method.trim().toLowerCase() : null,
    metadata: { verifiedVia: "client" },
  });

  await logActivity({
    userId: req.user._id,
    action: "PAYMENT_VERIFIED",
    category: "payment",
    status: "success",
    statusCode: 200,
    resource: "Payment",
    resourceId: orderId,
    description: result.alreadyProcessed
      ? `Payment already processed for order ${orderId}`
      : `Subscription activated via Razorpay payment ${paymentId}`,
    metadata: {
      orderId,
      paymentId,
      alreadyProcessed: result.alreadyProcessed,
      planValidTill: result.user?.planValidTill || null,
    },
    req,
  });

  const subscription = formatSubscriptionSummary(result.user);

  res.status(200).json({
    success: true,
    message: result.alreadyProcessed
      ? "Payment already verified."
      : "Payment verified and Pro subscription activated.",
    alreadyProcessed: result.alreadyProcessed,
    ...subscription,
    subscription,
    payment: {
      orderId,
      paymentId,
      amount: result.payment?.amount ?? PRO_PLAN_AMOUNT_PAISE,
      currency: result.payment?.currency || PRO_PLAN_CURRENCY,
      status: result.payment?.status || "paid",
      paidAt: result.payment?.paidAt || null,
      planStartedAt: result.payment?.planStartedAt || subscription.planStartedAt || null,
      planValidTill: result.payment?.planValidTill || subscription.planValidTill || null,
    },
  });
});

export const handleRazorpayWebhook = asyncHandler(async (req, res) => {
  const signature = String(req.headers["x-razorpay-signature"] || "").trim();
  const rawBody = Buffer.isBuffer(req.body) ? req.body : req.rawBody;

  if (!verifyWebhookSignature({ rawBody, signature })) {
    await logActivity({
      action: "PAYMENT_WEBHOOK_INVALID_SIGNATURE",
      category: "payment",
      status: "blocked",
      statusCode: 400,
      resource: "PaymentWebhook",
      description: "Rejected Razorpay webhook with invalid signature",
      req,
    });
    throw new ApiError(400, "Invalid webhook signature");
  }

  let eventPayload;
  try {
    eventPayload = JSON.parse(Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody || "{}"));
  } catch {
    throw new ApiError(400, "Invalid webhook JSON payload");
  }

  const eventName = String(eventPayload?.event || "").trim();
  const webhookEventId = String(req.headers["x-razorpay-event-id"] || eventPayload?.event_id || "").trim() || null;
  const paymentEntity = eventPayload?.payload?.payment?.entity || {};
  const orderId = String(paymentEntity.order_id || "").trim();
  const paymentId = String(paymentEntity.id || "").trim();

  if (eventName === "payment.captured" && orderId && paymentId) {
    const notes = paymentEntity.notes || {};
    const result = await activateUserSubscription({
      userId: notes.userId || null,
      organizationId: notes.organizationId || null,
      orderId,
      paymentId,
      webhookEventId,
      method: paymentEntity.method || null,
      metadata: {
        verifiedVia: "webhook",
        event: eventName,
        method: paymentEntity.method || null,
      },
    });

    await logActivity({
      userId: result.user?._id || notes.userId || null,
      organizationId: result.user?.organizationId || notes.organizationId || null,
      action: "PAYMENT_WEBHOOK_CAPTURED",
      category: "payment",
      status: "success",
      statusCode: 200,
      resource: "PaymentWebhook",
      resourceId: orderId,
      description: result.alreadyProcessed
        ? `Webhook payment.captured ignored (already paid): ${orderId}`
        : `Subscription activated via webhook payment.captured: ${paymentId}`,
      metadata: { orderId, paymentId, webhookEventId, alreadyProcessed: result.alreadyProcessed },
      req,
    });

    return res.status(200).json({
      success: true,
      received: true,
      handled: true,
      alreadyProcessed: result.alreadyProcessed,
    });
  }

  if (eventName === "payment.failed" && orderId) {
    const failureReason =
      String(paymentEntity.error_description || paymentEntity.error_reason || paymentEntity.error_code || "").trim()
      || null;
    await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $ne: "paid" } },
      {
        $set: {
          status: "failed",
          ...(paymentId ? { razorpayPaymentId: paymentId } : {}),
          ...(webhookEventId ? { webhookEventId } : {}),
          ...(paymentEntity.method ? { method: String(paymentEntity.method).trim().toLowerCase() } : {}),
          failureReason,
          metadata: {
            event: eventName,
            errorCode: paymentEntity.error_code || null,
            errorDescription: paymentEntity.error_description || null,
          },
        },
      },
    );

    await logActivity({
      action: "PAYMENT_WEBHOOK_FAILED",
      category: "payment",
      status: "failure",
      statusCode: 200,
      resource: "PaymentWebhook",
      resourceId: orderId,
      description: `Razorpay payment.failed recorded for order ${orderId}`,
      metadata: { orderId, paymentId, webhookEventId, errorDescription: paymentEntity.error_description || null },
      req,
    });

    return res.status(200).json({ success: true, received: true, handled: true });
  }

  return res.status(200).json({ success: true, received: true, handled: false });
});
