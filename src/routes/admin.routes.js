import express from "express";
import { body, param, query } from "express-validator";
import { authMiddleware, requireSuperAdmin } from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  listAdminUsers,
  updateUserApproval,
} from "../controllers/admin.controller.js";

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

export default router;
