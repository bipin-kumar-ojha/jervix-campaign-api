import express from "express";
import { body, param, query } from "express-validator";
import { authMiddleware, requireSuperAdmin } from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  getAdminPaymentEvents,
  listActivityLogs,
  listAdminPayments,
  listAdminUsers,
  reconcileAdminPayment,
  updateUserApproval,
} from "../controllers/admin.controller.js";
import { PAYMENT_STATUSES } from "../models/payment.model.js";
import {
  ACTIVITY_LOG_CATEGORIES,
  ACTIVITY_LOG_STATUSES,
} from "../models/activityLog.model.js";

const router = express.Router();

export const listUsersValidation = [
  query("status")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .toLowerCase()
    .isIn(["pending", "approved", "rejected", "all"])
    .withMessage("status must be one of: pending, approved, rejected, all"),
];

export const listLogsValidation = [
  query("page")
    .optional({ values: "falsy" })
    .isInt({ min: 1 })
    .withMessage("page must be a positive integer"),
  query("limit")
    .optional({ values: "falsy" })
    .isInt({ min: 1, max: 200 })
    .withMessage("limit must be an integer between 1 and 200"),
  query("action")
    .optional({ values: "falsy" })
    .isString()
    .trim(),
  query("category")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .toLowerCase()
    .isIn([...ACTIVITY_LOG_CATEGORIES, "all"])
    .withMessage(`category must be one of: ${ACTIVITY_LOG_CATEGORIES.join(", ")}, all`),
  query("status")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .toLowerCase()
    .isIn([...ACTIVITY_LOG_STATUSES, "all"])
    .withMessage(`status must be one of: ${ACTIVITY_LOG_STATUSES.join(", ")}, all`),
  query("email")
    .optional({ values: "falsy" })
    .isString()
    .trim(),
  query("organizationId")
    .optional({ values: "falsy" })
    .isMongoId()
    .withMessage("Invalid organizationId"),
  query("userId")
    .optional({ values: "falsy" })
    .isMongoId()
    .withMessage("Invalid userId"),
  query("search")
    .optional({ values: "falsy" })
    .isString()
    .trim(),
  query("startDate")
    .optional({ values: "falsy" })
    .isISO8601()
    .withMessage("startDate must be a valid ISO date"),
  query("endDate")
    .optional({ values: "falsy" })
    .isISO8601()
    .withMessage("endDate must be a valid ISO date"),
];

export const updateApprovalValidation = [
  param("id").isMongoId().withMessage("Invalid user ID"),
  body().custom((payload = {}) => {
    const raw = payload.approvalStatus ?? payload.status;
    if (typeof raw === "string" && raw.trim()) {
      const normalized = raw.trim().toLowerCase();
      if (["approved", "rejected", "pending"].includes(normalized)) {
        return true;
      }
      throw new Error("approvalStatus must be 'approved', 'rejected', or 'pending'");
    }
    if (typeof payload.isApproved === "boolean") {
      return true;
    }
    throw new Error("approvalStatus (or status / isApproved) is required");
  }),
];

router.use(authMiddleware, requireSuperAdmin);

router.get("/users", listUsersValidation, validateRequest, listAdminUsers);
router.patch(
  "/users/:id/approval",
  updateApprovalValidation,
  validateRequest,
  updateUserApproval,
);
export const listAdminPaymentsValidation = [
  query("page")
    .optional({ values: "falsy" })
    .isInt({ min: 1 })
    .withMessage("page must be a positive integer"),
  query("limit")
    .optional({ values: "falsy" })
    .isInt({ min: 1, max: 200 })
    .withMessage("limit must be an integer between 1 and 200"),
  query("status")
    .optional({ values: "falsy" })
    .isString()
    .trim()
    .toLowerCase()
    .isIn([...PAYMENT_STATUSES, "all"])
    .withMessage(`status must be one of: ${PAYMENT_STATUSES.join(", ")}, all`),
  query("userId")
    .optional({ values: "falsy" })
    .isMongoId()
    .withMessage("Invalid userId"),
  query("organizationId")
    .optional({ values: "falsy" })
    .isMongoId()
    .withMessage("Invalid organizationId"),
  query("startDate")
    .optional({ values: "falsy" })
    .isISO8601()
    .withMessage("startDate must be a valid ISO date"),
  query("endDate")
    .optional({ values: "falsy" })
    .isISO8601()
    .withMessage("endDate must be a valid ISO date"),
];

router.get("/logs", listLogsValidation, validateRequest, listActivityLogs);
router.get("/activity-logs", listLogsValidation, validateRequest, listActivityLogs);
router.get("/payments", listAdminPaymentsValidation, validateRequest, listAdminPayments);
router.get("/payments/:orderId/events", getAdminPaymentEvents);
router.post("/payments/:orderId/reconcile", reconcileAdminPayment);

export default router;
