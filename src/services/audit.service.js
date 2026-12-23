import { AuditLog } from "../models/auditLog.model.js";
import { logActivity, sanitizeMetadata } from "./activityLog.service.js";

export const logAudit = async ({
  userId = null,
  organizationId = null,
  userEmail = "",
  userName = "",
  userRole = "",
  isSuperAdmin = false,
  action,
  category = "",
  status = "",
  resource = "",
  resourceId = null,
  description = "",
  statusCode = null,
  metadata = null,
  req = null,
}) => {
  const safeMetadata = sanitizeMetadata(metadata);

  try {
    await AuditLog.create({
      user: userId || req?.user?._id || null,
      organizationId: organizationId || req?.user?.organizationId || null,
      action,
      resource,
      resourceId,
      metadata: safeMetadata,
      ip: req?.ip || "",
      userAgent: req?.headers?.["user-agent"] || "",
    });
  } catch (err) {
    console.error("Audit log failed:", err.message);
  }

  await logActivity({
    userId,
    organizationId,
    userEmail,
    userName,
    userRole,
    isSuperAdmin,
    action,
    category,
    status,
    resource,
    resourceId,
    description,
    statusCode,
    metadata: safeMetadata,
    req,
  });
};
