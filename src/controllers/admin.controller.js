import mongoose from "mongoose";
import { User, isProtectedSuperAdmin } from "../models/user.model.js";
import { Payment, PAYMENT_STATUSES } from "../models/payment.model.js";
import { PaymentEvent } from "../models/paymentEvent.model.js";
import { reconcileOrderWithRazorpay } from "../services/razorpay.service.js";
import { recordPaymentEvent } from "../services/paymentAudit.service.js";
import {
  ActivityLog,
  ACTIVITY_LOG_CATEGORIES,
  ACTIVITY_LOG_STATUSES,
} from "../models/activityLog.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { logAudit } from "../services/audit.service.js";
import { logActivity } from "../services/activityLog.service.js";
import { sendEmail } from "../services/mail.service.js";
import { getEffectiveApprovalStatus } from "../utils/approval.util.js";
import {
  PRO_PLAN_CURRENCY,
  PRO_PLAN_ID,
  computeNextPlanValidTill,
  formatSubscriptionSummary,
  resolvePaymentBreakdown,
} from "../utils/subscription.util.js";
import { getNewUserWarmupState } from "./campaign.controller.js";
import { accountApprovedTemplate } from "../utils/approvalEmail.template.js";

const escapeRegex = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const formatActivityLog = (log) => ({
  id: String(log._id),
  _id: log._id,
  user: log.user ? String(log.user) : null,
  organizationId: log.organizationId ? String(log.organizationId) : null,
  userEmail: log.userEmail || "",
  userName: log.userName || "",
  userRole: log.userRole || "",
  isSuperAdmin: Boolean(log.isSuperAdmin),
  action: log.action || "",
  category: log.category || "system",
  status: log.status || "success",
  resource: log.resource || "",
  resourceId: log.resourceId ?? null,
  description: log.description || "",
  method: log.method || "",
  path: log.path || "",
  statusCode: typeof log.statusCode === "number" ? log.statusCode : null,
  requestId: log.requestId || "",
  metadata: log.metadata ?? null,
  ip: log.ip || "",
  userAgent: log.userAgent || "",
  createdAt: log.createdAt || null,
  updatedAt: log.updatedAt || null,
});

