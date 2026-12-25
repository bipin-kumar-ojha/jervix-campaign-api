import mongoose from "mongoose";
import { User, isProtectedSuperAdmin } from "../models/user.model.js";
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
import { formatSubscriptionSummary } from "../utils/subscription.util.js";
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

const formatAdminUser = (user) => ({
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
  ...formatSubscriptionSummary(user),
  isActive: Boolean(user.isActive),
  lastLoginAt: user.lastLoginAt || null,
  createdAt: user.createdAt || null,
  updatedAt: user.updatedAt || null,
});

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
      "approvedAt approvedBy plan subscriptionStatus planStartedAt planValidTill " +
      "isActive lastLoginAt createdAt updatedAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  const serialized = users.map(formatAdminUser);

  res.status(200).json({
    success: true,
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
