import express from "express";
import { body, query } from "express-validator";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import {
  createOrderRateLimiter,
  verifyPaymentRateLimiter,
} from "../middlewares/paymentRateLimit.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import { PAYMENT_STATUSES } from "../models/payment.model.js";
import {
  createOrder,
  downloadInvoicePdf,
  getInvoiceJson,
  getPaymentHistory,
  getPricing,
  handleRazorpayWebhook,
  reconcileOwnOrder,
  recordInvoiceDownloaded,
  verifyPayment,
} from "../controllers/payment.controller.js";

const router = express.Router();

const historyQueryValidation = [
  query("status")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .toLowerCase()
    .isIn([...PAYMENT_STATUSES, "all"])
    .withMessage(`status must be one of: ${PAYMENT_STATUSES.join(", ")}, all`),
  query("limit")
    .optional({ values: "falsy" })
    .isInt({ min: 1, max: 200 })
    .withMessage("limit must be an integer between 1 and 200"),
  query("scope")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .toLowerCase()
    .isIn(["self", "all"])
    .withMessage("scope must be 'self' or 'all'"),
];

const verifyPaymentValidation = [
  body("razorpay_order_id")
    .isString()
    .withMessage("razorpay_order_id is required")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("razorpay_order_id is required"),
  body("razorpay_payment_id")
    .isString()
    .withMessage("razorpay_payment_id is required")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("razorpay_payment_id is required"),
  body("razorpay_signature")
    .isString()
    .withMessage("razorpay_signature is required")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("razorpay_signature is required"),
];

// Public webhook endpoint (raw body parsed in app.js before express.json)
router.post("/webhook", handleRazorpayWebhook);

// Public read-only pricing endpoint (no DB writes, stays in sync with create-order)
router.get("/pricing", getPricing);

router.get("/history", authMiddleware, historyQueryValidation, validateRequest, getPaymentHistory);
router.post("/create-order", authMiddleware, createOrderRateLimiter, createOrder);
router.post("/verify", authMiddleware, verifyPaymentRateLimiter, verifyPaymentValidation, validateRequest, verifyPayment);
router.post("/reconcile", authMiddleware, verifyPaymentRateLimiter, reconcileOwnOrder);
router.get("/:orderId/invoice.pdf", authMiddleware, downloadInvoicePdf);
router.get("/:orderId/invoice", authMiddleware, getInvoiceJson);
router.post("/:orderId/invoice-downloaded", authMiddleware, recordInvoiceDownloaded);

export default router;