const formatAdminPayment = (doc, customer = null) => {
  const isPaidLike = doc.status === "paid" || doc.status === "captured";
  const paidAtDate = doc.paidAt ? new Date(doc.paidAt) : null;
  const validPaidAt = paidAtDate && !Number.isNaN(paidAtDate.getTime()) ? paidAtDate : null;
  const breakdown = resolvePaymentBreakdown(doc);
  const securityFlags = Array.isArray(doc.securityFlags) ? doc.securityFlags : [];

  return {
    id: String(doc._id),
    _id: doc._id,
    userId: doc.userId ? String(doc.userId) : null,
    organizationId: doc.organizationId ? String(doc.organizationId) : null,
    ...(customer ? { user: customer } : {}),
    orderId: doc.razorpayOrderId || "",
    paymentId: doc.razorpayPaymentId || null,
    receipt: doc.receipt || doc.metadata?.receipt || null,
    plan: doc.plan || PRO_PLAN_ID,
    amount: breakdown.amount,
    baseAmount: breakdown.baseAmount,
    gstRatePercent: breakdown.gstRatePercent,
    gstAmount: breakdown.gstAmount,
    invoiceNumber: doc.invoiceNumber || null,
    taxType: doc.taxType || "UNSPECIFIED",
    placeOfSupply: doc.placeOfSupply || "",
    cgstRatePercent: Number(doc.cgstRatePercent || 0),
    cgstAmount: Number(doc.cgstAmount || 0),
    sgstRatePercent: Number(doc.sgstRatePercent || 0),
    sgstAmount: Number(doc.sgstAmount || 0),
    igstRatePercent: Number(doc.igstRatePercent || 0),
    igstAmount: Number(doc.igstAmount || 0),
    sacCode: doc.sacCode || "998314",
    supplierGstin: doc.supplierGstin || null,
    supplierStateCode: doc.supplierStateCode || "07",
    supplierAddress: doc.supplierAddress || null,
    buyerName: doc.buyerName || null,
    buyerCompany: doc.buyerCompany || null,
    buyerEmail: doc.buyerEmail || null,
    customerGstin: doc.customerGstin || null,
    billingAddress: doc.billingAddress || null,
    billingSnapshotAt: doc.billingSnapshotAt || null,
    currency: String(doc.currency || PRO_PLAN_CURRENCY).toUpperCase(),
    status: doc.status || "created",
    method: doc.method || doc.metadata?.method || null,
    bank: doc.bank || null,
    wallet: doc.wallet || null,
    vpa: doc.vpa || null,
    cardLast4: doc.cardLast4 || null,
    cardNetwork: doc.cardNetwork || null,
    cardType: doc.cardType || null,
    razorpayEmail: doc.razorpayEmail || null,
    razorpayContact: doc.razorpayContact || null,
    fee: typeof doc.fee === "number" ? doc.fee : null,
    tax: typeof doc.tax === "number" ? doc.tax : null,
    verifiedVia: doc.verifiedVia || doc.metadata?.verifiedVia || null,
    webhookEventId: doc.webhookEventId || null,
    paidAt: doc.paidAt || null,
    authorizedAt: doc.authorizedAt || null,
    failedAt: doc.failedAt || null,
    lastReconciledAt: doc.lastReconciledAt || null,
    planStartedAt: doc.planStartedAt || (isPaidLike && validPaidAt ? validPaidAt : null),
    planValidTill:
      doc.planValidTill
      || (isPaidLike && validPaidAt ? computeNextPlanValidTill(null, validPaidAt) : null),
    failureReason: doc.failureReason || doc.metadata?.errorDescription || null,
    errorCode: doc.errorCode || doc.metadata?.errorCode || null,
    errorStep: doc.errorStep || doc.metadata?.errorStep || null,
    errorSource: doc.errorSource || doc.metadata?.errorSource || null,
    errorReason: doc.errorReason || doc.metadata?.errorReason || null,
    refundId: doc.refundId || null,
    refundAmount: typeof doc.refundAmount === "number" ? doc.refundAmount : null,
    refundStatus: doc.refundStatus || null,
    refundedAt: doc.refundedAt || null,
    disputed: Boolean(doc.disputed),
    disputeId: doc.disputeId || null,
    disputeStatus: doc.disputeStatus || null,
    disputeReason: doc.disputeReason || null,
    securityFlags,
    isFlagged: Boolean(doc.disputed || securityFlags.length > 0 || doc.status === "authorized"),
    invoiceDownloaded: Boolean(doc.invoiceDownloaded),
    invoiceDownloadedAt: doc.invoiceDownloadedAt || null,
    invoiceDownloadCount: Number(doc.invoiceDownloadCount || 0),
    invoiceLastFormat: doc.invoiceLastFormat || null,
    invoiceLastDownloadedBy: doc.invoiceLastDownloadedBy || null,
    ip: doc.ip || "",
    userAgent: doc.userAgent || "",
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
};

const formatAdminUser = (user, userPayments = []) => {
  const sub = formatSubscriptionSummary(user);
  const warmup = getNewUserWarmupState(user);

  let paidCount = 0;
  let failedCount = 0;
  let refundedCount = 0;
  let disputedCount = 0;
  let securityFlagsCount = 0;
  let totalAmountPaid = 0;
  for (const p of userPayments) {
    if (p.status === "paid" || p.status === "captured") {
      paidCount += 1;
      totalAmountPaid += Number(p.amount || 0);
    } else if (p.status === "failed") {
      failedCount += 1;
    } else if (p.status === "refunded") {
      refundedCount += 1;
    }
    if (p.disputed) disputedCount += 1;
    if (Array.isArray(p.securityFlags) && p.securityFlags.length > 0) {
      securityFlagsCount += p.securityFlags.length;
    }
  }

  return {
    id: String(user._id),
    _id: user._id,
    name: user.name,
    email: user.email,
    companyName: user.companyName,
    organizationId: user.organizationId ? String(user.organizationId) : null,
    role: user.role || "owner",
    isSuperAdmin: Boolean(user.isSuperAdmin),
    approvalStatus: getEffectiveApprovalStatus(user),
    approvedAt: user.approvedAt || null,
    approvedBy: user.approvedBy ? String(user.approvedBy) : null,
    defaultSenderName: user.defaultSenderName || user.companyName || user.name || "",
    defaultSenderEmail: user.defaultSenderEmail || user.email || "",
    ...sub,
    razorpayCustomerId: user.razorpayCustomerId || null,
    razorpayOrderId: user.razorpayOrderId || null,
    razorpayPaymentId: user.razorpayPaymentId || null,
    isWarmup: warmup.isWarmup,
    warmupDays: warmup.warmupDays,
    warmupDailyLimit: warmup.warmupDailyLimit,
    warmupEndsAt: warmup.warmupEndsAt,
    isActive: Boolean(user.isActive),
    lastLoginAt: user.lastLoginAt || null,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
    paymentSummary: {
      totalPayments: userPayments.length,
      paidCount,
      failedCount,
      refundedCount,
      disputedCount,
      securityFlagsCount,
      totalAmountPaid,
      totalAmountPaidINR: totalAmountPaid / 100,
      lastPayment: userPayments[0] || null,
    },
    payments: userPayments.slice(0, 20),
  };
};

const resolveTargetApprovalStatus = (body = {}) => {
  const raw = body.approvalStatus ?? body.status;
  if (typeof raw === "string" && raw.trim()) {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "approved" || normalized === "rejected" || normalized === "pending") {
      return normalized;
    }
    return null;
  }

  if (typeof body.isApproved === "boolean") {
    return body.isApproved ? "approved" : "rejected";
  }

  return null;
};

