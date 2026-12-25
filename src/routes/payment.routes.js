import express from "express";
import { body } from "express-validator";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  createOrder,
  handleRazorpayWebhook,
  verifyPayment,
} from "../controllers/payment.controller.js";

const router = express.Router();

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

router.post("/create-order", authMiddleware, createOrder);
router.post("/verify", authMiddleware, verifyPaymentValidation, validateRequest, verifyPayment);

export default router;
