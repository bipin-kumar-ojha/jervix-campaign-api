import crypto from "crypto";
import jwt from "jsonwebtoken";
import { User, isProtectedSuperAdmin } from "../models/user.model.js";
import { Organization } from "../models/organization.model.js";
import { env } from "../config/env.js";
import { ApiError } from "../utils/ApiError.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { logAudit } from "../services/audit.service.js";
import { logActivity } from "../services/activityLog.service.js";
import { sendEmail } from "../services/mail.service.js";
import { parseCookies } from "../middlewares/auth.middleware.js";
import {
  APPROVAL_MESSAGES,
  getEffectiveApprovalStatus,
} from "../utils/approval.util.js";
import { formatSubscriptionSummary } from "../utils/subscription.util.js";
import {
  hasCompleteBillingProfile,
  normalizeBillingAddress,
  normalizeGstin,
  validateBillingProfile,
} from "../utils/billing.util.js";
import { newRegistrationAdminTemplate } from "../utils/approvalEmail.template.js";

const hashToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

const formatPublicUser = (user) => ({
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
  ...formatSubscriptionSummary(user),
  defaultSenderName: user.defaultSenderName || user.companyName || user.name,
  defaultSenderEmail: user.defaultSenderEmail || user.email,
  billingAddress: normalizeBillingAddress(user.billingAddress),
  customerGstin: normalizeGstin(user.customerGstin),
  billingProfileComplete: hasCompleteBillingProfile(user),
  createdAt: user.createdAt,
});

const signTokens = (user, { rememberMe = true } = {}) => {
  const accessToken = jwt.sign(
    {
      sub: String(user._id),
      tv: user.tokenVersion,
      type: "access",
    },
    env.jwtSecret,
    {
      expiresIn: env.jwtExpiresIn,
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      algorithm: "HS256",
    },
  );

  const refreshToken = jwt.sign(
    {
      sub: String(user._id),
      type: "refresh",
      rm: Boolean(rememberMe),
    },
    env.jwtRefreshSecret,
    {
      expiresIn: rememberMe ? env.jwtRememberRefreshExpiresIn : env.jwtRefreshExpiresIn,
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      algorithm: "HS256",
    },
  );

  return { accessToken, refreshToken };
};

const getCookieOptions = ({ rememberMe = true, maxAge } = {}) => ({
  httpOnly: true,
  secure: env.cookieSecure,
  sameSite: env.cookieSameSite,
  ...(rememberMe && maxAge ? { maxAge } : {}),
});

const setAuthCookies = (res, { accessToken, refreshToken }, { rememberMe = true } = {}) => {
  res.cookie(
    "accessToken",
    accessToken,
    getCookieOptions({ rememberMe, maxAge: 24 * 60 * 60 * 1000 }),
  );
  res.cookie(
    "refreshToken",
    refreshToken,
    getCookieOptions({ rememberMe, maxAge: 30 * 24 * 60 * 60 * 1000 }),
  );
};

const clearAuthCookies = (res) => {
  const base = {
    httpOnly: true,
    secure: env.cookieSecure,
    sameSite: env.cookieSameSite,
  };
  res.clearCookie("accessToken", base);
  res.clearCookie("refreshToken", base);
};