export const listAdminUsers = asyncHandler(async (req, res) => {
  const rawStatus = typeof req.query.status === "string"
    ? req.query.status.trim().toLowerCase()
    : "";

  const filter = { isDeleted: false };

  if (rawStatus === "pending") {
    filter.approvalStatus = "pending";
  } else if (rawStatus === "rejected") {
    filter.approvalStatus = "rejected";
  } else if (rawStatus === "approved") {
    filter.$or = [
      { approvalStatus: "approved" },
      { approvalStatus: { $exists: false } },
      { approvalStatus: null },
    ];
  }

  const users = await User.find(filter)
    .select(
      "name email companyName organizationId role isSuperAdmin approvalStatus " +
      "approvedAt approvedBy defaultSenderName defaultSenderEmail " +
      "plan subscriptionStatus planStartedAt planValidTill " +
      "razorpayCustomerId razorpayOrderId razorpayPaymentId " +
      "isActive lastLoginAt createdAt updatedAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  const paymentsByUser = new Map();
  const canQueryPayments =
    users.length > 0
    && (mongoose.connection.readyState === 1 || Payment.find !== mongoose.Model.find);

  if (canQueryPayments) {
    try {
      const userIds = users.map((u) => u._id);
      const rawPayments = await Payment.find({ userId: { $in: userIds } })
        .select(
          "userId razorpayOrderId razorpayPaymentId plan " +
          "amount baseAmount gstRatePercent gstAmount currency " +
          "status method paidAt planStartedAt planValidTill failureReason " +
          "invoiceDownloaded invoiceDownloadedAt invoiceDownloadCount invoiceLastFormat invoiceLastDownloadedBy " +
          "metadata createdAt",
        )
        .sort({ createdAt: -1 })
        .lean();

      for (const p of rawPayments) {
        const key = String(p.userId);
        if (!paymentsByUser.has(key)) paymentsByUser.set(key, []);
        paymentsByUser.get(key).push(formatAdminPayment(p));
      }
    } catch {
      // Do not fail user listing if payments lookup errors
    }
  }

  const serialized = users.map((user) =>
    formatAdminUser(user, paymentsByUser.get(String(user._id)) || []),
  );

  let pendingApproval = 0;
  let approvedUsers = 0;
  let rejectedUsers = 0;
  let activeSubscriptions = 0;
  let expiredSubscriptions = 0;
  let totalRevenuePaise = 0;

  for (const u of serialized) {
    if (u.approvalStatus === "pending") pendingApproval += 1;
    else if (u.approvalStatus === "rejected") rejectedUsers += 1;
    else approvedUsers += 1;

    if (u.hasActiveSubscription) activeSubscriptions += 1;
    else if (u.subscriptionStatus === "expired") expiredSubscriptions += 1;

    totalRevenuePaise += u.paymentSummary.totalAmountPaid;
  }

  res.status(200).json({
    success: true,
    summary: {
      totalUsers: serialized.length,
      pendingApproval,
      approvedUsers,
      rejectedUsers,
      activeSubscriptions,
      expiredSubscriptions,
      totalRevenuePaise,
      totalRevenueINR: totalRevenuePaise / 100,
    },
    users: serialized,
    data: serialized,
  });
});

export const updateUserApproval = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid user ID");
  }

  const nextStatus = resolveTargetApprovalStatus(req.body);
  if (!nextStatus) {
    throw new ApiError(
      400,
      "approvalStatus must be 'approved', 'rejected', or 'pending' (or provide isApproved boolean)",
    );
  }

  const existing = await User.findOne({ _id: id, isDeleted: false })
    .select("name email companyName isSuperAdmin approvalStatus organizationId")
    .lean();

  if (!existing) {
    throw new ApiError(404, "User not found");
  }

  if (isProtectedSuperAdmin(existing)) {
    await logActivity({
      userId: req.user._id,
      organizationId: req.user.organizationId || null,
      userEmail: req.user.email,
      userName: req.user.name,
      userRole: req.user.role,
      isSuperAdmin: Boolean(req.user.isSuperAdmin),
      action: "SUPERADMIN_MODIFICATION_BLOCKED",
      category: "admin",
      status: "blocked",
      statusCode: 403,
      resource: "User",
      resourceId: existing._id,
      description: `Blocked attempt to modify protected superadmin account (${existing.email})`,
      metadata: { targetEmail: existing.email, requestedStatus: nextStatus },
      req,
    });
    throw new ApiError(403, "Superadmin account cannot be updated or deleted.");
  }

  const previousStatus = getEffectiveApprovalStatus(existing);
  const update = nextStatus === "approved"
    ? {
        $set: {
          approvalStatus: "approved",
          approvedAt: new Date(),
          approvedBy: req.user._id,
        },
      }
    : {
        $set: {
          approvalStatus: nextStatus,
          approvedAt: null,
          approvedBy: req.user._id,
          sessions: [],
        },
        $inc: {
          tokenVersion: 1,
        },
      };

  const updated = await User.findOneAndUpdate(
    { _id: id, isDeleted: false },
    update,
    { new: true },
  )
    .select(
      "name email companyName organizationId role isSuperAdmin approvalStatus " +
      "approvedAt approvedBy plan subscriptionStatus planStartedAt planValidTill " +
      "isActive lastLoginAt createdAt updatedAt",
    )
    .lean();

  if (nextStatus === "approved" && previousStatus !== "approved") {
    sendEmail({
      to: updated.email,
      subject: "Your JervixMail Workspace Is Approved",
      html: accountApprovedTemplate({
        name: updated.name,
        companyName: updated.companyName,
      }),
    }).catch((err) => {
      console.error("User approval email failed:", err.message);
    });
  }

  await logAudit({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    userEmail: req.user.email,
    userName: req.user.name,
    userRole: req.user.role,
    isSuperAdmin: Boolean(req.user.isSuperAdmin),
    action:
      nextStatus === "approved"
        ? "USER_APPROVED"
        : nextStatus === "rejected"
          ? "USER_REJECTED"
          : "USER_SET_PENDING",
    category: "admin",
    status: "success",
    statusCode: 200,
    resource: "User",
    resourceId: updated._id,
    description: `Changed approval status for ${updated.email} from ${previousStatus} to ${nextStatus}`,
    metadata: {
      targetEmail: updated.email,
      previousStatus,
      approvalStatus: nextStatus,
    },
    req,
  });

  const serialized = formatAdminUser(updated);

  res.status(200).json({
    success: true,
    message:
      nextStatus === "approved"
        ? "User approved successfully."
        : nextStatus === "rejected"
          ? "User registration rejected."
          : "User status updated to pending.",
    user: serialized,
    data: serialized,
  });
});

