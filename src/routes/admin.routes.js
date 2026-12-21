import express from "express";
import { body, param, query } from "express-validator";
import { authMiddleware, requireAdmin } from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  listAdminUsers,
  updateUserApproval,
} from "../controllers/admin.controller.js";

const router = express.Router();

router.use(authMiddleware, requireAdmin);

router.get(
  "/users",
  [
    query("status")
      .optional({ values: "falsy" })
      .isString()
      .trim()
      .toLowerCase()
      .isIn(["pending", "approved", "rejected", "all"])
      .withMessage("status must be one of: pending, approved, rejected, all"),
  ],
  validateRequest,
  listAdminUsers,
);

router.patch(
  "/users/:id/approval",
  [
    param("id").isMongoId().withMessage("Invalid user ID"),
    body("status")
      .isString()
      .withMessage("status is required")
      .bail()
      .trim()
      .toLowerCase()
      .isIn(["approved", "rejected"])
      .withMessage("status must be 'approved' or 'rejected'"),
  ],
  validateRequest,
  updateUserApproval,
);

export default router;
