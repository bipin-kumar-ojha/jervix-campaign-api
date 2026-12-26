import mongoose from "mongoose";
import { env } from "../config/env.js";
import { Payment, PAYMENT_STATUSES } from "../models/payment.model.js";
import { PaymentEvent } from "../models/paymentEvent.model.js";
import { User } from "../models/user.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { getEffectiveApprovalStatus } from "../utils/approval.util.js";
import {
  PRO_PLAN_CURRENCY,
  PRO_PLAN_ID,
  computeNextPlanValidTill,
  formatSubscriptionSummary,
  getProPlanPricing,
  hasActiveSubscription,
  resolvePaymentBreakdown,
} from "../utils/subscription.util.js";
import {
  activateUserSubscription,
  addPaymentSecurityFlag,
  createSubscriptionOrder,
  extractRazorpayPaymentDetails,
  fetchRazorpayPayment,
  reconcileOrderWithRazorpay,
  verifyPaymentSignature,
  verifyWebhookSignature,
} from "../services/razorpay.service.js";
import {
  hasProcessedWebhookEvent,
  recordPaymentEvent,
} from "../services/paymentAudit.service.js";
import {
  buildBillingSnapshot,
  calculateGstBreakdown,
  generateInvoiceNumber,
  hasCompleteBillingProfile,
  normalizeBillingAddress,
  normalizeGstin,
  validateBillingProfile,
} from "../utils/billing.util.js";
import {
  buildInvoiceDataFromPayment,
  generateGstInvoicePdfBuffer,
} from "../services/invoicePdf.service.js";

const getRazorpayKeyId = () =>
  String(process.env.RAZORPAY_KEY_ID || env.razorpayKeyId || "").trim();

const getClientIp = (req) => {
  const forwarded = req?.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return String(req?.ip || req?.socket?.remoteAddress || "").trim();
};

const pickNonNull = (obj = {}) => {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && v !== undefined && v !== "") {
      out[k] = v;
    }
  }
  return out;
};