export const listActivityLogs = asyncHandler(async (req, res) => {
  const parsedPage = Number.parseInt(String(req.query.page || "1"), 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  const parsedLimit = Number.parseInt(String(req.query.limit || "50"), 10);
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.min(parsedLimit, 200)
    : 50;

  const filter = {};

  const action = typeof req.query.action === "string" ? req.query.action.trim() : "";
  if (action) {
    filter.action = action;
  }

  const category = typeof req.query.category === "string"
    ? req.query.category.trim().toLowerCase()
    : "";
  if (category && category !== "all" && ACTIVITY_LOG_CATEGORIES.includes(category)) {
    filter.category = category;
  }

  const status = typeof req.query.status === "string"
    ? req.query.status.trim().toLowerCase()
    : "";
  if (status && status !== "all" && ACTIVITY_LOG_STATUSES.includes(status)) {
    filter.status = status;
  }

  const email = typeof req.query.email === "string"
    ? req.query.email.trim().toLowerCase()
    : "";
  if (email) {
    filter.userEmail = { $regex: escapeRegex(email), $options: "i" };
  }

  const organizationId = typeof req.query.organizationId === "string"
    ? req.query.organizationId.trim()
    : "";
  if (organizationId) {
    if (!mongoose.Types.ObjectId.isValid(organizationId)) {
      throw new ApiError(400, "Invalid organizationId");
    }
    filter.organizationId = new mongoose.Types.ObjectId(organizationId);
  }

  const userId = typeof req.query.userId === "string"
    ? req.query.userId.trim()
    : "";
  if (userId) {
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      throw new ApiError(400, "Invalid userId");
    }
    filter.user = new mongoose.Types.ObjectId(userId);
  }

  const startDateRaw = typeof req.query.startDate === "string" ? req.query.startDate.trim() : "";
  const endDateRaw = typeof req.query.endDate === "string" ? req.query.endDate.trim() : "";
  if (startDateRaw || endDateRaw) {
    const createdAt = {};
    if (startDateRaw) {
      const start = new Date(startDateRaw);
      if (Number.isNaN(start.getTime())) {
        throw new ApiError(400, "Invalid startDate");
      }
      createdAt.$gte = start;
    }
    if (endDateRaw) {
      const end = /^\d{4}-\d{2}-\d{2}$/.test(endDateRaw)
        ? new Date(`${endDateRaw}T23:59:59.999Z`)
        : new Date(endDateRaw);
      if (Number.isNaN(end.getTime())) {
        throw new ApiError(400, "Invalid endDate");
      }
      createdAt.$lte = end;
    }
    filter.createdAt = createdAt;
  }

  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    filter.$or = [
      { action: rx },
      { userEmail: rx },
      { userName: rx },
      { description: rx },
      { ip: rx },
      { path: rx },
    ];
  }

  const skip = (page - 1) * limit;
  const summaryFilter = { ...filter };
  delete summaryFilter.status;
  delete summaryFilter.action;

  const [
    rawLogs,
    total,
    summaryTotal,
    successCount,
    failureCount,
    blockedCount,
    loginFailedCount,
    loginSuccessCount,
  ] = await Promise.all([
    ActivityLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    ActivityLog.countDocuments(filter),
    ActivityLog.countDocuments(summaryFilter),
    ActivityLog.countDocuments({ ...summaryFilter, status: "success" }),
    ActivityLog.countDocuments({ ...summaryFilter, status: "failure" }),
    ActivityLog.countDocuments({ ...summaryFilter, status: "blocked" }),
    ActivityLog.countDocuments({ ...summaryFilter, action: "LOGIN_FAILED" }),
    ActivityLog.countDocuments({ ...summaryFilter, action: "LOGIN_SUCCESS" }),
  ]);

  const logs = rawLogs.map(formatActivityLog);
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

  res.status(200).json({
    success: true,
    logs,
    data: logs,
    summary: {
      total: summaryTotal,
      success: successCount,
      failure: failureCount,
      blocked: blockedCount,
      loginFailed: loginFailedCount,
      loginSuccess: loginSuccessCount,
    },
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
  });
});

