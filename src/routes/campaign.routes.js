import express from "express";
import { body, param } from "express-validator";
import { authMiddleware } from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  createCampaignLead,
  createEmailTemplate,
  deleteCampaignLead,
  deleteEmailTemplate,
  getCampaignHistory,
  getCampaignHistoryById,
  getCampaignLeads,
  getEmailTemplateById,
  getEmailTemplates,
  launchEmailCampaign,
  sendTestCampaignEmail,
  unsubscribeCampaignLead,
  updateEmailTemplate,
} from "../controllers/campaign.controller.js";

const router = express.Router();

const requiredTrimmedString = (field, label = field) =>
  body(field)
    .isString()
    .withMessage(`${label} is required`)
    .bail()
    .trim()
    .notEmpty()
    .withMessage(`${label} is required`);

const optionalSenderValidation = [
  body("senderName")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("senderName must be a string")
    .trim(),
  body("senderEmail")
    .optional({ values: "falsy" })
    .isString()
    .withMessage("senderEmail must be a string")
    .bail()
    .trim()
    .isEmail()
    .withMessage("Valid senderEmail is required"),
];

const idParamValidation = [
  param("id").isMongoId().withMessage("Invalid ID"),
];

const createLeadValidation = [
  body("name").optional().isString().withMessage("name must be a string").trim(),
  requiredTrimmedString("email", "Email")
    .bail()
    .isEmail()
    .withMessage("Valid email is required"),
  body("businessName").optional().isString().withMessage("businessName must be a string").trim(),
  body("source").optional().isString().withMessage("source must be a string").trim(),
];

const templateBodyValidation = [
  requiredTrimmedString("name", "Template name"),
  requiredTrimmedString("subject", "Email subject"),
  requiredTrimmedString("htmlContent", "HTML content"),
];

const sendTestValidation = [
  requiredTrimmedString("testEmail", "Test email")
    .bail()
    .isEmail()
    .withMessage("Valid testEmail is required"),
  requiredTrimmedString("subject", "Email subject"),
  requiredTrimmedString("htmlContent", "HTML content"),
  ...optionalSenderValidation,
];

const sendCampaignValidation = [
  requiredTrimmedString("campaignTitle", "Campaign title"),
  requiredTrimmedString("subject", "Email subject"),
  requiredTrimmedString("htmlContent", "HTML content"),
  ...optionalSenderValidation,
  body("recipients")
    .isArray({ min: 1, max: 1000 })
    .withMessage("Recipients must be a non-empty array (max 1000 per campaign)")
    .bail()
    .custom((recipients) => {
      for (const item of recipients) {
        if (!item || typeof item !== "object" || typeof item.email !== "string" || !item.email.trim()) {
          throw new Error("Each recipient must include a valid email");
        }
      }
      return true;
    }),
];

const unsubscribeValidation = [
  requiredTrimmedString("email", "Email")
    .bail()
    .isEmail()
    .withMessage("Valid email is required"),
  body("token").optional({ values: "falsy" }).isString().withMessage("token must be a string").trim(),
  body("campaignId").optional({ values: "falsy" }).isString().withMessage("campaignId must be a string").trim(),
  body("reason").optional({ values: "falsy" }).isString().withMessage("reason must be a string").trim().isLength({ max: 500 }),
];

// Public endpoint: no auth required
router.post("/unsubscribe", unsubscribeValidation, validateRequest, unsubscribeCampaignLead);

router.use(authMiddleware);

router.get("/leads", getCampaignLeads);
router.post("/leads", createLeadValidation, validateRequest, createCampaignLead);
router.delete("/leads/:id", idParamValidation, validateRequest, deleteCampaignLead);

router.get("/templates", getEmailTemplates);
router.get("/templates/:id", idParamValidation, validateRequest, getEmailTemplateById);
router.post("/templates", templateBodyValidation, validateRequest, createEmailTemplate);
router.put("/templates/:id", idParamValidation, templateBodyValidation, validateRequest, updateEmailTemplate);
router.delete("/templates/:id", idParamValidation, validateRequest, deleteEmailTemplate);

router.post("/test", sendTestValidation, validateRequest, sendTestCampaignEmail);
router.post("/send", sendCampaignValidation, validateRequest, launchEmailCampaign);

router.get("/history", getCampaignHistory);
router.get("/history/:id", idParamValidation, validateRequest, getCampaignHistoryById);

export default router;