const formatPaymentRecord = (doc) => {
  const isPaidLike = doc.status === "paid" || doc.status === "captured";
  const paidAtDate = doc.paidAt ? new Date(doc.paidAt) : null;
  const validPaidAt = paidAtDate && !Number.isNaN(paidAtDate.getTime()) ? paidAtDate : null;
  const derivedStart = doc.planStartedAt || (isPaidLike && validPaidAt ? validPaidAt : null);
  const derivedValidTill =
    doc.planValidTill
    || (isPaidLike && validPaidAt ? computeNextPlanValidTill(null, validPaidAt) : null);
  const breakdown = resolvePaymentBreakdown(doc);
  const tax = calculateGstBreakdown({
    baseAmountPaise: breakdown.baseAmount,
    gstRatePercent: breakdown.gstRatePercent,
    billingStateCode: doc.billingAddress?.stateCode || "",
    billingState: doc.billingAddress?.state || "",
  });

  const taxType = doc.taxType && doc.taxType !== "UNSPECIFIED" ? doc.taxType : tax.taxType;
  const useStoredSplit =
    doc.taxType
    && doc.taxType !== "UNSPECIFIED"
    && (Number(doc.cgstAmount || 0) + Number(doc.sgstAmount || 0) + Number(doc.igstAmount || 0) === breakdown.gstAmount);

  return {
    id: String(doc._id),
    _id: doc._id,
    orderId: doc.razorpayOrderId || "",
    paymentId: doc.razorpayPaymentId || null,
    invoiceNumber:
      doc.invoiceNumber
      || (isPaidLike
        ? generateInvoiceNumber({
            orderId: doc.razorpayOrderId,
            paidAt: doc.paidAt,
            createdAt: doc.createdAt,
          })
        : null),
    plan: doc.plan || PRO_PLAN_ID,
    amount: breakdown.amount,
    baseAmount: breakdown.baseAmount,
    gstRatePercent: breakdown.gstRatePercent,
    gstAmount: breakdown.gstAmount,
    taxType,
    placeOfSupply: doc.placeOfSupply || tax.placeOfSupply || null,
    cgstRatePercent: useStoredSplit ? Number(doc.cgstRatePercent || 0) : tax.cgstRatePercent,
    cgstAmount: useStoredSplit ? Number(doc.cgstAmount || 0) : tax.cgstAmount,
    sgstRatePercent: useStoredSplit ? Number(doc.sgstRatePercent || 0) : tax.sgstRatePercent,
    sgstAmount: useStoredSplit ? Number(doc.sgstAmount || 0) : tax.sgstAmount,
    igstRatePercent: useStoredSplit ? Number(doc.igstRatePercent || 0) : tax.igstRatePercent,
    igstAmount: useStoredSplit ? Number(doc.igstAmount || 0) : tax.igstAmount,
    sacCode: doc.sacCode || "998314",
    supplierGstin: doc.supplierGstin || null,
    supplierStateCode: doc.supplierStateCode || "07",
    supplierAddress: doc.supplierAddress || null,
    buyerName: doc.buyerName || null,
    buyerCompany: doc.buyerCompany || null,
    buyerEmail: doc.buyerEmail || null,
    customerGstin: doc.customerGstin || null,
    billingAddress: doc.billingAddress ? normalizeBillingAddress(doc.billingAddress) : null,
    billingSnapshotAt: doc.billingSnapshotAt || null,
    currency: String(doc.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    status: doc.status || "created",
    method: doc.method || doc.metadata?.method || null,
    createdAt: doc.createdAt || null,
    paidAt: doc.paidAt || null,
    planStartedAt: derivedStart,
    planValidTill: derivedValidTill,
    failureReason: doc.failureReason || doc.metadata?.errorDescription || null,
    invoiceDownloaded: Boolean(doc.invoiceDownloaded),
    invoiceDownloadedAt: doc.invoiceDownloadedAt || null,
    invoiceDownloadCount: Number(doc.invoiceDownloadCount || 0),
    invoiceLastFormat: doc.invoiceLastFormat || null,
  };
};

export const getPricing = asyncHandler(async (req, res) => {
  const pricing = getProPlanPricing();
  const stateCode = typeof req.query?.stateCode === "string"
    ? req.query.stateCode.trim()
    : "";

  const payload = {
    success: true,
    plan: pricing.plan,
    currency: pricing.currency,
    amount: pricing.totalAmount,
    baseAmount: pricing.baseAmount,
    gstRatePercent: pricing.gstRatePercent,
    gstAmount: pricing.gstAmount,
    pricing: {
      baseAmount: pricing.baseAmount,
      baseAmountINR: pricing.baseAmountINR,
      gstRatePercent: pricing.gstRatePercent,
      gstAmount: pricing.gstAmount,
      gstAmountINR: pricing.gstAmountINR,
      totalAmount: pricing.totalAmount,
      totalAmountINR: pricing.totalAmountINR,
    },
  };

  if (stateCode) {
    payload.tax = calculateGstBreakdown({
      baseAmountPaise: pricing.baseAmount,
      gstRatePercent: pricing.gstRatePercent,
      billingStateCode: stateCode,
    });
  }

  res.status(200).json(payload);
});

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
      "userId organizationId razorpayOrderId razorpayPaymentId plan " +
      "amount baseAmount gstRatePercent gstAmount currency " +
      "taxType placeOfSupply cgstRatePercent cgstAmount sgstRatePercent sgstAmount igstRatePercent igstAmount " +
      "invoiceNumber sacCode supplierGstin supplierStateCode supplierAddress " +
      "buyerName buyerCompany buyerEmail customerGstin billingAddress billingSnapshotAt " +
      "status method paidAt planStartedAt planValidTill failureReason " +
      "invoiceDownloaded invoiceDownloadedAt invoiceDownloadCount invoiceLastFormat " +
      "metadata createdAt updatedAt",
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
    await recordPaymentEvent({
      userId: req.user._id,
      eventType: "PAYMENT_ORDER_BLOCKED_UNAPPROVED",
      source: "client",
      severity: "warning",
      status: "blocked",
      message: `Unapproved user ${req.user.email} attempted to create a Razorpay order`,
      req,
    });
    throw new ApiError(403, "Your account must be approved before purchasing a subscription.");
  }

  const hasBodyBillingAddress = req.body?.billingAddress !== undefined;
  const hasBodyGstin = req.body?.customerGstin !== undefined;

  let effectiveAddress = normalizeBillingAddress(req.user.billingAddress);
  let effectiveGstin = normalizeGstin(req.user.customerGstin);

  if (hasBodyBillingAddress || hasBodyGstin) {
    if (hasBodyBillingAddress) {
      effectiveAddress = normalizeBillingAddress(req.body.billingAddress);
    }
    if (hasBodyGstin) {
      effectiveGstin = normalizeGstin(req.body.customerGstin);
    }
    const check = validateBillingProfile({
      billingAddress: effectiveAddress,
      customerGstin: effectiveGstin,
    });
    if (hasBodyBillingAddress && !check.complete) {
      throw new ApiError(400, check.errors.join(" "), true, "INVALID_BILLING_PROFILE");
    }
    if (!hasBodyBillingAddress && hasBodyGstin) {
      const gstErrors = check.errors.filter((e) => e.toLowerCase().includes("gstin"));
      if (gstErrors.length > 0) {
        throw new ApiError(400, gstErrors.join(" "), true, "INVALID_GSTIN");
      }
    }
    effectiveAddress = check.billingAddress;
    effectiveGstin = check.customerGstin;
  }

  const profileCheck = validateBillingProfile({
    billingAddress: effectiveAddress,
    customerGstin: effectiveGstin,
  });

  const order = await createSubscriptionOrder({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    email: req.user.email,
  });

  const pricing = getProPlanPricing();
  const orderAmount = Number(order.amount ?? pricing.totalAmount);
  const tax = calculateGstBreakdown({
    baseAmountPaise: pricing.baseAmount,
    gstRatePercent: pricing.gstRatePercent,
    billingStateCode: effectiveAddress.stateCode,
    billingState: effectiveAddress.state,
  });
  const billingSnapshot = buildBillingSnapshot({
    user: req.user,
    billingAddress: effectiveAddress,
    customerGstin: effectiveGstin,
  });
  const invoiceNumber = generateInvoiceNumber({
    orderId: order.id,
    createdAt: new Date(),
  });
  const now = new Date();

  const createdPayment = await Payment.create({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    razorpayOrderId: order.id,
    invoiceNumber,
    amount: orderAmount,
    baseAmount: pricing.baseAmount,
    gstRatePercent: pricing.gstRatePercent,
    gstAmount: pricing.gstAmount,
    taxType: tax.taxType,
    placeOfSupply: tax.placeOfSupply,
    cgstRatePercent: tax.cgstRatePercent,
    cgstAmount: tax.cgstAmount,
    sgstRatePercent: tax.sgstRatePercent,
    sgstAmount: tax.sgstAmount,
    igstRatePercent: tax.igstRatePercent,
    igstAmount: tax.igstAmount,
    supplierGstin: billingSnapshot.supplierGstin,
    supplierStateCode: billingSnapshot.supplierStateCode,
    supplierAddress: billingSnapshot.supplierAddress,
    sacCode: billingSnapshot.sacCode,
    buyerName: billingSnapshot.buyerName,
    buyerCompany: billingSnapshot.buyerCompany,
    buyerEmail: billingSnapshot.buyerEmail,
    customerGstin: billingSnapshot.customerGstin,
    billingAddress: profileCheck.complete ? billingSnapshot.billingAddress : effectiveAddress,
    billingSnapshotAt: profileCheck.complete ? now : null,
    currency: String(order.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    plan: PRO_PLAN_ID,
    status: "created",
    receipt: order.receipt || null,
    ip: getClientIp(req),
    userAgent: String(req.headers?.["user-agent"] || "").trim(),
    metadata: {
      receipt: order.receipt || null,
      baseAmount: pricing.baseAmount,
      gstRatePercent: pricing.gstRatePercent,
      gstAmount: pricing.gstAmount,
      totalAmount: orderAmount,
      taxType: tax.taxType,
      placeOfSupply: tax.placeOfSupply,
      cgstAmount: tax.cgstAmount,
      sgstAmount: tax.sgstAmount,
      igstAmount: tax.igstAmount,
    },
  });

  const userUpdate = { razorpayOrderId: order.id };
  if (!hasActiveSubscription(req.user)) {
    userUpdate.subscriptionStatus = "pending";
  }

  await User.findByIdAndUpdate(req.user._id, { $set: userUpdate });

  await recordPaymentEvent({
    payment: createdPayment?._id || null,
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    razorpayOrderId: order.id,
    eventType: "PAYMENT_ORDER_CREATED",
    source: "client",
    severity: "info",
    status: "created",
    amount: orderAmount,
    currency: String(order.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    message: `Created Razorpay order ${order.id} (₹${pricing.baseAmountINR} + ${pricing.gstRatePercent}% GST ₹${pricing.gstAmountINR} = ₹${pricing.totalAmountINR}/month)`,
    payload: {
      receipt: order.receipt || null,
      baseAmount: pricing.baseAmount,
      gstRatePercent: pricing.gstRatePercent,
      gstAmount: pricing.gstAmount,
      totalAmount: orderAmount,
      taxType: tax.taxType,
      placeOfSupply: tax.placeOfSupply,
      cgstAmount: tax.cgstAmount,
      sgstAmount: tax.sgstAmount,
      igstAmount: tax.igstAmount,
      plan: PRO_PLAN_ID,
    },
    req,
  });

  res.status(201).json({
    success: true,
    orderId: order.id,
    invoiceNumber,
    amount: orderAmount,
    baseAmount: pricing.baseAmount,
    gstRatePercent: pricing.gstRatePercent,
    gstAmount: pricing.gstAmount,
    taxType: tax.taxType,
    placeOfSupply: tax.placeOfSupply,
    cgstRatePercent: tax.cgstRatePercent,
    cgstAmount: tax.cgstAmount,
    sgstRatePercent: tax.sgstRatePercent,
    sgstAmount: tax.sgstAmount,
    igstRatePercent: tax.igstRatePercent,
    igstAmount: tax.igstAmount,
    currency: String(order.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    keyId: getRazorpayKeyId(),
    pricing,
    billingProfileComplete: profileCheck.complete,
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
    await addPaymentSecurityFlag(orderId, "INVALID_SIGNATURE");
    await recordPaymentEvent({
      userId: req.user._id,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      eventType: "PAYMENT_SIGNATURE_FAILED",
      source: "client",
      severity: "critical",
      status: "blocked",
      message: `Invalid Razorpay signature submitted by ${req.user.email} for order ${orderId}`,
      payload: { orderId, paymentId, email: req.user.email },
      req,
      alertAdmin: true,
    });
    throw new ApiError(400, "Invalid payment signature");
  }

  const existingOrder = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existingOrder) {
    await recordPaymentEvent({
      userId: req.user._id,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      eventType: "PAYMENT_ORDER_NOT_FOUND",
      source: "client",
      severity: "critical",
      status: "blocked",
      message: `Verify attempt for unknown order ${orderId} by ${req.user.email}`,
      payload: { orderId, paymentId, email: req.user.email },
      req,
      alertAdmin: true,
    });
    throw new ApiError(404, "Payment order not found");
  }
  if (String(existingOrder.userId) !== String(req.user._id)) {
    await addPaymentSecurityFlag(orderId, "OWNERSHIP_HIJACK_ATTEMPT");
    await recordPaymentEvent({
      payment: existingOrder._id || null,
      userId: req.user._id,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      eventType: "PAYMENT_HIJACK_ATTEMPT",
      source: "client",
      severity: "critical",
      status: "blocked",
      message: `User ${req.user.email} attempted to claim order ${orderId} belonging to another user`,
      payload: { orderId, paymentId, ownerUserId: String(existingOrder.userId), attackerEmail: req.user.email },
      req,
      alertAdmin: true,
    });
    throw new ApiError(403, "Forbidden: payment order does not belong to this user");
  }

  // Server-to-server cross-check against Razorpay API when client is configured
  let fetchedDetails = {};
  let paidAmount = null;
  let paidCurrency = null;
  try {
    const rzpPayment = await fetchRazorpayPayment(paymentId);
    if (rzpPayment) {
      if (rzpPayment.order_id && String(rzpPayment.order_id) !== orderId) {
        await addPaymentSecurityFlag(orderId, "ORDER_ID_MISMATCH");
        await recordPaymentEvent({
          payment: existingOrder._id || null,
          userId: req.user._id,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          eventType: "PAYMENT_ORDER_MISMATCH",
          source: "client",
          severity: "critical",
          status: "blocked",
          message: `Payment ${paymentId} belongs to Razorpay order ${rzpPayment.order_id}, not ${orderId}`,
          payload: { expectedOrderId: orderId, actualOrderId: rzpPayment.order_id, email: req.user.email },
          req,
          alertAdmin: true,
        });
        throw new ApiError(400, "Payment does not match the specified order.", true, "ORDER_MISMATCH");
      }
      paidAmount = rzpPayment.amount;
      paidCurrency = rzpPayment.currency;
      fetchedDetails = extractRazorpayPaymentDetails(rzpPayment);

      if (rzpPayment.status && rzpPayment.status === "failed") {
        await recordPaymentEvent({
          payment: existingOrder._id || null,
          userId: req.user._id,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          eventType: "PAYMENT_VERIFY_REJECTED_FAILED",
          source: "client",
          severity: "warning",
          status: "failed",
          amount: rzpPayment.amount,
          currency: rzpPayment.currency,
          message: `Razorpay reports payment ${paymentId} failed: ${fetchedDetails.errorDescription || "unknown"}`,
          payload: fetchedDetails,
          req,
        });
        throw new ApiError(400, fetchedDetails.errorDescription || "Payment failed at Razorpay.");
      }
      if (rzpPayment.status && rzpPayment.status === "authorized") {
        await Payment.updateOne(
          { razorpayOrderId: orderId, status: { $nin: ["paid", "captured"] } },
          {
            $set: {
              status: "authorized",
              razorpayPaymentId: paymentId,
              authorizedAt: new Date(),
              ...pickNonNull(fetchedDetails),
            },
          },
        ).catch(() => null);
        await recordPaymentEvent({
          payment: existingOrder._id || null,
          userId: req.user._id,
          razorpayOrderId: orderId,
          razorpayPaymentId: paymentId,
          eventType: "PAYMENT_AUTHORIZED_PENDING_CAPTURE",
          source: "client",
          severity: "warning",
          status: "authorized",
          amount: rzpPayment.amount,
          currency: rzpPayment.currency,
          message: `Payment ${paymentId} is authorized (amount may be held) and awaiting capture`,
          payload: fetchedDetails,
          req,
          alertAdmin: true,
        });
        throw new ApiError(
          202,
          "Payment is authorized and awaiting confirmation. Your plan will activate automatically once captured.",
          true,
          "PAYMENT_PENDING_CAPTURE",
        );
      }
    }
  } catch (err) {
    if (err instanceof ApiError) throw err;
    // In tests or brief Razorpay GET hiccups, HMAC signature already passed —
    // log warning so webhook/reconcile can audit later.
    await recordPaymentEvent({
      payment: existingOrder._id || null,
      userId: req.user._id,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      eventType: "PAYMENT_RAZORPAY_FETCH_SKIPPED",
      source: "client",
      severity: "warning",
      status: "info",
      message: `Could not cross-fetch payment ${paymentId} from Razorpay API: ${err.message}`,
      req,
    });
  }

  let result;
  try {
    result = await activateUserSubscription({
      userId: req.user._id,
      organizationId: req.user.organizationId || null,
      orderId,
      paymentId,
      method: typeof req.body.method === "string" ? req.body.method.trim().toLowerCase() : null,
      paidAmount,
      paidCurrency,
      verifiedVia: "client",
      razorpayDetails: fetchedDetails,
      metadata: { verifiedVia: "client" },
    });
  } catch (err) {
    if (err?.code === "PAYMENT_AMOUNT_MISMATCH" || err?.code === "PAYMENT_CURRENCY_MISMATCH" || err?.code === "PAYMENT_ID_REUSE") {
      await recordPaymentEvent({
        payment: existingOrder._id || null,
        userId: req.user._id,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        eventType: err.code,
        source: "client",
        severity: "critical",
        status: "blocked",
        amount: typeof paidAmount === "number" ? paidAmount : null,
        currency: paidCurrency || "INR",
        message: err.message,
        payload: { orderId, paymentId, paidAmount, paidCurrency, email: req.user.email },
        req,
        alertAdmin: true,
      });
    }
    throw err;
  }

  await recordPaymentEvent({
    payment: result.payment?._id || existingOrder._id || null,
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
    eventType: result.alreadyProcessed ? "PAYMENT_VERIFY_DUPLICATE" : "PAYMENT_VERIFIED",
    source: "client",
    severity: "info",
    status: "paid",
    amount: result.payment?.amount ?? existingOrder.amount,
    currency: result.payment?.currency || PRO_PLAN_CURRENCY,
    message: result.alreadyProcessed
      ? `Payment already processed for order ${orderId}`
      : `Subscription activated via Razorpay payment ${paymentId}`,
    payload: {
      alreadyProcessed: result.alreadyProcessed,
      method: result.payment?.method || fetchedDetails.method || null,
      vpa: result.payment?.vpa || fetchedDetails.vpa || null,
      planValidTill: result.user?.planValidTill || null,
    },
    req,
  });

  const subscription = formatSubscriptionSummary(result.user);
  const breakdown = resolvePaymentBreakdown(result.payment || {});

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
      amount: breakdown.amount,
      baseAmount: breakdown.baseAmount,
      gstRatePercent: breakdown.gstRatePercent,
      gstAmount: breakdown.gstAmount,
      currency: result.payment?.currency || PRO_PLAN_CURRENCY,
      status: result.payment?.status || "paid",
      method: result.payment?.method || fetchedDetails.method || null,
      paidAt: result.payment?.paidAt || null,
      planStartedAt: result.payment?.planStartedAt || subscription.planStartedAt || null,
      planValidTill: result.payment?.planValidTill || subscription.planValidTill || null,
    },
  });
});