export const listAdminPayments = asyncHandler(async (req, res) => {
  const parsedPage = Number.parseInt(String(req.query.page || "1"), 10);
  const page = Number.isFinite(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  const parsedLimit = Number.parseInt(String(req.query.limit || "50"), 10);
  const limit = Number.isFinite(parsedLimit) && parsedLimit >= 1
    ? Math.min(parsedLimit, 200)
    : 50;

  const filter = {};

  const status = typeof req.query.status === "string"
    ? req.query.status.trim().toLowerCase()
    : "";
  if (status && status !== "all" && PAYMENT_STATUSES.includes(status)) {
    filter.status = status;
  }

  const userId = typeof req.query.userId === "string" ? req.query.userId.trim() : "";
  if (userId) {
    if (!mongoose.Types.ObjectId.isValid(userId)) {
      throw new ApiError(400, "Invalid userId");
    }
    filter.userId = new mongoose.Types.ObjectId(userId);
  }

  const organizationId = typeof req.query.organizationId === "string"
    ? req.query.organizationId.trim()
    : "";
  if (organizationId) {
    if (!mongoose.Types.ObjectId.isValid(organizationId)) {
      throw new ApiError(400, "Invalid organizationId");
    }
    filter.organizationId = new mongoose.Types.ObjectId(organizationId);
  }

  const orderId = typeof req.query.orderId === "string" ? req.query.orderId.trim() : "";
  if (orderId) filter.razorpayOrderId = orderId;

  const paymentId = typeof req.query.paymentId === "string" ? req.query.paymentId.trim() : "";
  if (paymentId) filter.razorpayPaymentId = paymentId;

  if (String(req.query.flagged || "").toLowerCase() === "true") {
    filter.$or = [
      { disputed: true },
      { status: "authorized" },
      { securityFlags: { $exists: true, $ne: [] } },
    ];
  }

  const startDateRaw = typeof req.query.startDate === "string" ? req.query.startDate.trim() : "";
  const endDateRaw = typeof req.query.endDate === "string" ? req.query.endDate.trim() : "";
  if (startDateRaw || endDateRaw) {
    const createdAt = {};
    if (startDateRaw) {
      const start = new Date(startDateRaw);
      if (Number.isNaN(start.getTime())) throw new ApiError(400, "Invalid startDate");
      createdAt.$gte = start;
    }
    if (endDateRaw) {
      const end = /^\d{4}-\d{2}-\d{2}$/.test(endDateRaw)
        ? new Date(`${endDateRaw}T23:59:59.999Z`)
        : new Date(endDateRaw);
      if (Number.isNaN(end.getTime())) throw new ApiError(400, "Invalid endDate");
      createdAt.$lte = end;
    }
    filter.createdAt = createdAt;
  }

  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  if (search) {
    const rx = { $regex: escapeRegex(search), $options: "i" };
    const searchOr = [
      { razorpayOrderId: rx },
      { razorpayPaymentId: rx },
      { razorpayEmail: rx },
      { vpa: rx },
      { failureReason: rx },
      { refundId: rx },
      { disputeId: rx },
    ];
    if (filter.$or) {
      filter.$and = [{ $or: filter.$or }, { $or: searchOr }];
      delete filter.$or;
    } else {
      filter.$or = searchOr;
    }
  }

  const skip = (page - 1) * limit;
  const [rawPayments, total, summaryDocs] = await Promise.all([
    Payment.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    Payment.countDocuments(filter),
    Payment.find(filter)
      .select("status amount baseAmount gstAmount refundAmount disputed securityFlags")
      .lean(),
  ]);

  const userIds = Array.from(
    new Set(rawPayments.map((p) => (p.userId ? String(p.userId) : "")).filter(Boolean)),
  );
  const usersById = new Map();
  if (userIds.length > 0 && (mongoose.connection.readyState === 1 || User.find !== mongoose.Model.find)) {
    const users = await User.find({ _id: { $in: userIds } })
      .select(
        "name email companyName organizationId role approvalStatus " +
        "plan subscriptionStatus planStartedAt planValidTill createdAt",
      )
      .lean();
    for (const u of users) {
      const sub = formatSubscriptionSummary(u);
      const warmup = getNewUserWarmupState(u);
      usersById.set(String(u._id), {
        id: String(u._id),
        name: u.name,
        email: u.email,
        companyName: u.companyName,
        organizationId: u.organizationId ? String(u.organizationId) : null,
        approvalStatus: getEffectiveApprovalStatus(u),
        ...sub,
        isWarmup: warmup.isWarmup,
        warmupEndsAt: warmup.warmupEndsAt,
        createdAt: u.createdAt || null,
      });
    }
  }

  let paidCount = 0;
  let pendingCount = 0;
  let authorizedCount = 0;
  let failedCount = 0;
  let refundedCount = 0;
  let disputedCount = 0;
  let flaggedCount = 0;
  let revenuePaise = 0;
  let baseRevenuePaise = 0;
  let gstCollectedPaise = 0;
  let refundedPaise = 0;

  for (const d of summaryDocs) {
    const b = resolvePaymentBreakdown(d);
    if (d.status === "paid" || d.status === "captured") {
      paidCount += 1;
      revenuePaise += b.amount;
      baseRevenuePaise += b.baseAmount;
      gstCollectedPaise += b.gstAmount;
    } else if (d.status === "authorized") {
      authorizedCount += 1;
    } else if (d.status === "created" || d.status === "pending") {
      pendingCount += 1;
    } else if (d.status === "failed") {
      failedCount += 1;
    } else if (d.status === "refunded") {
      refundedCount += 1;
      refundedPaise += Number(d.refundAmount ?? b.amount);
    }
    if (d.disputed) disputedCount += 1;
    if (d.disputed || d.status === "authorized" || (Array.isArray(d.securityFlags) && d.securityFlags.length > 0)) {
      flaggedCount += 1;
    }
  }

  const payments = rawPayments.map((doc) =>
    formatAdminPayment(doc, usersById.get(String(doc.userId)) || null),
  );

  res.status(200).json({
    success: true,
    summary: {
      totalOrders: summaryDocs.length,
      paidCount,
      pendingCount,
      authorizedCount,
      failedCount,
      refundedCount,
      disputedCount,
      flaggedCount,
      revenuePaise,
      revenueINR: revenuePaise / 100,
      baseRevenueINR: baseRevenuePaise / 100,
      gstCollectedINR: gstCollectedPaise / 100,
      refundedPaise,
      refundedINR: refundedPaise / 100,
    },
    payments,
    data: payments,
    pagination: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    },
  });
});