export const register = asyncHandler(async (req, res) => {
  const name = String(req.body.name || "").trim();
  const companyName = String(req.body.companyName || req.body.organizationName || "").trim();
  const normalizedEmail = String(req.body.email || "").toLowerCase().trim();
  const password = String(req.body.password || "");

  if (!name || !companyName || !normalizedEmail || !password) {
    throw new ApiError(400, "name, companyName, email, and password are required");
  }

  const existing = await User.findOne({ email: normalizedEmail }).lean();
  if (existing) {
    await logAudit({
      action: "REGISTER_FAILED_DUPLICATE",
      category: "auth",
      status: "blocked",
      statusCode: 409,
      userEmail: normalizedEmail,
      userName: name,
      resource: "Auth",
      description: `Duplicate registration attempt for ${normalizedEmail}`,
      metadata: { email: normalizedEmail, companyName },
      req,
    });
    throw new ApiError(409, "An account with this email already exists");
  }

  const organization = await Organization.create({
    name: companyName,
    isActive: true,
  });

  let user;
  try {
    user = await User.create({
      name,
      companyName,
      email: normalizedEmail,
      password,
      role: "owner",
      organizationId: organization._id,
      isSuperAdmin: false,
      approvalStatus: "pending",
      approvedAt: null,
      approvedBy: null,
      defaultSenderName: companyName,
      defaultSenderEmail: normalizedEmail,
      isActive: true,
    });
  } catch (createError) {
    await Organization.findByIdAndDelete(organization._id).catch(() => null);
    throw createError;
  }

  await Organization.updateOne(
    { _id: organization._id },
    { $set: { ownerId: user._id } },
  ).catch(() => null);

  if (env.adminNotificationEmail) {
    sendEmail({
      to: env.adminNotificationEmail,
      subject: `New Registration Pending Approval — ${companyName}`,
      html: newRegistrationAdminTemplate({
        name: user.name,
        email: user.email,
        companyName: user.companyName,
        createdAt: user.createdAt ? new Date(user.createdAt).toUTCString() : new Date().toUTCString(),
      }),
    }).catch((err) => {
      console.error("Admin registration notification email failed:", err.message);
    });
  }

  await logAudit({
    userId: user._id,
    organizationId: organization._id,
    userEmail: user.email,
    userName: user.name,
    userRole: user.role,
    action: "USER_REGISTERED",
    category: "auth",
    status: "success",
    statusCode: 201,
    resource: "Auth",
    resourceId: user._id,
    description: `New user registered (${user.email}) for ${user.companyName} — pending approval`,
    metadata: {
      email: user.email,
      companyName: user.companyName,
      organizationId: String(organization._id),
      approvalStatus: "pending",
    },
    req,
  });

  res.status(201).json({
    success: true,
    message: APPROVAL_MESSAGES.PENDING_REGISTER,
    user: {
      name: user.name,
      email: user.email,
      companyName: user.companyName,
      organizationId: String(organization._id),
      isSuperAdmin: false,
      approvalStatus: "pending",
    },
  });
});