export const reconcileOwnOrder = asyncHandler(async (req, res) => {
  const orderId = String(req.body.orderId || req.body.razorpay_order_id || req.user?.razorpayOrderId || "").trim();
  if (!orderId) {
    throw new ApiError(400, "orderId is required");
  }

  const existingOrder = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existingOrder) {
    throw new ApiError(404, "Payment order not found");
  }
  if (String(existingOrder.userId) !== String(req.user._id)) {
    await addPaymentSecurityFlag(orderId, "OWNERSHIP_HIJACK_ATTEMPT");
    await recordPaymentEvent({
      payment: existingOrder._id || null,
      userId: req.user._id,
      razorpayOrderId: orderId,
      eventType: "PAYMENT_RECONCILE_HIJACK_ATTEMPT",
      source: "client",
      severity: "critical",
      status: "blocked",
      message: `User ${req.user.email} tried to reconcile order ${orderId} belonging to another user`,
      req,
      alertAdmin: true,
    });
    throw new ApiError(403, "Forbidden: payment order does not belong to this user");
  }

  const result = await reconcileOrderWithRazorpay(orderId, { verifiedVia: "client_reconcile" });

  await recordPaymentEvent({
    payment: existingOrder._id || null,
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    razorpayOrderId: orderId,
    razorpayPaymentId: result.payment?.razorpayPaymentId || "",
    eventType: "PAYMENT_RECONCILED",
    source: "reconcile",
    severity: result.outcome === "authorized" ? "warning" : "info",
    status: result.outcome,
    amount: result.payment?.amount ?? existingOrder.amount,
    currency: result.payment?.currency || PRO_PLAN_CURRENCY,
    message: `Self-reconcile for order ${orderId}: outcome=${result.outcome}`,
    payload: { outcome: result.outcome, alreadyProcessed: result.alreadyProcessed },
    req,
  });

  const userDoc = result.user || await User.findById(req.user._id)
    .select("plan subscriptionStatus planStartedAt planValidTill")
    .lean();
  const subscription = formatSubscriptionSummary(userDoc);

  res.status(200).json({
    success: true,
    outcome: result.outcome,
    alreadyProcessed: Boolean(result.alreadyProcessed),
    ...subscription,
    subscription,
    payment: result.payment ? formatPaymentRecord(result.payment) : null,
  });
});