export const getAdminPaymentEvents = asyncHandler(async (req, res) => {
  const orderId = String(req.params.orderId || "").trim();
  if (!orderId) throw new ApiError(400, "orderId is required");

  const events = await PaymentEvent.find({ razorpayOrderId: orderId })
    .sort({ createdAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    orderId,
    events: events.map((ev) => ({
      id: String(ev._id),
      eventType: ev.eventType,
      source: ev.source,
      severity: ev.severity,
      status: ev.status,
      amount: ev.amount,
      currency: ev.currency,
      paymentId: ev.razorpayPaymentId || null,
      webhookEventId: ev.webhookEventId || null,
      message: ev.message,
      ip: ev.ip,
      userAgent: ev.userAgent,
      requestId: ev.requestId,
      payload: ev.payload ?? null,
      createdAt: ev.createdAt,
    })),
  });
});

export const reconcileAdminPayment = asyncHandler(async (req, res) => {
  const orderId = String(req.params.orderId || "").trim();
  if (!orderId) throw new ApiError(400, "orderId is required");

  const result = await reconcileOrderWithRazorpay(orderId, { verifiedVia: "admin_reconcile" });

  await recordPaymentEvent({
    payment: result.payment?._id || null,
    userId: result.user?._id || result.payment?.userId || null,
    organizationId: result.user?.organizationId || result.payment?.organizationId || null,
    razorpayOrderId: orderId,
    razorpayPaymentId: result.payment?.razorpayPaymentId || "",
    eventType: "PAYMENT_ADMIN_RECONCILED",
    source: "admin",
    severity: result.outcome === "authorized" ? "warning" : "info",
    status: result.outcome,
    amount: result.payment?.amount ?? null,
    currency: result.payment?.currency || PRO_PLAN_CURRENCY,
    message: `Superadmin reconciled order ${orderId}: outcome=${result.outcome}`,
    payload: { outcome: result.outcome, alreadyProcessed: result.alreadyProcessed },
    req,
  });

  res.status(200).json({
    success: true,
    outcome: result.outcome,
    alreadyProcessed: Boolean(result.alreadyProcessed),
    payment: result.payment ? formatAdminPayment(result.payment) : null,
    subscription: result.user ? formatSubscriptionSummary(result.user) : null,
  });
});