export const login = asyncHandler(async (req, res) => {
  const normalizedEmail = String(req.body.email || "").toLowerCase().trim();
  const password = String(req.body.password || "");
  const rememberMe = req.body.rememberMe !== false;

  const user = await User.findOne({
    email: normalizedEmail,
    isActive: true,
    isDeleted: false,
  }).select(
    "+password name email companyName role organizationId isSuperAdmin approvalStatus approvedAt approvedBy " +
    "plan subscriptionStatus planStartedAt planValidTill billingAddress customerGstin " +
    "defaultSenderName defaultSenderEmail tokenVersion loginAttempts lockUntil createdAt",
  );

  if (!user) {
    await logAudit({
      action: "LOGIN_FAILED",
      category: "auth",
      status: "failure",
      statusCode: 401,
      userEmail: normalizedEmail,
      resource: "Auth",
      description: `Failed login attempt — account not found (${normalizedEmail})`,
      metadata: { email: normalizedEmail, reason: "user_not_found" },
      req,
    });
    throw new ApiError(401, "Invalid email or password");
  }

  if (user.isLocked()) {
    await logAudit({
      userId: user._id,
      organizationId: user.organizationId || null,
      userEmail: user.email,
      userName: user.name,
      userRole: user.role,
      action: "ACCOUNT_LOCKED_LOGIN_ATTEMPT",
      category: "auth",
      status: "blocked",
      statusCode: 423,
      resource: "Auth",
      description: `Locked account login attempt for ${user.email}`,
      metadata: { email: user.email, lockUntil: user.lockUntil },
      req,
    });
    throw new ApiError(
      423,
      "Account locked due to multiple failed login attempts. Try again later.",
    );
  }

  const passwordMatch = await user.comparePassword(password);
  if (!passwordMatch) {
    await user.incrementLoginAttempts();
    await logAudit({
      userId: user._id,
      organizationId: user.organizationId || null,
      userEmail: user.email,
      userName: user.name,
      userRole: user.role,
      action: "LOGIN_FAILED",
      category: "auth",
      status: "failure",
      statusCode: 401,
      resource: "Auth",
      description: `Failed login attempt — wrong password (${user.email})`,
      metadata: {
        email: normalizedEmail,
        reason: "invalid_password",
        loginAttempts: user.loginAttempts,
        locked: Boolean(user.isLocked?.()),
      },
      req,
    });
    throw new ApiError(401, "Invalid email or password");
  }

  const approvalStatus = getEffectiveApprovalStatus(user);
  if (approvalStatus === "pending") {
    await logAudit({
      userId: user._id,
      organizationId: user.organizationId || null,
      userEmail: user.email,
      userName: user.name,
      userRole: user.role,
      action: "LOGIN_BLOCKED_PENDING_APPROVAL",
      category: "auth",
      status: "blocked",
      statusCode: 403,
      resource: "Auth",
      description: `Login blocked — account pending approval (${user.email})`,
      metadata: { email: normalizedEmail, approvalStatus: "pending" },
      req,
    });
    throw new ApiError(403, APPROVAL_MESSAGES.PENDING_LOGIN);
  }
  if (approvalStatus === "rejected") {
    await logAudit({
      userId: user._id,
      organizationId: user.organizationId || null,
      userEmail: user.email,
      userName: user.name,
      userRole: user.role,
      action: "LOGIN_BLOCKED_REJECTED",
      category: "auth",
      status: "blocked",
      statusCode: 403,
      resource: "Auth",
      description: `Login blocked — account rejected (${user.email})`,
      metadata: { email: normalizedEmail, approvalStatus: "rejected" },
      req,
    });
    throw new ApiError(403, APPROVAL_MESSAGES.REJECTED);
  }

  const tokens = signTokens(user, { rememberMe });
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        loginAttempts: 0,
        lockUntil: null,
        lastLoginAt: new Date(),
      },
      $push: {
        sessions: {
          token: hashToken(tokens.refreshToken),
          ip: req.ip,
          userAgent: req.headers["user-agent"] || "",
          rememberMe,
        },
      },
    },
  );

  setAuthCookies(res, tokens, { rememberMe });

  await logAudit({
    userId: user._id,
    organizationId: user.organizationId || null,
    userEmail: user.email,
    userName: user.name,
    userRole: user.role,
    isSuperAdmin: Boolean(user.isSuperAdmin),
    action: "LOGIN_SUCCESS",
    category: "auth",
    status: "success",
    statusCode: 200,
    resource: "Auth",
    description: `${user.email} logged in successfully`,
    metadata: { email: user.email, rememberMe },
    req,
  });

  res.status(200).json({
    success: true,
    token: tokens.accessToken,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    user: formatPublicUser(user),
  });
});

export const me = asyncHandler(async (req, res) => {
  const user = await User.findOne({
    _id: req.user._id,
    isActive: true,
    isDeleted: false,
  })
    .select(
      "name email companyName role organizationId isSuperAdmin approvalStatus approvedAt " +
      "plan subscriptionStatus planStartedAt planValidTill billingAddress customerGstin " +
      "defaultSenderName defaultSenderEmail createdAt",
    )
    .lean();

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  const approvalStatus = getEffectiveApprovalStatus(user);
  if (approvalStatus === "pending") {
    throw new ApiError(403, APPROVAL_MESSAGES.PENDING_LOGIN);
  }
  if (approvalStatus === "rejected") {
    throw new ApiError(403, APPROVAL_MESSAGES.REJECTED);
  }

  await logActivity({
    userId: user._id,
    organizationId: user.organizationId || null,
    userEmail: user.email,
    userName: user.name,
    userRole: user.role,
    isSuperAdmin: Boolean(user.isSuperAdmin),
    action: "PROFILE_VIEWED",
    category: "auth",
    status: "success",
    statusCode: 200,
    resource: "Auth",
    resourceId: user._id,
    description: `${user.email} fetched profile`,
    req,
  });

  res.status(200).json({
    success: true,
    user: formatPublicUser(user),
  });
});