export const handleRazorpayWebhook = asyncHandler(async (req, res) => {
  const signature = String(req.headers["x-razorpay-signature"] || "").trim();
  const rawBody = Buffer.isBuffer(req.body) ? req.body : req.rawBody;

  if (!verifyWebhookSignature({ rawBody, signature })) {
    await recordPaymentEvent({
      eventType: "PAYMENT_WEBHOOK_INVALID_SIGNATURE",
      source: "webhook",
      severity: "critical",
      status: "blocked",
      message: "Rejected Razorpay webhook with invalid signature",
      req,
      alertAdmin: true,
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

  // Replay protection: ignore already-processed webhook event IDs
  if (webhookEventId && await hasProcessedWebhookEvent(webhookEventId)) {
    return res.status(200).json({
      success: true,
      received: true,
      handled: true,
      duplicate: true,
    });
  }

  const paymentEntity = eventPayload?.payload?.payment?.entity || {};
  const orderEntity = eventPayload?.payload?.order?.entity || {};
  const refundEntity = eventPayload?.payload?.refund?.entity || {};
  const disputeEntity = eventPayload?.payload?.dispute?.entity || {};

  const orderId = String(paymentEntity.order_id || orderEntity.id || "").trim();
  const paymentId = String(paymentEntity.id || refundEntity.payment_id || disputeEntity.payment_id || "").trim();
  const details = extractRazorpayPaymentDetails(paymentEntity);
  const notes = paymentEntity.notes || orderEntity.notes || {};

  // 1. Captured / Order Paid -> Activate idempotently with amount & currency checks
  if ((eventName === "payment.captured" || eventName === "order.paid") && orderId && paymentId) {
    try {
      const result = await activateUserSubscription({
        userId: notes.userId || null,
        organizationId: notes.organizationId || null,
        orderId,
        paymentId,
        webhookEventId,
        method: details.method,
        paidAmount: paymentEntity.amount ?? orderEntity.amount_paid ?? null,
        paidCurrency: paymentEntity.currency || orderEntity.currency || null,
        verifiedVia: "webhook",
        razorpayDetails: details,
        metadata: {
          verifiedVia: "webhook",
          event: eventName,
          method: details.method,
        },
      });

      await recordPaymentEvent({
        payment: result.payment?._id || null,
        userId: result.user?._id || notes.userId || null,
        organizationId: result.user?.organizationId || notes.organizationId || null,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        webhookEventId,
        eventType: eventName === "order.paid" ? "PAYMENT_WEBHOOK_ORDER_PAID" : "PAYMENT_WEBHOOK_CAPTURED",
        source: "webhook",
        severity: "info",
        status: "paid",
        amount: paymentEntity.amount ?? result.payment?.amount ?? null,
        currency: paymentEntity.currency || PRO_PLAN_CURRENCY,
        message: result.alreadyProcessed
          ? `Webhook ${eventName} ignored (already paid): ${orderId}`
          : `Subscription activated via webhook ${eventName}: ${paymentId}`,
        payload: { event: eventName, alreadyProcessed: result.alreadyProcessed, ...details },
        req,
      });

      return res.status(200).json({
        success: true,
        received: true,
        handled: true,
        alreadyProcessed: result.alreadyProcessed,
      });
    } catch (err) {
      await recordPaymentEvent({
        userId: notes.userId || null,
        organizationId: notes.organizationId || null,
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        webhookEventId,
        eventType: err?.code || "PAYMENT_WEBHOOK_CAPTURE_ERROR",
        source: "webhook",
        severity: "critical",
        status: "blocked",
        amount: typeof paymentEntity.amount === "number" ? paymentEntity.amount : null,
        currency: paymentEntity.currency || "INR",
        message: `Webhook ${eventName} failed validation: ${err.message}`,
        payload: { event: eventName, ...details, error: err.message },
        req,
        alertAdmin: true,
      });
      throw err;
    }
  }

  // 2. Authorized (money held/deducted, awaiting capture!)
  if (eventName === "payment.authorized" && orderId) {
    await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $nin: ["paid", "captured", "refunded"] } },
      {
        $set: {
          status: "authorized",
          ...(paymentId ? { razorpayPaymentId: paymentId } : {}),
          ...(webhookEventId ? { webhookEventId } : {}),
          authorizedAt: new Date(),
          ...pickNonNull(details),
        },
      },
    );

    await recordPaymentEvent({
      userId: notes.userId || null,
      organizationId: notes.organizationId || null,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      webhookEventId,
      eventType: "PAYMENT_WEBHOOK_AUTHORIZED",
      source: "webhook",
      severity: "warning",
      status: "authorized",
      amount: typeof paymentEntity.amount === "number" ? paymentEntity.amount : null,
      currency: paymentEntity.currency || "INR",
      message: `Payment ${paymentId} authorized (money deducted/held, awaiting capture) for order ${orderId}`,
      payload: { event: eventName, ...details },
      req,
    });

    return res.status(200).json({ success: true, received: true, handled: true });
  }

  // 3. Failed payment -> save full error forensics (never downgrade paid!)
  if (eventName === "payment.failed" && orderId) {
    const failureReason =
      details.errorDescription || details.errorReason || details.errorCode || null;

    await Payment.findOneAndUpdate(
      { razorpayOrderId: orderId, status: { $nin: ["paid", "captured", "refunded"] } },
      {
        $set: {
          status: "failed",
          ...(paymentId ? { razorpayPaymentId: paymentId } : {}),
          ...(webhookEventId ? { webhookEventId } : {}),
          failureReason,
          failedAt: new Date(),
          ...pickNonNull(details),
          metadata: {
            event: eventName,
            errorCode: details.errorCode,
            errorDescription: details.errorDescription,
            errorStep: details.errorStep,
            errorSource: details.errorSource,
            errorReason: details.errorReason,
          },
        },
      },
    );

    await recordPaymentEvent({
      userId: notes.userId || null,
      organizationId: notes.organizationId || null,
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      webhookEventId,
      eventType: "PAYMENT_WEBHOOK_FAILED",
      source: "webhook",
      severity: "warning",
      status: "failed",
      amount: typeof paymentEntity.amount === "number" ? paymentEntity.amount : null,
      currency: paymentEntity.currency || "INR",
      message: `Razorpay payment.failed for order ${orderId}: ${failureReason || "unknown"}`,
      payload: { event: eventName, ...details },
      req,
    });

    return res.status(200).json({ success: true, received: true, handled: true });
  }

  // 4. Refunds -> track refund details & alert admin
  if ((eventName === "refund.created" || eventName === "refund.processed") && paymentId) {
    const updated = await Payment.findOneAndUpdate(
      { razorpayPaymentId: paymentId },
      {
        $set: {
          status: "refunded",
          refundId: refundEntity.id || null,
          refundAmount: typeof refundEntity.amount === "number" ? refundEntity.amount : null,
          refundStatus: refundEntity.status || (eventName === "refund.processed" ? "processed" : "created"),
          refundedAt: new Date(),
          ...(webhookEventId ? { webhookEventId } : {}),
        },
      },
      { new: true },
    ).lean();

    await recordPaymentEvent({
      payment: updated?._id || null,
      userId: updated?.userId || notes.userId || null,
      organizationId: updated?.organizationId || notes.organizationId || null,
      razorpayOrderId: updated?.razorpayOrderId || orderId,
      razorpayPaymentId: paymentId,
      webhookEventId,
      eventType: `PAYMENT_WEBHOOK_${eventName.replace(".", "_").toUpperCase()}`,
      source: "webhook",
      severity: "critical",
      status: "refunded",
      amount: typeof refundEntity.amount === "number" ? refundEntity.amount : null,
      currency: refundEntity.currency || "INR",
      message: `Refund ${refundEntity.id || ""} (${eventName}) for payment ${paymentId}`,
      payload: { event: eventName, refundId: refundEntity.id, amount: refundEntity.amount, status: refundEntity.status },
      req,
      alertAdmin: true,
    });

    return res.status(200).json({ success: true, received: true, handled: true });
  }

  // 5. Disputes / chargebacks -> flag payment & alert admin immediately
  if (eventName.startsWith("payment.dispute.") && paymentId) {
    const disputeWon = eventName === "payment.dispute.won";
    const updated = await Payment.findOneAndUpdate(
      { razorpayPaymentId: paymentId },
      {
        $set: {
          disputed: !disputeWon,
          disputeId: disputeEntity.id || null,
          disputeStatus: disputeEntity.status || eventName.split(".").pop(),
          disputeReason: disputeEntity.reason_code || disputeEntity.reason_description || null,
          ...(!disputeWon ? { status: "disputed" } : {}),
        },
        ...(!disputeWon ? { $addToSet: { securityFlags: "DISPUTE_OPENED" } } : {}),
      },
      { new: true },
    ).lean();

    await recordPaymentEvent({
      payment: updated?._id || null,
      userId: updated?.userId || null,
      organizationId: updated?.organizationId || null,
      razorpayOrderId: updated?.razorpayOrderId || orderId,
      razorpayPaymentId: paymentId,
      webhookEventId,
      eventType: `PAYMENT_WEBHOOK_${eventName.replace(/\./g, "_").toUpperCase()}`,
      source: "webhook",
      severity: "critical",
      status: disputeWon ? "paid" : "disputed",
      amount: typeof disputeEntity.amount === "number" ? disputeEntity.amount : null,
      currency: disputeEntity.currency || "INR",
      message: `Razorpay dispute event ${eventName} for payment ${paymentId}`,
      payload: { event: eventName, disputeId: disputeEntity.id, reason: disputeEntity.reason_code || null, status: disputeEntity.status },
      req,
      alertAdmin: true,
    });

    return res.status(200).json({ success: true, received: true, handled: true });
  }

  // Record any unhandled event for audit visibility
  await recordPaymentEvent({
    userId: notes.userId || null,
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
    webhookEventId,
    eventType: "PAYMENT_WEBHOOK_UNHANDLED",
    source: "webhook",
    severity: "info",
    status: eventName || "unknown",
    message: `Received unhandled Razorpay webhook event: ${eventName || "unknown"}`,
    payload: { event: eventName },
    req,
  });

  return res.status(200).json({ success: true, received: true, handled: false });
});

