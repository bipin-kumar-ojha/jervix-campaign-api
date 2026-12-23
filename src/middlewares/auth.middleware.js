import jwt from "jsonwebtoken";
import { User } from "../models/user.model.js";
import { env } from "../config/env.js";
import { ApiError } from "../utils/ApiError.js";
import {
  APPROVAL_MESSAGES,
  getEffectiveApprovalStatus,
} from "../utils/approval.util.js";
import { logActivity } from "../services/activityLog.service.js";

export const parseCookies = (cookieHeader = "") => {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return cookies;

  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(rawValue);
    } catch {
      cookies[key] = rawValue;
    }
  }
  return cookies;
};

const extractAccessToken = (req) => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookies = parseCookies(req.headers.cookie);
  if (cookies.accessToken) return cookies.accessToken;

  return null;
};

export const authMiddleware = async (req, res, next) => {
  try {
    if (req.user?._id) return next();

    const token = extractAccessToken(req);
    if (!token) {
      throw new ApiError(401, "Unauthorized");
    }

    const decoded = jwt.verify(token, env.jwtSecret, {
      algorithms: ["HS256"],
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
    });

    if (decoded.type !== "access") {
      throw new ApiError(401, "Invalid token type");
    }

    const user = await User.findOne({
      _id: decoded.sub,
      isDeleted: false,
      isActive: true,
    })
      .select(
        "name email companyName role organizationId isSuperAdmin approvalStatus " +
        "approvedAt defaultSenderName defaultSenderEmail tokenVersion createdAt",
      )
      .lean();

    if (!user) {
      throw new ApiError(401, "Unauthorized");
    }

    if (decoded.tv !== user.tokenVersion) {
      throw new ApiError(401, "Token expired");
    }

    const approvalStatus = getEffectiveApprovalStatus(user);
    if (approvalStatus === "pending") {
      throw new ApiError(403, APPROVAL_MESSAGES.PENDING_LOGIN);
    }
    if (approvalStatus === "rejected") {
      throw new ApiError(403, APPROVAL_MESSAGES.REJECTED);
    }

    req.user = {
      _id: user._id,
      id: String(user._id),
      name: user.name,
      email: user.email,
      companyName: user.companyName,
      role: user.role,
      organizationId: user.organizationId || null,
      isSuperAdmin: Boolean(user.isSuperAdmin),
      approvalStatus,
      approvedAt: user.approvedAt || null,
      defaultSenderName: user.defaultSenderName || user.companyName,
      defaultSenderEmail: user.defaultSenderEmail || user.email,
      tokenVersion: user.tokenVersion,
      createdAt: user.createdAt,
    };

    next();
  } catch (error) {
    if (error?.name === "TokenExpiredError") {
      return next(new ApiError(401, "Session expired. Please log in again."));
    }
    if (error?.name === "JsonWebTokenError" || error?.name === "NotBeforeError") {
      return next(new ApiError(401, "Invalid access token."));
    }
    next(error);
  }
};

export const requireAdmin = (req, res, next) => {
  if (req.user?.role !== "admin" && !req.user?.isSuperAdmin) {
    logActivity({
      action: "AUTH_FORBIDDEN_ADMIN",
      category: "auth",
      status: "blocked",
      resource: "Admin",
      statusCode: 403,
      description: `Non-admin user ${req.user?.email || "unknown"} attempted to access admin endpoint`,
      req,
    }).catch(() => null);
    return next(new ApiError(403, "Forbidden: admin access required"));
  }
  return next();
};

export const requireSuperAdmin = (req, res, next) => {
  const email = String(req.user?.email || "").trim().toLowerCase();
  if (req.user?.isSuperAdmin !== true || email !== env.superAdminEmail) {
    logActivity({
      action: "AUTH_FORBIDDEN_SUPERADMIN",
      category: "auth",
      status: "blocked",
      resource: "SuperAdmin",
      statusCode: 403,
      description: `Unauthorized superadmin access attempt by ${email || "unknown"}`,
      req,
    }).catch(() => null);
    return next(new ApiError(403, "Forbidden: superadmin access required"));
  }
  return next();
};
