import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { logActivity } from "../services/activityLog.service.js";

const createPaymentRateHandler = (action, message) => (req, res, next, options) => {
  void next;
  logActivity({
    action,
    category: "payment",
    status: "blocked",
    statusCode: options.statusCode || 429,
    resource: "Payment",
    description: `${action} triggered for ${req.user?.email || ipKeyGenerator(req)}`,
    req,
  }).catch(() => null);
  res.status(options.statusCode || 429).json({
    success: false,
    message,
    code: "RATE_LIMITED",
  });
};

export const createOrderRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?._id || ipKeyGenerator(req)),
  handler: createPaymentRateHandler(
    "PAYMENT_CREATE_ORDER_RATE_LIMITED",
    "Too many payment attempts. Please wait a few minutes before creating another order.",
  ),
});

export const verifyPaymentRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?._id || ipKeyGenerator(req)),
  handler: createPaymentRateHandler(
    "PAYMENT_VERIFY_RATE_LIMITED",
    "Too many payment verification attempts. Please wait a few minutes and try again.",
  ),
});