export const updateProfile = asyncHandler(async (req, res) => {
  if (isProtectedSuperAdmin(req.user)) {
    await logAudit({
      userId: req.user._id,
      organizationId: req.user.organizationId || null,
      userEmail: req.user.email,
      userName: req.user.name,
      userRole: req.user.role,
      isSuperAdmin: true,
      action: "SUPERADMIN_MODIFICATION_BLOCKED",
      category: "auth",
      status: "blocked",
      statusCode: 403,
      resource: "User",
      resourceId: req.user._id,
      description: "Blocked attempt to update protected superadmin profile",
      req,
    });
    throw new ApiError(403, "Superadmin account cannot be updated or deleted.");
  }

  const updates = {};

  if (typeof req.body.name === "string" && req.body.name.trim()) {
    updates.name = req.body.name.trim();
  }
  if (typeof req.body.companyName === "string" && req.body.companyName.trim()) {
    updates.companyName = req.body.companyName.trim();
  }
  if (req.body.defaultSenderName !== undefined) {
    updates.defaultSenderName = String(req.body.defaultSenderName || "").trim();
  }
  if (req.body.defaultSenderEmail !== undefined) {
    updates.defaultSenderEmail = String(req.body.defaultSenderEmail || "").trim().toLowerCase();
  }
  if (req.body.billingAddress !== undefined || req.body.customerGstin !== undefined) {
    const mergedAddress = req.body.billingAddress !== undefined
      ? { ...normalizeBillingAddress(req.user.billingAddress), ...req.body.billingAddress }
      : normalizeBillingAddress(req.user.billingAddress);
    const mergedGstin = req.body.customerGstin !== undefined
      ? req.body.customerGstin
      : req.user.customerGstin;

    if (req.body.billingAddress !== undefined) {
      const check = validateBillingProfile({
        billingAddress: mergedAddress,
        customerGstin: mergedGstin,
      });
      if (!check.complete) {
        throw new ApiError(
          400,
          check.errors.join(" "),
          true,
          "INVALID_BILLING_PROFILE",
        );
      }
      updates.billingAddress = check.billingAddress;
      if (req.body.customerGstin !== undefined) {
        updates.customerGstin = check.customerGstin;
      }
    } else if (req.body.customerGstin !== undefined) {
      const normalizedGstin = normalizeGstin(mergedGstin);
      const gstCheck = validateBillingProfile({
        billingAddress: mergedAddress,
        customerGstin: normalizedGstin,
      });
      const gstErrors = gstCheck.errors.filter((e) => e.toLowerCase().includes("gstin"));
      if (gstErrors.length > 0) {
        throw new ApiError(400, gstErrors.join(" "), true, "INVALID_GSTIN");
      }
      updates.customerGstin = normalizedGstin;
    }
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "At least one profile field is required");
  }

  const user = await User.findOneAndUpdate(
    { _id: req.user._id, isActive: true, isDeleted: false },
    { $set: updates },
    { new: true, runValidators: true },
  )
    .select(
      "name email companyName role organizationId isSuperAdmin approvalStatus approvedAt " +
      "plan subscriptionStatus planStartedAt planValidTill billingAddress customerGstin " +
      "defaultSenderName defaultSenderEmail createdAt",
    )
    .lean();

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  await logAudit({
    userId: req.user._id,
    organizationId: req.user.organizationId || null,
    userEmail: user.email,
    userName: user.name,
    userRole: user.role,
    isSuperAdmin: Boolean(user.isSuperAdmin),
    action: "PROFILE_UPDATED",
    category: "auth",
    status: "success",
    statusCode: 200,
    resource: "Auth",
    resourceId: req.user._id,
    description: `${user.email} updated profile (${Object.keys(updates).join(", ")})`,
    metadata: { updatedFields: Object.keys(updates) },
    req,
  });

  res.status(200).json({
    success: true,
    message: "Profile updated successfully.",
    user: formatPublicUser(user),
  });
});

