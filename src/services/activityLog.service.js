import mongoose from "mongoose";
import { ActivityLog } from "../models/activityLog.model.js";

const SENSITIVE_KEYS = new Set([
  "password",
  "newpassword",
  "currentpassword",
  "confirmpassword",
  "token",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "cookie",
  "secret",
  "apikey",
  "brevo_api_key",
]);

export const sanitizeMetadata = (value, depth = 0) => {
  if (value === null || value === undefined) return null;
  if (depth > 4) return "[Truncated]";
  if (typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeMetadata(item, depth + 1));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = sanitizeMetadata(v, depth + 1);
    }
  }
  return out;
};

const inferCategory = (action = "", resource = "") => {
  const act = String(action).toUpperCase();
  const res = String(resource).toLowerCase();

  if (
    act.includes("LOGIN")
    || act.includes("LOGOUT")
    || act.includes("REGISTER")
    || act.includes("TOKEN")
    || act.includes("PROFILE")
    || act.includes("AUTH")
    || act.includes("RATE_LIMIT")
    || res.includes("auth")
  ) {
    return "auth";
  }
  if (act.includes("USER_") || act.includes("ADMIN_") || act.includes("SUPERADMIN")) {
    return "admin";
  }
  if (act.includes("FOLLOW_UP") || res.includes("followup")) {
    return "follow_up";
  }
  if (act.includes("WEBHOOK") || res.includes("webhook")) {
    return "webhook";
  }
  if (act.includes("LEAD") || act.includes("UNSUBSCRIBED") || res.includes("lead")) {
    return "lead";
  }
  if (act.includes("GROUP") || res.includes("group")) {
    return "group";
  }
  if (act.includes("TEMPLATE") || res.includes("template")) {
    return "template";
  }
  if (act.includes("CAMPAIGN") || res.includes("campaign")) {
    return "campaign";
  }
  return "system";
};

const inferStatus = (action = "", statusCode = null) => {
  const act = String(action).toUpperCase();
  if (
    act.includes("BLOCKED")
    || act.includes("LOCKED")
    || act.includes("THEFT")
    || act.includes("RATE_LIMIT")
    || act.includes("FORBIDDEN")
    || act.includes("UNAUTHORIZED")
  ) {
    return "blocked";
  }
  if (act.includes("FAILED") || act.includes("ERROR")) {
    return "failure";
  }
  if (typeof statusCode === "number" && statusCode >= 400) {
    return statusCode === 401 || statusCode === 403 || statusCode === 423 || statusCode === 429
      ? "blocked"
      : "failure";
  }
  return "success";
};

const getClientIp = (req) => {
  if (!req) return "";
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return String(req.ip || req.socket?.remoteAddress || "").trim();
};

export const logActivity = async ({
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
  if (!action) return;

  const resolvedEmail = String(
    userEmail
    || req?.user?.email
    || metadata?.email
    || metadata?.targetEmail
    || req?.body?.email
    || "",
  )
    .trim()
    .toLowerCase();

  const payload = {
    user: userId || req?.user?._id || null,
    organizationId: organizationId || req?.user?.organizationId || null,
    userEmail: resolvedEmail,
    userName: String(userName || req?.user?.name || metadata?.name || "").trim(),
    userRole: String(userRole || req?.user?.role || "").trim(),
    isSuperAdmin: Boolean(isSuperAdmin || req?.user?.isSuperAdmin),
    action: String(action).trim(),
    category: category || inferCategory(action, resource),
    status: status || inferStatus(action, statusCode),
    resource: String(resource || "").trim(),
    resourceId: resourceId ?? null,
    description: String(description || "").trim(),
    method: String(req?.method || "").trim().toUpperCase(),
    path: String(req?.originalUrl || req?.url || "").trim(),
    statusCode: typeof statusCode === "number" ? statusCode : null,
    requestId: String(req?.id || "").trim(),
    metadata: sanitizeMetadata(metadata),
    ip: getClientIp(req),
    userAgent: String(req?.headers?.["user-agent"] || "").trim(),
  };

  try {
    // Only write when connected to MongoDB or when create() is explicitly overridden in tests.
    const isMocked = ActivityLog.create !== mongoose.Model.create;
    if (mongoose.connection.readyState === 1 || isMocked) {
      await ActivityLog.create(payload);
    }
  } catch (err) {
    console.error("Activity log failed:", err.message);
  }
};
