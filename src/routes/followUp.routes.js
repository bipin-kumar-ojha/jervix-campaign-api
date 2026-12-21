import express from "express";
import { body, param } from "express-validator";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  FOLLOW_UP_CHANNELS,
  FOLLOW_UP_OUTCOMES,
} from "../models/clientFollowUp.model.js";
import {
  addFollowUpLog,
  createFollowUp,
  deleteFollowUp,
  getFollowUps,
  updateFollowUp,
} from "../controllers/followUp.controller.js";

const router = express.Router();
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const requiredTrimmedString = (field, label = field, max = 500) =>
  body(field)
    .isString()
    .withMessage(`${label} is required`)
    .bail()
    .trim()
    .notEmpty()
    .withMessage(`${label} is required`)
    .bail()
    .isLength({ max })
    .withMessage(`${label} must be at most ${max} characters`);

const optionalTrimmedString = (field, max = 500) =>
  body(field)
    .optional({ nullable: true })
    .isString()
    .withMessage(`${field} must be a string`)
    .trim()
    .isLength({ max })
    .withMessage(`${field} must be at most ${max} characters`);

const optionalIsoDate = (field, { allowEmpty = true } = {}) =>
  body(field)
    .optional({ nullable: true })
    .isString()
    .withMessage(`${field} must be a string`)
    .bail()
    .trim()
    .custom((value) => {
      if (value === "" && allowEmpty) return true;
      if (!ISO_DATE_REGEX.test(value)) {
        throw new Error(`${field} must be in YYYY-MM-DD format`);
      }
      return true;
    });

const idParamValidation = [
  param("id").isMongoId().withMessage("Invalid follow-up ID"),
];

const optionalCommonFieldsValidation = [
  body("channel")
    .optional()
    .isIn(FOLLOW_UP_CHANNELS)
    .withMessage(`channel must be one of: ${FOLLOW_UP_CHANNELS.join(", ")}`),
  optionalTrimmedString("socialLink", 500),
  optionalTrimmedString("phone", 40),
  body("email")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("email must be a string")
    .bail()
    .trim()
    .isEmail()
    .withMessage("Valid email is required"),
  optionalTrimmedString("location", 500),
  optionalTrimmedString("category", 120),
  optionalTrimmedString("website", 500),
  optionalIsoDate("visitDate", { allowEmpty: true }),
  optionalTrimmedString("visitedBy", 150),
  body("outcome")
    .optional()
    .isIn(FOLLOW_UP_OUTCOMES)
    .withMessage(`outcome must be one of: ${FOLLOW_UP_OUTCOMES.join(", ")}`),
  optionalIsoDate("followUpDate", { allowEmpty: true }),
  optionalTrimmedString("followUpNote", 2000),
  body("followUpCompleted")
    .optional()
    .isBoolean()
    .withMessage("followUpCompleted must be a boolean"),
];

const createFollowUpValidation = [
  requiredTrimmedString("businessName", "Business name", 200),
  requiredTrimmedString("contactPerson", "Contact person", 150),
  requiredTrimmedString("remarks", "Remarks", 5000),
  ...optionalCommonFieldsValidation,
];

const updateFollowUpValidation = [
  body("businessName")
    .optional()
    .isString()
    .withMessage("businessName must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("businessName cannot be empty")
    .bail()
    .isLength({ max: 200 }),
  body("contactPerson")
    .optional()
    .isString()
    .withMessage("contactPerson must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("contactPerson cannot be empty")
    .bail()
    .isLength({ max: 150 }),
  body("remarks")
    .optional()
    .isString()
    .withMessage("remarks must be a string")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("remarks cannot be empty")
    .bail()
    .isLength({ max: 5000 }),
  ...optionalCommonFieldsValidation,
  body("movedToContacts")
    .optional()
    .isBoolean()
    .withMessage("movedToContacts must be a boolean"),
  body("movedAt")
    .optional({ nullable: true, values: "falsy" })
    .isISO8601()
    .withMessage("movedAt must be a valid ISO date"),
  optionalTrimmedString("movedLeadId", 120),
  body("logs")
    .optional()
    .isArray()
    .withMessage("logs must be an array")
    .bail()
    .custom((logs) => {
      for (const entry of logs) {
        if (!entry || typeof entry !== "object" || typeof entry.note !== "string" || !entry.note.trim()) {
          throw new Error("Each log entry must include a non-empty note");
        }
      }
      return true;
    }),
];

const addLogValidation = [
  requiredTrimmedString("note", "Note", 2000),
  body("channel")
    .optional({ values: "falsy" })
    .isIn(FOLLOW_UP_CHANNELS)
    .withMessage(`channel must be one of: ${FOLLOW_UP_CHANNELS.join(", ")}`),
  body("outcome")
    .optional({ values: "falsy" })
    .isIn(FOLLOW_UP_OUTCOMES)
    .withMessage(`outcome must be one of: ${FOLLOW_UP_OUTCOMES.join(", ")}`),
  optionalIsoDate("nextFollowUpDate", { allowEmpty: true }),
  body("followUpCompleted")
    .optional()
    .isBoolean()
    .withMessage("followUpCompleted must be a boolean"),
  optionalTrimmedString("addedBy", 150),
];

router.use(authMiddleware);

router.get("/", getFollowUps);
router.post("/", createFollowUpValidation, validateRequest, createFollowUp);
router.put("/:id", idParamValidation, updateFollowUpValidation, validateRequest, updateFollowUp);
router.post("/:id/logs", idParamValidation, addLogValidation, validateRequest, addFollowUpLog);
router.delete("/:id", idParamValidation, validateRequest, deleteFollowUp);

export default router;
