import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { logAudit } from "../services/audit.service.js";
import { sendEmail } from "../services/mail.service.js";
import { getEffectiveApprovalStatus } from "../utils/approval.util.js";
import { accountApprovedTemplate } from "../utils/approvalEmail.template.js";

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
      "approvedAt approvedBy isActive lastLoginAt createdAt updatedAt",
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

  if (existing.isSuperAdmin && nextStatus !== "approved") {
    throw new ApiError(400, "The superadmin account cannot be set to pending or rejected");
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
      "approvedAt approvedBy isActive lastLoginAt createdAt updatedAt",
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
    action:
      nextStatus === "approved"
        ? "USER_APPROVED"
        : nextStatus === "rejected"
          ? "USER_REJECTED"
          : "USER_SET_PENDING",
    resource: "User",
    resourceId: updated._id,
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
