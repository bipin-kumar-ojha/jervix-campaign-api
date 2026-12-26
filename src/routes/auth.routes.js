import express from "express";
import { body } from "express-validator";
import {
  login,
  logout,
  me,
  refresh,
  register,
  updateProfile,
} from "../controllers/auth.controller.js";
import { authMiddleware, requireSuperAdmin } from "../middlewares/auth.middleware.js";
import { loginRateLimiter, registerRateLimiter } from "../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  listActivityLogs,
  listAdminUsers,
  updateUserApproval,
} from "../controllers/admin.controller.js";
import {
  listLogsValidation,
  listUsersValidation,
  updateApprovalValidation,
} from "./admin.routes.js";

const router = express.Router();

router.post(
  "/register",
  registerRateLimiter,
  [
    body("name")
      .isString()
      .withMessage("Full name is required")
      .bail()
      .trim()
      .notEmpty()
      .withMessage("Full name is required"),
    body().custom((payload) => {
      const company = payload?.companyName || payload?.organizationName;
      if (typeof company !== "string" || !company.trim()) {
        throw new Error("Company name is required");
      }
      return true;
    }),
    body("email")
      .trim()
      .isEmail()
      .withMessage("Valid email required"),
    body("password")
      .isString()
      .withMessage("Password is required")
      .bail()
      .isLength({ min: 8 })
      .withMessage("Password must be at least 8 characters"),
  ],
  validateRequest,
  register,
);

router.post(
  "/login",
  loginRateLimiter,
  [
    body("email").trim().isEmail().withMessage("Valid email required"),
    body("password").notEmpty().withMessage("Password required"),
    body("rememberMe").optional().isBoolean().withMessage("rememberMe must be a boolean"),
  ],
  validateRequest,
  login,
);

router.post("/refresh", refresh);

router.get("/me", authMiddleware, me);

router.put(
  "/profile",
  authMiddleware,
  [
    body("name")
      .optional()
      .isString()
      .withMessage("name must be a string")
      .bail()
      .trim()
      .notEmpty()
      .withMessage("name cannot be empty"),
    body("companyName")
      .optional()
      .isString()
      .withMessage("companyName must be a string")
      .bail()
      .trim()
      .notEmpty()
      .withMessage("companyName cannot be empty"),
    body("defaultSenderName")
      .optional({ values: "falsy" })
      .isString()
      .withMessage("defaultSenderName must be a string")
      .trim(),
    body("defaultSenderEmail")
      .optional({ values: "falsy" })
      .isString()
      .withMessage("defaultSenderEmail must be a string")
      .bail()
      .trim()
      .isEmail()
      .withMessage("Valid defaultSenderEmail is required"),
    body("billingAddress")
      .optional()
      .isObject()
      .withMessage("billingAddress must be an object"),
    body("customerGstin")
      .optional({ values: "null" })
      .isString()
      .withMessage("customerGstin must be a string"),
  ],
  validateRequest,
  updateProfile,
);

router.post("/logout", authMiddleware, logout);

router.get(
  "/users",
  authMiddleware,
  requireSuperAdmin,
  listUsersValidation,
  validateRequest,
  listAdminUsers,
);

router.patch(
  "/users/:id/approval",
  authMiddleware,
  requireSuperAdmin,
  updateApprovalValidation,
  validateRequest,
  updateUserApproval,
);

router.get(
  "/logs",
  authMiddleware,
  requireSuperAdmin,
  listLogsValidation,
  validateRequest,
  listActivityLogs,
);

router.get(
  "/activity-logs",
  authMiddleware,
  requireSuperAdmin,
  listLogsValidation,
  validateRequest,
  listActivityLogs,
);

export default router;