const resolveAndFreezePaymentInvoice = async (existingPayment, reqUser) => {
  const email = String(reqUser?.email || "").trim().toLowerCase();
  const isSuperAdmin = reqUser?.isSuperAdmin === true && email === env.superAdminEmail;
  const isOwner = String(existingPayment.userId) === String(reqUser._id);

  if (!isOwner && !isSuperAdmin) {
    throw new ApiError(403, "Forbidden: invoice does not belong to this user");
  }

  const isPaidLike = existingPayment.status === "paid" || existingPayment.status === "captured";
  if (!isPaidLike) {
    throw new ApiError(
      400,
      "GST tax invoice is available only for paid or captured orders.",
      true,
      "PAYMENT_NOT_PAID",
    );
  }

  const hasFrozenSnapshot = hasCompleteBillingProfile({
    billingAddress: existingPayment.billingAddress,
    customerGstin: existingPayment.customerGstin,
  });

  if (hasFrozenSnapshot) {
    return {
      isOwner,
      isSuperAdmin,
      payment: existingPayment,
      invoice: buildInvoiceDataFromPayment(existingPayment, null),
    };
  }

  const ownerDoc = isOwner
    ? reqUser
    : await User.findById(existingPayment.userId)
      .select("name email companyName billingAddress customerGstin")
      .lean();

  const check = validateBillingProfile({
    billingAddress: ownerDoc?.billingAddress,
    customerGstin: ownerDoc?.customerGstin,
  });

  if (!check.complete) {
    const err = new ApiError(
      400,
      "Please complete your billing address (line1, city, state, stateCode, pincode) before generating your GST invoice.",
      true,
      "BILLING_PROFILE_INCOMPLETE",
    );
    err.details = { missingFields: check.missingFields, errors: check.errors };
    throw err;
  }

  const baseBreakdown = resolvePaymentBreakdown(existingPayment);
  const tax = calculateGstBreakdown({
    baseAmountPaise: baseBreakdown.baseAmount,
    gstRatePercent: baseBreakdown.gstRatePercent,
    billingStateCode: check.billingAddress.stateCode,
    billingState: check.billingAddress.state,
  });
  const snapshot = buildBillingSnapshot({
    user: ownerDoc,
    billingAddress: check.billingAddress,
    customerGstin: check.customerGstin,
  });
  const now = new Date();
  const invoiceNumber =
    existingPayment.invoiceNumber
    || generateInvoiceNumber({
      orderId: existingPayment.razorpayOrderId,
      paidAt: existingPayment.paidAt,
      createdAt: existingPayment.createdAt,
    });

  const freezeFields = {
    invoiceNumber,
    ...snapshot,
    billingSnapshotAt: now,
    taxType: tax.taxType,
    placeOfSupply: tax.placeOfSupply,
    cgstRatePercent: tax.cgstRatePercent,
    cgstAmount: tax.cgstAmount,
    sgstRatePercent: tax.sgstRatePercent,
    sgstAmount: tax.sgstAmount,
    igstRatePercent: tax.igstRatePercent,
    igstAmount: tax.igstAmount,
  };

  const frozen = await Payment.findOneAndUpdate(
    { razorpayOrderId: existingPayment.razorpayOrderId },
    { $set: freezeFields },
    { new: true },
  ).lean();

  const mergedPayment = frozen || { ...existingPayment, ...freezeFields };

  return {
    isOwner,
    isSuperAdmin,
    payment: mergedPayment,
    invoice: buildInvoiceDataFromPayment(mergedPayment, ownerDoc),
  };
};

