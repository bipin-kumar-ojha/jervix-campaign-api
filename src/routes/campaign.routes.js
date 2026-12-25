import express from "express";
import { body, param } from "express-validator";
import {
  authMiddleware,
  requireActiveSubscription,
  requireSuperAdminTemplateManager,
} from "../middlewares/auth.middleware.js";
import { validateRequest } from "../middlewares/validateRequest.js";
import {
  assignEmailTemplate,
  createCampaignLead,
  createContactGroup,
  createEmailTemplate,
  deleteCampaignLead,
  deleteContactGroup,
  deleteEmailTemplate,
  getCampaignHistory,
  getCampaignHistoryById,
  getCampaignLeads,
  getCampaignQuota,
  getContactGroups,
  getEmailTemplateById,
  getEmailTemplates,
  handleBrevoWebhook,
  importCampaignLeads,
  launchEmailCampaign,
  sendTestCampaignEmail,
  syncAllCampaignStatuses,
  syncCampaignStatus,
  unsubscribeCampaignLead,
  updateCampaignLead,
  updateEmailTemplate,
  validateCampaignEmails,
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

const optionalGroupsValidation = [
  body("groups")
    .optional()
    .custom((value) => {
      if (typeof value === "string") return true;
      if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        return true;
      }
      throw new Error("groups must be an array of strings or a comma-separated string");
    }),
  body("group").optional().isString().withMessage("group must be a string").trim(),
];

const optionalLeadDetailsValidation = [
  body(["website", "websiteUrl", "url"])
    .optional({ nullable: true })
    .isString()
    .withMessage("website must be a string")
    .trim()
    .isLength({ max: 500 })
    .withMessage("website must be at most 500 characters"),
  body(["phone", "mobile", "phoneNumber", "whatsapp"])
    .optional({ nullable: true })
    .isString()
    .withMessage("phone must be a string")
    .trim()
    .isLength({ max: 40 })
    .withMessage("phone must be at most 40 characters"),
  body(["location", "city", "address"])
    .optional({ nullable: true })
    .isString()
    .withMessage("location must be a string")
    .trim()
    .isLength({ max: 500 })
    .withMessage("location must be at most 500 characters"),
  body(["category", "businessCategory", "industry"])
    .optional({ nullable: true })
    .isString()
    .withMessage("category must be a string")
    .trim()
    .isLength({ max: 120 })
    .withMessage("category must be at most 120 characters"),
];

const createLeadValidation = [
  body("name").optional().isString().withMessage("name must be a string").trim(),
  requiredTrimmedString("email", "Email")
    .bail()
    .isEmail()
    .withMessage("Valid email is required"),
  body("businessName").optional().isString().withMessage("businessName must be a string").trim(),
  body("source").optional().isString().withMessage("source must be a string").trim(),
  ...optionalGroupsValidation,
  ...optionalLeadDetailsValidation,
];

const optionalBounceValidation = [
  body("bounced")
    .optional()
    .isBoolean()
    .withMessage("bounced must be a boolean"),
  body("emailStatus")
    .optional({ nullable: true })
    .isString()
    .withMessage("emailStatus must be a string")
    .trim()
    .isLength({ max: 40 })
    .withMessage("emailStatus must be at most 40 characters"),
  body("bounceReason")
    .optional({ nullable: true })
    .isString()
    .withMessage("bounceReason must be a string")
    .trim()
    .isLength({ max: 500 })
    .withMessage("bounceReason must be at most 500 characters"),
  body("bounceStatus")
    .optional({ nullable: true })
    .isString()
    .withMessage("bounceStatus must be a string")
    .trim()
    .isLength({ max: 60 })
    .withMessage("bounceStatus must be at most 60 characters"),
  body("bouncedAt")
    .optional({ nullable: true, values: "falsy" })
    .isISO8601()
    .withMessage("bouncedAt must be a valid ISO date"),
];

const updateLeadValidation = [
  body("name").optional().isString().withMessage("name must be a string").trim(),
  body("businessName").optional().isString().withMessage("businessName must be a string").trim(),
  body("source").optional().isString().withMessage("source must be a string").trim(),
  ...optionalGroupsValidation,
  ...optionalLeadDetailsValidation,
  ...optionalBounceValidation,
];

const createGroupValidation = [
  requiredTrimmedString("name", "Group name")
    .bail()
    .isLength({ max: 100 })
    .withMessage("Group name must be at most 100 characters"),
  body("description")
    .optional()
    .isString()
    .withMessage("description must be a string")
    .trim()
    .isLength({ max: 300 })
    .withMessage("description must be at most 300 characters"),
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

// Public endpoints: no auth required
router.post("/unsubscribe", unsubscribeValidation, validateRequest, unsubscribeCampaignLead);
router.post("/webhooks/brevo", handleBrevoWebhook);

router.use(authMiddleware);

const importLeadsValidation = [
  body().custom((payload = {}) => {
    const list = payload.leads ?? payload.contacts ?? payload.rows;
    if (!Array.isArray(list) || list.length === 0 || list.length > 2000) {
      throw new Error("leads (or contacts / rows) must be a non-empty array (max 2000)");
    }
    return true;
  }),
];

router.get("/leads", getCampaignLeads);
router.post("/leads", createLeadValidation, validateRequest, createCampaignLead);
router.post("/leads/import", importLeadsValidation, validateRequest, importCampaignLeads);
router.put("/leads/:id", idParamValidation, updateLeadValidation, validateRequest, updateCampaignLead);
router.patch("/leads/:id", idParamValidation, updateLeadValidation, validateRequest, updateCampaignLead);
router.delete("/leads/:id", idParamValidation, validateRequest, deleteCampaignLead);

router.get("/groups", getContactGroups);
router.post("/groups", createGroupValidation, validateRequest, createContactGroup);
router.delete("/groups/:id", idParamValidation, validateRequest, deleteContactGroup);

router.get("/templates", getEmailTemplates);
router.get("/templates/:id", idParamValidation, validateRequest, getEmailTemplateById);
router.post("/templates", requireSuperAdminTemplateManager, templateBodyValidation, validateRequest, createEmailTemplate);
router.put("/templates/:id", requireSuperAdminTemplateManager, idParamValidation, templateBodyValidation, validateRequest, updateEmailTemplate);
router.put("/templates/:id/assign", requireSuperAdminTemplateManager, idParamValidation, validateRequest, assignEmailTemplate);
router.delete("/templates/:id", requireSuperAdminTemplateManager, idParamValidation, validateRequest, deleteEmailTemplate);

const validateEmailsValidation = [
  body().custom((payload = {}) => {
    const list = payload.emails ?? payload.recipients;
    if (!Array.isArray(list) || list.length === 0 || list.length > 1000) {
      throw new Error("emails (or recipients) must be a non-empty array (max 1000)");
    }
    return true;
  }),
];

router.post("/validate-emails", validateEmailsValidation, validateRequest, validateCampaignEmails);
router.post("/test", requireActiveSubscription, sendTestValidation, validateRequest, sendTestCampaignEmail);
router.post("/send", requireActiveSubscription, sendCampaignValidation, validateRequest, launchEmailCampaign);

router.get("/quota", getCampaignQuota);
router.get("/history", getCampaignHistory);
router.post("/history/sync", syncAllCampaignStatuses);
router.get("/history/:id", idParamValidation, validateRequest, getCampaignHistoryById);
router.post("/history/:id/sync", idParamValidation, validateRequest, syncCampaignStatus);

export default router;
