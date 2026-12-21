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
  role: user.role || "owner",
  approvalStatus: getEffectiveApprovalStatus(user),
  approvedAt: user.approvedAt || null,
  approvedBy: user.approvedBy ? String(user.approvedBy) : null,
  isActive: Boolean(user.isActive),
  lastLoginAt: user.lastLoginAt || null,
  createdAt: user.createdAt || null,
  updatedAt: user.updatedAt || null,
});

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
      "name email companyName role approvalStatus approvedAt approvedBy " +
      "isActive lastLoginAt createdAt updatedAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: users.map(formatAdminUser),
  });
});

export const updateUserApproval = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid user ID");
  }

  const nextStatus = String(req.body.status || "").trim().toLowerCase();
  if (nextStatus !== "approved" && nextStatus !== "rejected") {
    throw new ApiError(400, "status must be 'approved' or 'rejected'");
  }

  const existing = await User.findOne({ _id: id, isDeleted: false })
    .select("name email companyName approvalStatus")
    .lean();

  if (!existing) {
    throw new ApiError(404, "User not found");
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
          approvalStatus: "rejected",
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
      "name email companyName role approvalStatus approvedAt approvedBy " +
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
    action: nextStatus === "approved" ? "USER_APPROVED" : "USER_REJECTED",
    resource: "User",
    resourceId: updated._id,
    metadata: {
      targetEmail: updated.email,
      previousStatus,
      approvalStatus: nextStatus,
    },
    req,
  });

  res.status(200).json({
    success: true,
    message: nextStatus === "approved"
      ? "User approved successfully."
      : "User registration rejected.",
    data: formatAdminUser(updated),
  });
});