export const refresh = asyncHandler(async (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  const incomingToken = req.body?.refreshToken || cookies.refreshToken;

  if (!incomingToken) {
    throw new ApiError(401, "Refresh token required");
  }

  let decoded;
  try {
    decoded = jwt.verify(incomingToken, env.jwtRefreshSecret, {
      algorithms: ["HS256"],
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
    });
  } catch {
    await logAudit({
      action: "TOKEN_REFRESH_FAILED",
      category: "auth",
      status: "failure",
      statusCode: 401,
      resource: "Auth",
      description: "Refresh token verification failed",
      req,
    });
    throw new ApiError(401, "Invalid refresh token");
  }

  if (decoded.type !== "refresh") {
    throw new ApiError(401, "Invalid token type");
  }

  const user = await User.findOne({
    _id: decoded.sub,
    isActive: true,
    isDeleted: false,
  }).select("+sessions.token name email role organizationId isSuperAdmin tokenVersion approvalStatus");

  if (!user) {
    throw new ApiError(401, "Invalid refresh token");
  }

  const approvalStatus = getEffectiveApprovalStatus(user);
  if (approvalStatus === "pending") {
    clearAuthCookies(res);
    throw new ApiError(403, APPROVAL_MESSAGES.PENDING_LOGIN);
  }
  if (approvalStatus === "rejected") {
    clearAuthCookies(res);
    throw new ApiError(403, APPROVAL_MESSAGES.REJECTED);
  }

  const hashedIncoming = hashToken(incomingToken);
  const session = user.sessions.find((s) => s.token === hashedIncoming);

  if (!session) {
    user.tokenVersion += 1;
    user.sessions = [];
    await user.save({ validateBeforeSave: false });
    clearAuthCookies(res);

    await logAudit({
      userId: user._id,
      organizationId: user.organizationId || null,
      userEmail: user.email || "",
      userName: user.name || "",
      userRole: user.role || "",
      isSuperAdmin: Boolean(user.isSuperAdmin),
      action: "TOKEN_THEFT_DETECTED",
      category: "auth",
      status: "blocked",
      statusCode: 401,
      resource: "Auth",
      resourceId: user._id,
      description: `Refresh token mismatch / possible token theft for ${user.email || user._id}`,
      req,
    });
    throw new ApiError(401, "Refresh token mismatch");
  }

  const rememberMe = Boolean(session.rememberMe ?? decoded.rm ?? true);
  const tokens = signTokens(user, { rememberMe });
  session.token = hashToken(tokens.refreshToken);
  await user.save({ validateBeforeSave: false });

  setAuthCookies(res, tokens, { rememberMe });

  await logAudit({
    userId: user._id,
    organizationId: user.organizationId || null,
    userEmail: user.email || "",
    userName: user.name || "",
    userRole: user.role || "",
    isSuperAdmin: Boolean(user.isSuperAdmin),
    action: "TOKEN_REFRESH",
    category: "auth",
    status: "success",
    statusCode: 200,
    resource: "Auth",
    resourceId: user._id,
    description: `${user.email || user._id} refreshed session token`,
    req,
  });

  res.status(200).json({
    success: true,
    token: tokens.accessToken,
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
});

export const logout = asyncHandler(async (req, res) => {
  const userId = req.user._id;

  await User.updateOne(
    { _id: userId },
    {
      $inc: { tokenVersion: 1 },
      $set: { sessions: [] },
    },
  );

  clearAuthCookies(res);

  await logAudit({
    userId,
    organizationId: req.user.organizationId || null,
    userEmail: req.user.email,
    userName: req.user.name,
    userRole: req.user.role,
    isSuperAdmin: Boolean(req.user.isSuperAdmin),
    action: "LOGOUT",
    category: "auth",
    status: "success",
    statusCode: 200,
    resource: "Auth",
    description: `${req.user.email || userId} logged out`,
    req,
  });

  res.status(200).json({
    success: true,
    message: "Logged out successfully",
  });
});
