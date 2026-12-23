import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { logActivity } from "../services/activityLog.service.js";

export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const ip = ipKeyGenerator(req);
    const email = String(req.body?.email || "unknown").toLowerCase().trim();
    return `${ip}-${email}`;
  },
  handler: (req, res, next, options) => {
    void next;
    logActivity({
      action: "LOGIN_RATE_LIMITED",
      category: "auth",
      status: "blocked",
      resource: "Auth",
      statusCode: options.statusCode || 429,
      description: `Login blocked by rate limiter for ${String(req.body?.email || "unknown").toLowerCase().trim()}`,
      metadata: { email: String(req.body?.email || "").toLowerCase().trim() },
      req,
    }).catch(() => null);
    res.status(options.statusCode || 429).json(options.message);
  },
  message: {
    success: false,
    message: "Too many login attempts. Please try again after 15 minutes.",
  },
});

export const registerRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res, next, options) => {
    void next;
    logActivity({
      action: "REGISTER_RATE_LIMITED",
      category: "auth",
      status: "blocked",
      resource: "Auth",
      statusCode: options.statusCode || 429,
      description: `Registration blocked by rate limiter for ${String(req.body?.email || "unknown").toLowerCase().trim()}`,
      metadata: { email: String(req.body?.email || "").toLowerCase().trim() },
      req,
    }).catch(() => null);
    res.status(options.statusCode || 429).json(options.message);
  },
  message: {
    success: false,
    message: "Too many registration attempts. Please try again later.",
  },
});