export const getInvoiceJson = asyncHandler(async (req, res) => {
  const orderId = String(req.params.orderId || "").trim();
  if (!orderId) {
    throw new ApiError(400, "orderId is required");
  }

  const existing = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existing) {
    throw new ApiError(404, "Payment order not found");
  }

  const { invoice } = await resolveAndFreezePaymentInvoice(existing, req.user);

  res.status(200).json({
    success: true,
    invoice,
  });
});

export const downloadInvoicePdf = asyncHandler(async (req, res) => {
  const orderId = String(req.params.orderId || "").trim();
  if (!orderId) {
    throw new ApiError(400, "orderId is required");
  }

  const existing = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existing) {
    throw new ApiError(404, "Payment order not found");
  }

  const { isOwner, isSuperAdmin, payment, invoice } = await resolveAndFreezePaymentInvoice(
    existing,
    req.user,
  );
  const pdfBuffer = generateGstInvoicePdfBuffer(invoice);

  const email = String(req.user?.email || "").trim().toLowerCase();
  const now = new Date();
  await Payment.findOneAndUpdate(
    { razorpayOrderId: orderId },
    {
      $set: {
        invoiceDownloaded: true,
        invoiceDownloadedAt: now,
        invoiceLastFormat: "pdf",
        invoiceLastDownloadedBy: email || null,
      },
      $inc: { invoiceDownloadCount: 1 },
    },
    { new: true },
  ).lean();

  await recordPaymentEvent({
    payment: payment._id || null,
    userId: payment.userId,
    organizationId: payment.organizationId || null,
    razorpayOrderId: orderId,
    razorpayPaymentId: payment.razorpayPaymentId || "",
    eventType: "INVOICE_DOWNLOADED",
    source: isSuperAdmin && !isOwner ? "admin" : "client",
    severity: "info",
    status: payment.status || "paid",
    amount: payment.amount ?? null,
    currency: payment.currency || PRO_PLAN_CURRENCY,
    message: `GST PDF invoice ${invoice.invoiceNumber} downloaded for order ${orderId} by ${email || req.user._id}`,
    payload: {
      format: "pdf",
      invoiceNumber: invoice.invoiceNumber,
      taxType: invoice.tax.taxType,
      placeOfSupply: invoice.tax.placeOfSupply,
      downloadedBy: email,
    },
    req,
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${invoice.invoiceNumber}.pdf"`);
  res.setHeader("Content-Length", String(pdfBuffer.length));
  res.setHeader("Cache-Control", "no-store");
  res.status(200).send(pdfBuffer);
});

export const recordInvoiceDownloaded = asyncHandler(async (req, res) => {
  const orderId = String(req.params.orderId || "").trim();
  if (!orderId) {
    throw new ApiError(400, "orderId is required");
  }

  const rawFormat = String(req.body?.format || "pdf").trim().toLowerCase();
  const format = ["pdf", "html", "print"].includes(rawFormat) ? rawFormat : "pdf";

  const existing = await Payment.findOne({ razorpayOrderId: orderId }).lean();
  if (!existing) {
    throw new ApiError(404, "Payment order not found");
  }

  const email = String(req.user?.email || "").trim().toLowerCase();
  const isSuperAdmin = req.user?.isSuperAdmin === true && email === env.superAdminEmail;
  const isOwner = String(existing.userId) === String(req.user._id);

  if (!isOwner && !isSuperAdmin) {
    throw new ApiError(403, "Forbidden: invoice does not belong to this user");
  }

  const now = new Date();
  const updated = await Payment.findOneAndUpdate(
    { razorpayOrderId: orderId },
    {
      $set: {
        invoiceDownloaded: true,
        invoiceDownloadedAt: now,
        invoiceLastFormat: format,
        invoiceLastDownloadedBy: email || null,
      },
      $inc: { invoiceDownloadCount: 1 },
    },
    { new: true },
  ).lean();

  await recordPaymentEvent({
    payment: existing._id || null,
    userId: existing.userId,
    organizationId: existing.organizationId || null,
    razorpayOrderId: orderId,
    razorpayPaymentId: existing.razorpayPaymentId || "",
    eventType: "INVOICE_DOWNLOADED",
    source: isSuperAdmin && !isOwner ? "admin" : "client",
    severity: "info",
    status: existing.status || "paid",
    amount: existing.amount ?? null,
    currency: existing.currency || PRO_PLAN_CURRENCY,
    message: `Invoice downloaded (${format.toUpperCase()}) for order ${orderId} by ${email || req.user._id}`,
    payload: { format, downloadedBy: email, count: updated?.invoiceDownloadCount ?? 1 },
    req,
  });

  res.status(200).json({
    success: true,
    orderId,
    invoiceDownloaded: true,
    invoiceDownloadedAt: updated?.invoiceDownloadedAt || now,
    invoiceDownloadCount: Number(updated?.invoiceDownloadCount ?? 1),
    invoiceLastFormat: updated?.invoiceLastFormat || format,
  });
});

// Helper re-exported for admin payment investigation endpoints
export const listPaymentEventsForOrder = async (orderId) => {
  const canQuery =
    mongoose.connection.readyState === 1
    || PaymentEvent.find !== mongoose.Model.find;
  if (!canQuery) return [];
  return PaymentEvent.find({ razorpayOrderId: orderId }).sort({ createdAt: -1 }).lean();
};
