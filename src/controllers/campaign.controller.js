import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import CampaignLead from "../models/campaignLead.model.js";
import ContactGroup from "../models/contactGroup.model.js";
import EmailTemplate from "../models/emailTemplate.model.js";
import EmailCampaign from "../models/emailCampaign.model.js";
import WebsiteLead from "../models/websiteLead.model.js";
import Partner from "../models/partner.model.js";
import { env } from "../config/env.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import {
  fetchBrevoAccount,
  fetchBrevoDailyReport,
  sendEmail,
} from "../services/mail.service.js";
import { logAudit } from "../services/audit.service.js";
import { logActivity } from "../services/activityLog.service.js";
import {
  applyEventsToCampaign,
  isPermanentBounceRecipient,
  normalizeBrevoEvent,
  syncBouncedLeadsFromRecipients,
  syncCampaignsBatchWithBrevo,
  syncCampaignWithBrevo,
} from "../services/brevoEvents.service.js";
import {
  IMPORT_DNS_BATCH_SIZE,
  checkDomainMx,
  getDisposableDomainsSet,
  isDisposableDomain,
  isMxCheckEnabled,
  isRoleAddressEmail,
  validateEmail,
  validateEmailsBatch,
} from "../utils/emailValidator.util.js";

const AUTO_SYNC_TTL_MS = 2 * 60 * 1000;
const isCampaignSyncStale = (campaign, forceSync = false) => {
  if (forceSync) return true;
  if (!campaign?.lastSyncedAt) return true;
  const lastMs = new Date(campaign.lastSyncedAt).getTime();
  if (Number.isNaN(lastMs)) return true;
  return Date.now() - lastMs >= AUTO_SYNC_TTL_MS;
};
import crypto from "crypto";
import {
  buildUnsubscribeUrl,
  createUnsubscribeToken,
  verifyUnsubscribeToken,
} from "../utils/unsubscribe.util.js";
import {
  buildTenantFilter,
  tenantCreateFields,
} from "../utils/tenantScope.util.js";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROGRESS_FLUSH_INTERVAL = 10;

const isSuperAdminUser = (user) => {
  if (!user) return false;
  const email = trimString(user.email).toLowerCase();
  return user.isSuperAdmin === true && email === env.superAdminEmail;
};

const getNewUserWarmupDays = () => {
  const parsed = Number.parseInt(process.env.NEW_USER_WARMUP_DAYS || String(env.newUserWarmupDays || 2), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 2;
};

const getNewUserDailyLimit = () => {
  const parsed = Number.parseInt(process.env.NEW_USER_DAILY_LIMIT || String(env.newUserDailyLimit || 20), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 20;
};

export const getNewUserWarmupState = (user, now = new Date()) => {
  const warmupDays = getNewUserWarmupDays();
  const warmupDailyLimit = getNewUserDailyLimit();

  if (isSuperAdminUser(user) || warmupDays <= 0 || !user?.planStartedAt) {
    return {
      isWarmup: false,
      warmupDays,
      warmupDailyLimit,
      warmupEndsAt: null,
    };
  }

  const startMs = new Date(user.planStartedAt).getTime();
  if (Number.isNaN(startMs)) {
    return {
      isWarmup: false,
      warmupDays,
      warmupDailyLimit,
      warmupEndsAt: null,
    };
  }

  const endsAtMs = startMs + warmupDays * 24 * 60 * 60 * 1000;
  const isWarmup = now.getTime() < endsAtMs;
  return {
    isWarmup,
    warmupDays,
    warmupDailyLimit,
    warmupEndsAt: isWarmup ? new Date(endsAtMs).toISOString() : null,
  };
};

const getCampaignSendConcurrency = () => {
  const parsed = Number.parseInt(process.env.CAMPAIGN_SEND_CONCURRENCY || "3", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 3;
  return Math.min(parsed, 20);
};

const getCampaignSendDelayMs = () => {
  if (process.env.CAMPAIGN_SEND_DELAY_MS !== undefined) {
    const parsed = Number.parseInt(process.env.CAMPAIGN_SEND_DELAY_MS, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.min(parsed, 2000) : 0;
  }
  return process.env.NODE_ENV === "test" ? 0 : 150;
};

const delayMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DEFAULT_PROMO_TEMPLATE = {
  name: "Free Single-Page Website – Valid till 31st Dec 2026",
  subject: "Claim a Free Single-Page Website for {{business_name}} – Valid till 31st Dec 2026",
  isDefault: true,
  htmlContent: `
<div style="margin:0;padding:0;background:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden;">
          <tr>
            <td style="background:#14213d;padding:24px 32px;color:#ffffff;">
              <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:#93c5fd;font-weight:600;">Jervix Technologies • Limited Year-End Offer</div>
              <h1 style="margin:8px 0 0;font-size:22px;line-height:1.35;color:#ffffff;">Free Single-Page Website for {{business_name}}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;color:#1f2937;font-size:15px;line-height:1.65;">
              <p style="margin:0 0 16px;">Hi {{name}},</p>
              <p style="margin:0 0 16px;">
                We are helping growth-focused teams like <strong>{{business_name}}</strong> launch a high-converting online presence at zero development cost.
                Claim a custom-designed, mobile-responsive single-page website built by the <strong>Jervix Technologies</strong> engineering team — valid till <strong>31st Dec 2026</strong>.
              </p>
              <table width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:16px 20px;">
                <tr>
                  <td style="font-size:14px;color:#334155;line-height:1.7;">
                    • Modern custom UI tailored to {{business_name}}<br/>
                    • Lead capture form &amp; WhatsApp CTA integration<br/>
                    • Fast, SEO-ready launch with zero upfront design fee
                  </td>
                </tr>
              </table>
              <p style="margin:24px 0;">
                <a href="https://www.jervix.com" style="display:inline-block;padding:12px 24px;background:#2457f5;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">
                  Claim Your Free Website Preview
                </a>
              </p>
              <p style="margin:0;color:#4b5563;font-size:14px;">
                Warm regards,<br/>
                <strong>Jervix Technologies</strong><br/>
                <a href="https://www.jervix.com" style="color:#2457f5;text-decoration:none;">www.jervix.com</a>
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 32px;background:#f9fafb;border-top:1px solid #e5e7eb;font-size:12px;color:#6b7280;">
              Offer valid till 31st Dec 2026. Reply to this email if you would like to schedule a quick walkthrough.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</div>
  `.trim(),
};

const trimString = (value) => (typeof value === "string" ? value.trim() : "");

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

export const applyMergeTags = (
  text = "",
  { name, businessName, unsubscribeUrl } = {},
  { escapeHtmlValues = false } = {},
) => {
  const safeName = trimString(name) || "Partner";
  const safeBusinessName = trimString(businessName) || "Your Business";
  const safeUnsubscribeUrl = trimString(unsubscribeUrl) || buildUnsubscribeUrl();

  const nameValue = escapeHtmlValues ? escapeHtml(safeName) : safeName;
  const businessValue = escapeHtmlValues ? escapeHtml(safeBusinessName) : safeBusinessName;
  const unsubscribeValue = escapeHtmlValues ? escapeHtml(safeUnsubscribeUrl) : safeUnsubscribeUrl;

  return String(text)
    .replace(/\{\{\s*name\s*\}\}/gi, () => nameValue)
    .replace(/\{\{\s*business_name\s*\}\}/gi, () => businessValue)
    .replace(/\{\{\s*unsubscribe_url\s*\}\}/gi, () => unsubscribeValue);
};

const buildUnsubscribeHeaders = (unsubscribeUrl) => ({
  "List-Unsubscribe": `<${unsubscribeUrl}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});

const resolveSenderConfig = (body = {}, user = null) => {
  const senderName = trimString(body.senderName)
    || trimString(user?.defaultSenderName)
    || trimString(user?.companyName)
    || process.env.BREVO_FROM_NAME?.trim()
    || "Jervix Technologies";

  const explicitEmail = trimString(body.senderEmail).toLowerCase();
  const userDefaultEmail = trimString(user?.defaultSenderEmail).toLowerCase();
  const envDefaultEmail = process.env.BREVO_FROM_EMAIL?.trim().toLowerCase()
    || process.env.MAIL_FROM?.trim().toLowerCase()
    || "info@jervix.com";

  const senderEmail = explicitEmail || userDefaultEmail || envDefaultEmail;
  const useCustomFrom = Boolean(explicitEmail || userDefaultEmail);

  return {
    senderName,
    senderEmail,
    from: useCustomFrom ? { email: senderEmail, name: senderName } : undefined,
    fromName: senderName,
    replyTo: senderEmail,
  };
};

const isLegacyLeadsUser = (user) => {
  if (!env.includeLegacyLeads) return false;
  const email = trimString(user?.email).toLowerCase();
  return user?.role === "admin" || (email && email === env.legacyLeadsAdminEmail);
};

const escapeRegex = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeGroupNames = (rawGroups, rawGroup) => {
  const candidates = [];

  if (Array.isArray(rawGroups)) {
    candidates.push(...rawGroups);
  } else if (typeof rawGroups === "string") {
    candidates.push(...rawGroups.split(","));
  }

  if (typeof rawGroup === "string" && rawGroup.trim()) {
    candidates.push(...rawGroup.split(","));
  }

  const seen = new Set();
  const normalized = [];

  for (const entry of candidates) {
    if (typeof entry !== "string") continue;
    const clean = entry.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(clean);
  }

  return normalized;
};

const serializeGroup = (group) => ({
  id: String(group._id),
  _id: group._id,
  name: trimString(group.name),
  description: trimString(group.description),
  createdAt: group.createdAt || null,
  updatedAt: group.updatedAt || null,
});

const LEAD_FIELD_ALIASES = {
  website: ["website", "websiteUrl", "url"],
  phone: ["phone", "mobile", "phoneNumber", "whatsapp"],
  location: ["location", "city", "address"],
  category: ["category", "businessCategory", "industry"],
};

const pickLeadFieldValue = (body = {}, field) => {
  const keys = LEAD_FIELD_ALIASES[field] || [field];
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined) {
      return { provided: true, value: trimString(body[key]) };
    }
  }
  return { provided: false, value: "" };
};

const serializeLead = (lead) => {
  const groups = normalizeGroupNames(lead.groups, lead.group);
  return {
    id: String(lead._id),
    _id: lead._id,
    name: trimString(lead.name),
    email: trimString(lead.email).toLowerCase(),
    businessName: trimString(lead.businessName),
    source: trimString(lead.source) || "Manual Entry",
    groups,
    group: groups[0] || "",
    website: trimString(lead.website || lead.websiteUrl),
    phone: trimString(lead.phone || lead.whatsapp),
    location: trimString(lead.location),
    category: trimString(lead.category),
    unsubscribed: Boolean(lead.unsubscribed),
    unsubscribedAt: lead.unsubscribedAt || null,
    unsubscribeReason: trimString(lead.unsubscribeReason),
    bounced: Boolean(lead.bounced),
    bouncedAt: lead.bouncedAt || null,
    bounceReason: trimString(lead.bounceReason),
    bounceStatus: trimString(lead.bounceStatus),
    emailStatus: trimString(lead.emailStatus) || (lead.bounced ? "bounced" : "active"),
    isRoleAddress: Boolean(lead.isRoleAddress),
    createdAt: lead.createdAt || null,
  };
};

const normalizeAssignedUserIds = (raw) => {
  if (!Array.isArray(raw)) {
    throw new ApiError(400, "assignedTo must be an array of user IDs");
  }

  const seen = new Set();
  const ids = [];
  for (const item of raw) {
    const id = String(typeof item === "object" && item?._id ? item._id : item || "").trim();
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      throw new ApiError(400, `Invalid user ID in assignedTo: ${id || "(empty)"}`);
    }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
};

const verifyUsersExist = async (userIds = []) => {
  if (userIds.length === 0) return [];
  const canQuery =
    mongoose.connection.readyState === 1
    || User.find !== mongoose.Model.find;
  if (!canQuery) return userIds;

  const found = await User.find({
    _id: { $in: userIds },
    isDeleted: false,
  })
    .select("_id name email companyName")
    .lean();

  const foundSet = new Set(found.map((u) => String(u._id)));
  const missing = userIds.filter((id) => !foundSet.has(String(id)));
  if (missing.length > 0) {
    throw new ApiError(400, `User(s) not found for assignment: ${missing.join(", ")}`);
  }
  return found;
};

const canUserAccessTemplate = (template, user) => {
  if (!template) return false;
  if (isSuperAdminUser(user)) return true;
  if (template.isDefault === true || template.assignToAll === true) return true;

  const userId = String(user?._id || "");
  if (!userId) return false;
  const list = Array.isArray(template.assignedTo) ? template.assignedTo : [];
  return list.some((entry) => {
    const id = typeof entry === "object" && entry?._id ? String(entry._id) : String(entry || "");
    return id === userId;
  });
};

const populateTemplateAssignedTo = async (queryOrDoc) => {
  if (!queryOrDoc) return queryOrDoc;
  if (typeof queryOrDoc.populate === "function") {
    return queryOrDoc.populate("assignedTo", "name email companyName");
  }
  return queryOrDoc;
};

const formatAssignedUserEntry = (entry) => {
  if (!entry) return null;
  if (typeof entry === "object" && entry._id && (entry.email || entry.name)) {
    return {
      id: String(entry._id),
      _id: entry._id,
      name: trimString(entry.name),
      email: trimString(entry.email).toLowerCase(),
      companyName: trimString(entry.companyName),
    };
  }
  return null;
};

const serializeTemplate = (template) => {
  const rawAssigned = Array.isArray(template.assignedTo) ? template.assignedTo : [];
  const assignedUsers = rawAssigned.map(formatAssignedUserEntry).filter(Boolean);
  const assignedTo = assignedUsers.length > 0
    ? assignedUsers
    : rawAssigned.map((entry) => (typeof entry === "object" && entry?._id ? entry._id : entry)).filter(Boolean);

  return {
    id: String(template._id),
    _id: template._id,
    name: template.name,
    subject: template.subject,
    htmlContent: template.htmlContent,
    isDefault: Boolean(template.isDefault),
    assignToAll: Boolean(template.assignToAll),
    assignedTo,
    assignedUsers,
    createdBy: template.createdBy ?? template.ownerId ?? null,
    createdAt: template.createdAt,
    updatedAt: template.updatedAt,
  };
};

const serializeCampaign = (campaign) => ({
  id: String(campaign._id),
  _id: campaign._id,
  campaignTitle: campaign.campaignTitle,
  senderName: campaign.senderName,
  senderEmail: campaign.senderEmail,
  subject: campaign.subject,
  htmlContent: campaign.htmlContent,
  total: campaign.total,
  sent: campaign.sent,
  failed: campaign.failed,
  skipped: campaign.skipped ?? 0,
  delivered: campaign.delivered ?? 0,
  opened: campaign.opened ?? 0,
  clicked: campaign.clicked ?? 0,
  bounced: campaign.bounced ?? 0,
  blocked: campaign.blocked ?? 0,
  deferred: campaign.deferred ?? 0,
  spam: campaign.spam ?? 0,
  unsubscribed: campaign.unsubscribed ?? 0,
  lastSyncedAt: campaign.lastSyncedAt || null,
  status: campaign.status,
  recipients: campaign.recipients || [],
  sentAt: campaign.sentAt,
  date: campaign.sentAt || campaign.createdAt,
  createdAt: campaign.createdAt,
  updatedAt: campaign.updatedAt,
});

/* ---------- Leads / Contacts ---------- */

export const getCampaignLeads = asyncHandler(async (req, res) => {
  const tenantFilter = buildTenantFilter(req.user, "ownerId");
  const includeLegacy = isLegacyLeadsUser(req.user);

  const [workspaceLeads, websiteLeads, partners] = await Promise.all([
    CampaignLead.find(tenantFilter)
      .select(
        "name email businessName source groups website phone location category " +
        "unsubscribed unsubscribedAt unsubscribeReason " +
        "bounced bouncedAt bounceReason bounceStatus emailStatus isRoleAddress createdAt",
      )
      .sort({ createdAt: -1 })
      .lean(),
    includeLegacy
      ? WebsiteLead.find({})
          .select("name email organizationName phone leadType source createdAt")
          .sort({ createdAt: -1 })
          .lean()
      : Promise.resolve([]),
    includeLegacy
      ? Partner.find({})
          .select("contactName businessEmail companyName websiteUrl whatsapp source createdAt")
          .sort({ createdAt: -1 })
          .lean()
      : Promise.resolve([]),
  ]);

  const combined = [
    ...workspaceLeads.map((lead) => ({
      _id: lead._id,
      name: trimString(lead.name),
      email: trimString(lead.email).toLowerCase(),
      businessName: trimString(lead.businessName),
      source: trimString(lead.source) || "Manual Entry",
      groups: normalizeGroupNames(lead.groups),
      website: trimString(lead.website),
      phone: trimString(lead.phone),
      location: trimString(lead.location),
      category: trimString(lead.category),
      unsubscribed: Boolean(lead.unsubscribed),
      unsubscribedAt: lead.unsubscribedAt || null,
      unsubscribeReason: trimString(lead.unsubscribeReason),
      bounced: Boolean(lead.bounced),
      bouncedAt: lead.bouncedAt || null,
      bounceReason: trimString(lead.bounceReason),
      bounceStatus: trimString(lead.bounceStatus),
      emailStatus: trimString(lead.emailStatus) || (lead.bounced ? "bounced" : "active"),
      isRoleAddress: Boolean(lead.isRoleAddress),
      createdAt: lead.createdAt ? new Date(lead.createdAt).getTime() : 0,
      createdAtIso: lead.createdAt || null,
    })),
    ...websiteLeads.map((lead) => ({
      _id: lead._id,
      name: trimString(lead.name),
      email: trimString(lead.email).toLowerCase(),
      businessName: trimString(lead.organizationName),
      source: trimString(lead.leadType || lead.source) || "website_lead",
      groups: [],
      website: "",
      phone: trimString(lead.phone),
      location: "",
      category: "",
      unsubscribed: false,
      unsubscribedAt: null,
      unsubscribeReason: "",
      createdAt: lead.createdAt ? new Date(lead.createdAt).getTime() : 0,
      createdAtIso: lead.createdAt || null,
    })),
    ...partners.map((partner) => ({
      _id: partner._id,
      name: trimString(partner.contactName),
      email: trimString(partner.businessEmail).toLowerCase(),
      businessName: trimString(partner.companyName),
      source: trimString(partner.source) || "partner",
      groups: [],
      website: trimString(partner.websiteUrl),
      phone: trimString(partner.whatsapp),
      location: "",
      category: "",
      unsubscribed: false,
      unsubscribedAt: null,
      unsubscribeReason: "",
      createdAt: partner.createdAt ? new Date(partner.createdAt).getTime() : 0,
      createdAtIso: partner.createdAt || null,
    })),
  ].sort((a, b) => b.createdAt - a.createdAt);

  const seenEmails = new Set();
  const data = [];

  for (const item of combined) {
    if (!item.email || seenEmails.has(item.email)) continue;
    seenEmails.add(item.email);
    data.push({
      id: String(item._id),
      _id: item._id,
      name: item.name,
      email: item.email,
      businessName: item.businessName,
      source: item.source,
      groups: item.groups || [],
      group: item.groups?.[0] || "",
      website: item.website || "",
      phone: item.phone || "",
      location: item.location || "",
      category: item.category || "",
      unsubscribed: Boolean(item.unsubscribed),
      unsubscribedAt: item.unsubscribedAt || null,
      unsubscribeReason: item.unsubscribeReason || "",
      bounced: Boolean(item.bounced),
      bouncedAt: item.bouncedAt || null,
      bounceReason: item.bounceReason || "",
      bounceStatus: item.bounceStatus || "",
      emailStatus: item.emailStatus || (item.bounced ? "bounced" : "active"),
      isRoleAddress: Boolean(item.isRoleAddress),
      ...(item.createdAtIso ? { createdAt: item.createdAtIso } : {}),
    });
  }

  res.status(200).json({
    success: true,
    data,
  });
});

export const createCampaignLead = asyncHandler(async (req, res) => {
  const ownerId = req.user._id;
  const tenantFilter = buildTenantFilter(req.user, "ownerId");
  const name = trimString(req.body.name);
  const email = trimString(req.body.email).toLowerCase();
  const businessName = trimString(req.body.businessName);
  const source = trimString(req.body.source) || "Manual Entry";
  const groups = normalizeGroupNames(req.body.groups, req.body.group);
  const website = pickLeadFieldValue(req.body, "website").value;
  const phone = pickLeadFieldValue(req.body, "phone").value;
  const location = pickLeadFieldValue(req.body, "location").value;
  const category = pickLeadFieldValue(req.body, "category").value;

  const emailCheck = await validateEmail(email);
  if (!emailCheck.valid) {
    throw new ApiError(400, `${emailCheck.detail} (${emailCheck.reason})`);
  }

  const existing = await CampaignLead.findOne({ ...tenantFilter, email }).lean();
  if (existing) {
    throw new ApiError(409, `A contact with email "${email}" already exists.`);
  }

  const lead = await CampaignLead.create({
    ownerId,
    ...tenantCreateFields(req.user),
    name,
    email,
    businessName,
    source,
    groups,
    website,
    phone,
    location,
    category,
    isRoleAddress: Boolean(emailCheck.isRoleAddress),
  });

  await logActivity({
    userId: ownerId,
    action: "LEAD_CREATED",
    category: "lead",
    status: "success",
    statusCode: 201,
    resource: "CampaignLead",
    resourceId: lead._id,
    description: `Created contact ${lead.email}`,
    metadata: { email: lead.email, businessName, source, groups },
    req,
  });

  res.status(201).json({
    success: true,
    message: "Contact created successfully.",
    data: serializeLead(lead),
  });
});

const REJECTED_PREVIEW_LIMIT = 200;

export const importCampaignLeads = asyncHandler(async (req, res) => {
  const ownerId = req.user._id;
  const tenantFilter = buildTenantFilter(req.user, "ownerId");
  const rawRows = Array.isArray(req.body.leads)
    ? req.body.leads
    : Array.isArray(req.body.contacts)
      ? req.body.contacts
      : Array.isArray(req.body.rows)
        ? req.body.rows
        : [];

  if (rawRows.length === 0) {
    throw new ApiError(400, "leads (or contacts / rows) must be a non-empty array");
  }

  const totalReceived = rawRows.length;
  const rejected = [];
  const seenInFile = new Set();
  const disposableSet = getDisposableDomainsSet();
  const syntaxDisposableValid = [];

  // Step 1: Normalize, deduplicate within batch, syntax & disposable checks
  for (const row of rawRows) {
    const email = trimString(typeof row === "string" ? row : row?.email).toLowerCase();
    const match = email.match(/^[^\s@]+@([^\s@]+\.[^\s@]+)$/);

    if (!email || !match) {
      rejected.push({
        email: email || "",
        reason: "invalid_syntax",
        detail: "Invalid email syntax",
      });
      continue;
    }

    if (seenInFile.has(email)) {
      rejected.push({
        email,
        reason: "duplicate_in_file",
        detail: "Duplicate email within uploaded file",
      });
      continue;
    }
    seenInFile.add(email);

    const domain = match[1].toLowerCase();
    if (isDisposableDomain(domain, disposableSet)) {
      rejected.push({
        email,
        reason: "disposable_domain",
        detail: `Disposable email domain is not allowed: ${domain}`,
      });
      continue;
    }

    const rowObj = row && typeof row === "object" ? row : {};
    syntaxDisposableValid.push({
      email,
      domain,
      name: trimString(rowObj.name),
      businessName: trimString(rowObj.businessName),
      source: trimString(rowObj.source) || "CSV Import",
      groups: normalizeGroupNames(rowObj.groups, rowObj.group),
      website: pickLeadFieldValue(rowObj, "website").value,
      phone: pickLeadFieldValue(rowObj, "phone").value,
      location: pickLeadFieldValue(rowObj, "location").value,
      category: pickLeadFieldValue(rowObj, "category").value,
      isRoleAddress: isRoleAddressEmail(email),
    });
  }

  // Step 2: Filter out emails that already exist in MongoDB for this tenant
  let candidateRows = syntaxDisposableValid;
  if (candidateRows.length > 0) {
    const existingLeads = await CampaignLead.find({
      ...tenantFilter,
      email: { $in: candidateRows.map((entry) => entry.email) },
    })
      .select("email")
      .lean();

    const existingSet = new Set(
      existingLeads.map((doc) => trimString(doc.email).toLowerCase()).filter(Boolean),
    );

    if (existingSet.size > 0) {
      const filtered = [];
      for (const entry of candidateRows) {
        if (existingSet.has(entry.email)) {
          rejected.push({
            email: entry.email,
            reason: "already_exists",
            detail: "Contact already exists in workspace",
          });
        } else {
          filtered.push(entry);
        }
      }
      candidateRows = filtered;
    }
  }

  // Step 3: Controlled parallel DNS MX lookup with per-request Map cache
  const validDocs = [];
  if (candidateRows.length > 0) {
    if (isMxCheckEnabled()) {
      const requestCache = new Map();
      const uniqueDomains = Array.from(new Set(candidateRows.map((entry) => entry.domain)));

      for (let i = 0; i < uniqueDomains.length; i += IMPORT_DNS_BATCH_SIZE) {
        const batch = uniqueDomains.slice(i, i + IMPORT_DNS_BATCH_SIZE);
        await Promise.all(
          batch.map((domain) => checkDomainMx(domain, { cache: requestCache })),
        );
      }

      for (const entry of candidateRows) {
        const mx = requestCache.get(entry.domain);
        if (mx && !mx.valid) {
          rejected.push({
            email: entry.email,
            reason: mx.reasonCode || "no_mx_record",
            ...(mx.dnsCode ? { dnsCode: mx.dnsCode } : {}),
            detail: mx.reason,
          });
          continue;
        }
        validDocs.push({
          ownerId,
          ...tenantCreateFields(req.user),
          name: entry.name,
          email: entry.email,
          businessName: entry.businessName,
          source: entry.source,
          groups: entry.groups,
          website: entry.website,
          phone: entry.phone,
          location: entry.location,
          category: entry.category,
          isRoleAddress: entry.isRoleAddress,
        });
      }
    } else {
      for (const entry of candidateRows) {
        validDocs.push({
          ownerId,
          ...tenantCreateFields(req.user),
          name: entry.name,
          email: entry.email,
          businessName: entry.businessName,
          source: entry.source,
          groups: entry.groups,
          website: entry.website,
          phone: entry.phone,
          location: entry.location,
          category: entry.category,
          isRoleAddress: entry.isRoleAddress,
        });
      }
    }
  }

  // Step 4: Insert only valid leads
  let inserted = [];
  if (validDocs.length > 0) {
    try {
      inserted = await CampaignLead.insertMany(validDocs, { ordered: false });
    } catch (err) {
      if (err?.code === 11000 || Array.isArray(err?.writeErrors)) {
        inserted = Array.isArray(err?.insertedDocs) ? err.insertedDocs : [];
        const writeErrors = Array.isArray(err?.writeErrors) ? err.writeErrors : [];
        for (const we of writeErrors) {
          const dupIdx = we?.index;
          const dupEmail = dupIdx !== undefined ? validDocs[dupIdx]?.email : "";
          rejected.push({
            email: dupEmail || "",
            reason: "already_exists",
            detail: "Contact already exists in workspace",
          });
        }
      } else {
        throw err;
      }
    }
  }

  const importedCount = inserted.length;
  const rejectedCount = rejected.length;
  const rejectedTruncated = rejected.length > REJECTED_PREVIEW_LIMIT;
  const rejectedPreview = rejected.slice(0, REJECTED_PREVIEW_LIMIT);

  await logActivity({
    userId: ownerId,
    action: "LEADS_IMPORTED",
    category: "lead",
    status: "success",
    statusCode: 200,
    resource: "CampaignLead",
    description: `Imported ${importedCount}/${totalReceived} contact(s) (${rejectedCount} rejected)`,
    metadata: { totalReceived, importedCount, rejectedCount },
    req,
  });

  res.status(200).json({
    success: true,
    totalReceived,
    importedCount,
    rejectedCount,
    rejectedPreview,
    rejectedTruncated,
    data: inserted.map(serializeLead),
  });
});

export const updateCampaignLead = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid lead ID");
  }

  const updates = {};

  if (req.body.groups !== undefined || req.body.group !== undefined) {
    updates.groups = normalizeGroupNames(req.body.groups, req.body.group);
  }
  if (typeof req.body.name === "string") {
    updates.name = trimString(req.body.name);
  }
  if (typeof req.body.businessName === "string") {
    updates.businessName = trimString(req.body.businessName);
  }
  if (typeof req.body.source === "string" && trimString(req.body.source)) {
    updates.source = trimString(req.body.source);
  }
  for (const field of ["website", "phone", "location", "category"]) {
    const picked = pickLeadFieldValue(req.body, field);
    if (picked.provided) {
      updates[field] = picked.value;
    }
  }
  if (typeof req.body.bounced === "boolean") {
    updates.bounced = req.body.bounced;
    if (req.body.bounced) {
      updates.emailStatus = "bounced";
      updates.bounceStatus = "Bounced";
      updates.bouncedAt = new Date();
    } else {
      updates.emailStatus = "active";
      updates.bounceStatus = "";
      updates.bounceReason = "";
      updates.bouncedAt = null;
    }
  }
  if (Object.prototype.hasOwnProperty.call(req.body, "emailStatus") && req.body.emailStatus !== undefined) {
    updates.emailStatus = trimString(req.body.emailStatus) || (updates.bounced ? "bounced" : "active");
  }
  if (Object.prototype.hasOwnProperty.call(req.body, "bounceReason") && req.body.bounceReason !== undefined) {
    updates.bounceReason = trimString(req.body.bounceReason);
  }
  if (Object.prototype.hasOwnProperty.call(req.body, "bounceStatus") && req.body.bounceStatus !== undefined) {
    updates.bounceStatus = trimString(req.body.bounceStatus);
  }
  if (Object.prototype.hasOwnProperty.call(req.body, "bouncedAt") && req.body.bouncedAt !== undefined) {
    if (!req.body.bouncedAt) {
      updates.bouncedAt = null;
    } else {
      const parsedBouncedAt = new Date(req.body.bouncedAt);
      if (Number.isNaN(parsedBouncedAt.getTime())) {
        throw new ApiError(400, "Invalid bouncedAt date");
      }
      updates.bouncedAt = parsedBouncedAt;
    }
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "At least one field to update is required");
  }

  const updated = await CampaignLead.findOneAndUpdate(
    { _id: id, ...buildTenantFilter(req.user, "ownerId") },
    { $set: updates },
    { new: true, runValidators: true },
  );

  if (!updated) {
    throw new ApiError(404, "Contact not found");
  }

  await logActivity({
    userId: req.user._id,
    action: "LEAD_UPDATED",
    category: "lead",
    status: "success",
    statusCode: 200,
    resource: "CampaignLead",
    resourceId: updated._id,
    description: `Updated contact ${updated.email}`,
    metadata: { email: updated.email, updatedFields: Object.keys(updates) },
    req,
  });

  res.status(200).json({
    success: true,
    message: "Contact updated successfully.",
    data: serializeLead(updated),
  });
});

export const getContactGroups = asyncHandler(async (req, res) => {
  const groups = await ContactGroup.find(buildTenantFilter(req.user, "ownerId"))
    .sort({ createdAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: groups.map(serializeGroup),
  });
});

export const createContactGroup = asyncHandler(async (req, res) => {
  const ownerId = req.user._id;
  const tenantFilter = buildTenantFilter(req.user, "ownerId");
  const name = trimString(req.body.name);
  const description = trimString(req.body.description);

  if (!name) {
    throw new ApiError(400, "Group name is required");
  }

  const normalizedName = name.toLowerCase();
  const existing = await ContactGroup.findOne({ ...tenantFilter, normalizedName }).lean();
  if (existing) {
    throw new ApiError(409, `Group "${name}" already exists.`);
  }

  const group = await ContactGroup.create({
    ownerId,
    ...tenantCreateFields(req.user),
    name,
    normalizedName,
    description,
  });

  await logActivity({
    userId: ownerId,
    action: "GROUP_CREATED",
    category: "group",
    status: "success",
    statusCode: 201,
    resource: "ContactGroup",
    resourceId: group._id,
    description: `Created contact group "${name}"`,
    metadata: { name, description },
    req,
  });

  res.status(201).json({
    success: true,
    message: "Group created successfully.",
    data: serializeGroup(group),
  });
});

export const deleteContactGroup = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid group ID");
  }

  const tenantFilter = buildTenantFilter(req.user, "ownerId");
  const group = await ContactGroup.findOneAndDelete({
    _id: id,
    ...tenantFilter,
  });

  if (!group) {
    throw new ApiError(404, "Group not found");
  }

  const exactGroupRegex = new RegExp(`^${escapeRegex(group.name)}$`, "i");
  await CampaignLead.updateMany(
    { ...tenantFilter, groups: exactGroupRegex },
    { $pull: { groups: exactGroupRegex } },
  );

  await logActivity({
    userId: req.user._id,
    action: "GROUP_DELETED",
    category: "group",
    status: "success",
    statusCode: 200,
    resource: "ContactGroup",
    resourceId: group._id,
    description: `Deleted contact group "${group.name}"`,
    metadata: { name: group.name },
    req,
  });

  res.status(200).json({
    success: true,
    message: "Group deleted.",
  });
});

export const deleteCampaignLead = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid lead ID");
  }

  const deleted = await CampaignLead.findOneAndDelete({
    _id: id,
    ...buildTenantFilter(req.user, "ownerId"),
  });

  if (!deleted) {
    throw new ApiError(404, "Contact not found");
  }

  await logActivity({
    userId: req.user._id,
    action: "LEAD_DELETED",
    category: "lead",
    status: "success",
    statusCode: 200,
    resource: "CampaignLead",
    resourceId: deleted._id,
    description: `Deleted contact ${deleted.email || id}`,
    metadata: { email: deleted.email || "" },
    req,
  });

  res.status(200).json({
    success: true,
    message: "Contact deleted.",
  });
});

export const unsubscribeCampaignLead = asyncHandler(async (req, res) => {
  const email = trimString(req.body.email).toLowerCase();
  const token = trimString(req.body.token);
  const campaignId = trimString(req.body.campaignId);
  const reason = trimString(req.body.reason);

  if (!EMAIL_REGEX.test(email)) {
    throw new ApiError(400, "Valid email is required");
  }

  let scopedOwnerId = null;
  let scopedOrganizationId = null;

  if (token) {
    const tokenPayload = verifyUnsubscribeToken(token);
    if (!tokenPayload || tokenPayload.email !== email) {
      throw new ApiError(400, "Invalid unsubscribe token");
    }
    scopedOwnerId = tokenPayload.ownerId;
    scopedOrganizationId = tokenPayload.organizationId;
  } else if (campaignId && mongoose.Types.ObjectId.isValid(campaignId)) {
    const campaign = await EmailCampaign.findById(campaignId).select("ownerId organizationId").lean();
    if (campaign?.ownerId) {
      scopedOwnerId = String(campaign.ownerId);
    }
    if (campaign?.organizationId) {
      scopedOrganizationId = String(campaign.organizationId);
    }
  }

  const now = new Date();
  const updateFields = {
    unsubscribed: true,
    unsubscribedAt: now,
    unsubscribeReason: reason,
  };

  if (scopedOrganizationId || scopedOwnerId) {
    const matchFilter = scopedOrganizationId
      ? { organizationId: scopedOrganizationId, email }
      : { ownerId: scopedOwnerId, email };
    await CampaignLead.findOneAndUpdate(
      matchFilter,
      {
        $set: updateFields,
        $setOnInsert: {
          ...(scopedOwnerId ? { ownerId: scopedOwnerId } : {}),
          ...(scopedOrganizationId ? { organizationId: scopedOrganizationId } : {}),
          email,
          name: "",
          businessName: "",
          source: "Unsubscribe",
        },
      },
      { upsert: true, new: true },
    );
  } else {
    await CampaignLead.updateMany(
      { email },
      { $set: updateFields },
    );
  }

  await logAudit({
    userId: scopedOwnerId && mongoose.Types.ObjectId.isValid(scopedOwnerId) ? scopedOwnerId : null,
    organizationId: scopedOrganizationId && mongoose.Types.ObjectId.isValid(scopedOrganizationId) ? scopedOrganizationId : null,
    userEmail: email,
    action: "CAMPAIGN_UNSUBSCRIBED",
    category: "lead",
    status: "success",
    statusCode: 200,
    resource: "CampaignLead",
    description: `${email} unsubscribed from email campaigns`,
    metadata: { email, campaignId: campaignId || null, reason: reason || null },
    req,
  });

  res.status(200).json({
    success: true,
    message: `${email} has been unsubscribed from future email campaigns.`,
  });
});

/* ---------- Email Templates ---------- */

export const getEmailTemplates = asyncHandler(async (req, res) => {
  const superAdmin = isSuperAdminUser(req.user);

  const filter = superAdmin
    ? {}
    : {
        $or: [
          { isDefault: true },
          { assignToAll: true },
          { assignedTo: req.user._id },
        ],
      };

  const totalCount = await EmailTemplate.countDocuments(superAdmin ? {} : filter);
  if (totalCount === 0 && superAdmin) {
    await EmailTemplate.create({
      ...DEFAULT_PROMO_TEMPLATE,
      ownerId: req.user._id,
      ...tenantCreateFields(req.user),
      assignToAll: true,
      assignedTo: [],
      createdBy: req.user._id,
    });
  }

  let query = EmailTemplate.find(filter);
  if (typeof query.populate === "function") {
    query = query.populate("assignedTo", "name email companyName");
  }
  const templates = await query
    .sort({ isDefault: -1, updatedAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: templates.map(serializeTemplate),
  });
});

export const getEmailTemplateById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid template ID");
  }

  let query = EmailTemplate.findOne({ _id: id });
  if (typeof query?.populate === "function") {
    query = query.populate("assignedTo", "name email companyName");
  }
  const template = await query.lean();

  if (!template) {
    throw new ApiError(404, "Template not found");
  }

  if (!canUserAccessTemplate(template, req.user)) {
    throw new ApiError(403, "You do not have access to this template.", true, "FORBIDDEN");
  }

  res.status(200).json({
    success: true,
    data: serializeTemplate(template),
  });
});

export const createEmailTemplate = asyncHandler(async (req, res) => {
  const name = trimString(req.body.name);
  const subject = trimString(req.body.subject);
  const htmlContent = typeof req.body.htmlContent === "string" ? req.body.htmlContent.trim() : "";

  if (!name || !subject || !htmlContent) {
    throw new ApiError(400, "name, subject, and htmlContent are required");
  }

  const assignToAll = req.body.assignToAll === true;
  let assignedTo = [];
  if (!assignToAll && req.body.assignedTo !== undefined) {
    assignedTo = normalizeAssignedUserIds(req.body.assignedTo);
    await verifyUsersExist(assignedTo);
  }

  const template = await EmailTemplate.create({
    ownerId: req.user._id,
    ...tenantCreateFields(req.user),
    name,
    subject,
    htmlContent,
    isDefault: false,
    assignToAll,
    assignedTo,
    createdBy: req.user._id,
  });

  const populated = await populateTemplateAssignedTo(template);

  await logActivity({
    userId: req.user._id,
    action: "TEMPLATE_CREATED",
    category: "template",
    status: "success",
    statusCode: 201,
    resource: "EmailTemplate",
    resourceId: template._id,
    description: `Created email template "${name}"`,
    metadata: { name, subject, assignToAll, assignedCount: assignedTo.length },
    req,
  });

  res.status(201).json({
    success: true,
    message: "Template saved successfully.",
    data: serializeTemplate(populated),
  });
});

export const updateEmailTemplate = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid template ID");
  }

  const name = trimString(req.body.name);
  const subject = trimString(req.body.subject);
  const htmlContent = typeof req.body.htmlContent === "string" ? req.body.htmlContent.trim() : "";

  if (!name || !subject || !htmlContent) {
    throw new ApiError(400, "name, subject, and htmlContent are required");
  }

  const updates = { name, subject, htmlContent };
  const hasAssignToAll = Object.prototype.hasOwnProperty.call(req.body, "assignToAll");
  const hasAssignedTo = Object.prototype.hasOwnProperty.call(req.body, "assignedTo");

  if (hasAssignToAll && req.body.assignToAll === true) {
    updates.assignToAll = true;
    updates.assignedTo = [];
  } else if (hasAssignToAll || hasAssignedTo) {
    if (hasAssignToAll) updates.assignToAll = false;
    if (hasAssignedTo) {
      const normalizedIds = normalizeAssignedUserIds(req.body.assignedTo);
      await verifyUsersExist(normalizedIds);
      updates.assignedTo = normalizedIds;
      updates.assignToAll = false;
    }
  }

  let template = await EmailTemplate.findOneAndUpdate(
    { _id: id },
    { $set: updates },
    { new: true, runValidators: true },
  );

  if (!template) {
    throw new ApiError(404, "Template not found");
  }

  template = await populateTemplateAssignedTo(template);

  await logActivity({
    userId: req.user._id,
    action: "TEMPLATE_UPDATED",
    category: "template",
    status: "success",
    statusCode: 200,
    resource: "EmailTemplate",
    resourceId: template._id,
    description: `Updated email template "${name}"`,
    metadata: { name, subject, updatedFields: Object.keys(updates) },
    req,
  });

  res.status(200).json({
    success: true,
    message: "Template updated successfully.",
    data: serializeTemplate(template),
  });
});

export const assignEmailTemplate = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid template ID");
  }

  const assignToAll = req.body?.assignToAll === true;
  let assignedTo = [];

  if (!assignToAll) {
    assignedTo = normalizeAssignedUserIds(req.body?.assignedTo ?? []);
    await verifyUsersExist(assignedTo);
  }

  let template = await EmailTemplate.findOneAndUpdate(
    { _id: id },
    { $set: { assignToAll, assignedTo } },
    { new: true, runValidators: true },
  );

  if (!template) {
    throw new ApiError(404, "Template not found");
  }

  template = await populateTemplateAssignedTo(template);

  await logActivity({
    userId: req.user._id,
    action: "TEMPLATE_ASSIGNED",
    category: "template",
    status: "success",
    statusCode: 200,
    resource: "EmailTemplate",
    resourceId: template._id,
    description: assignToAll
      ? `Assigned template "${template.name || id}" to all users`
      : `Assigned template "${template.name || id}" to ${assignedTo.length} user(s)`,
    metadata: {
      templateId: String(template._id),
      assignToAll,
      assignedCount: assignToAll ? 0 : assignedTo.length,
      assignedTo: assignToAll ? [] : assignedTo,
    },
    req,
  });

  res.status(200).json({
    success: true,
    message: assignToAll
      ? "Template assigned to all users."
      : `Template assigned to ${assignedTo.length} user(s).`,
    data: serializeTemplate(template),
  });
});

export const deleteEmailTemplate = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid template ID");
  }

  const template = await EmailTemplate.findOne({ _id: id });

  if (!template) {
    throw new ApiError(404, "Template not found");
  }

  if (template.isDefault === true) {
    throw new ApiError(400, "Default template cannot be deleted");
  }

  await EmailTemplate.findOneAndDelete({ _id: id });

  await logActivity({
    userId: req.user._id,
    action: "TEMPLATE_DELETED",
    category: "template",
    status: "success",
    statusCode: 200,
    resource: "EmailTemplate",
    resourceId: template._id,
    description: `Deleted email template "${template.name || id}"`,
    metadata: { name: template.name || "" },
    req,
  });

  res.status(200).json({
    success: true,
    message: "Template deleted.",
  });
});

/* ---------- Test Email, Campaign Dispatch & History ---------- */

export const sendTestCampaignEmail = asyncHandler(async (req, res) => {
  const testEmail = trimString(req.body.testEmail).toLowerCase();
  const subject = trimString(req.body.subject);
  const htmlContent = typeof req.body.htmlContent === "string" ? req.body.htmlContent : "";

  if (!EMAIL_REGEX.test(testEmail)) {
    throw new ApiError(400, "Valid testEmail is required");
  }
  if (!subject || !htmlContent.trim()) {
    throw new ApiError(400, "subject and htmlContent are required");
  }

  const warmup = getNewUserWarmupState(req.user);
  if (warmup.isWarmup) {
    const usedToday = await sumSentTodayFromHistory(buildTenantFilter(req.user, "ownerId"));
    const remainingToday = Math.max(0, warmup.warmupDailyLimit - usedToday);
    if (remainingToday < 1) {
      await logActivity({
        userId: req.user._id,
        action: "WARMUP_DAILY_LIMIT_BLOCKED",
        category: "campaign",
        status: "blocked",
        statusCode: 429,
        resource: "EmailCampaign",
        description: `New account daily limit reached (${usedToday}/${warmup.warmupDailyLimit}) during test send`,
        metadata: { usedToday, dailyLimit: warmup.warmupDailyLimit, warmupEndsAt: warmup.warmupEndsAt },
        req,
      });
      throw new ApiError(
        429,
        `New account limit reached: you can send up to ${warmup.warmupDailyLimit} emails per day during your first ${warmup.warmupDays} days after your first payment. Please try again tomorrow.`,
        true,
        "DAILY_LIMIT_EXCEEDED",
      );
    }
  }

  const sampleUnsubscribeUrl = buildUnsubscribeUrl({
    email: testEmail,
    token: createUnsubscribeToken({
      email: testEmail,
      ownerId: req.user._id,
      organizationId: req.user.organizationId || undefined,
      campaignId: "test",
    }),
    campaignId: "test",
  });
  const sampleContext = {
    name: "Rohan Verma",
    businessName: "FinScale Labs",
    unsubscribeUrl: sampleUnsubscribeUrl,
  };
  const mergedSubject = applyMergeTags(subject, sampleContext);
  const mergedHtml = applyMergeTags(htmlContent, sampleContext, { escapeHtmlValues: true });
  const sender = resolveSenderConfig(req.body, req.user);

  await sendEmail({
    to: testEmail,
    from: sender.from,
    fromName: sender.fromName,
    replyTo: sender.replyTo,
    subject: mergedSubject,
    html: mergedHtml,
    headers: buildUnsubscribeHeaders(sampleUnsubscribeUrl),
  });

  await logAudit({
    userId: req.user._id,
    action: "CAMPAIGN_TEST_SENT",
    category: "campaign",
    status: "success",
    statusCode: 200,
    resource: "EmailCampaign",
    description: `Sent test campaign email to ${testEmail}`,
    metadata: { testEmail, senderEmail: sender.senderEmail },
    req,
  });

  res.status(200).json({
    success: true,
    message: `Test email sent successfully to ${testEmail}`,
  });
});

export const validateCampaignEmails = asyncHandler(async (req, res) => {
  const rawList = Array.isArray(req.body.emails)
    ? req.body.emails
    : Array.isArray(req.body.recipients)
      ? req.body.recipients
      : [];

  if (rawList.length === 0) {
    throw new ApiError(400, "emails (or recipients) must be a non-empty array");
  }

  const result = await validateEmailsBatch(rawList, { checkMx: isMxCheckEnabled() });

  res.status(200).json({
    success: true,
    summary: result.summary,
    disposableCount: result.disposableCount,
    roleAddresses: result.roleAddresses,
    valid: result.valid,
    invalid: result.invalid,
  });
});

export const launchEmailCampaign = asyncHandler(async (req, res) => {
  const campaignTitle = trimString(req.body.campaignTitle);
  const subject = trimString(req.body.subject);
  const htmlContent = typeof req.body.htmlContent === "string" ? req.body.htmlContent : "";
  const rawRecipients = Array.isArray(req.body.recipients) ? req.body.recipients : [];

  if (!campaignTitle || !subject || !htmlContent.trim()) {
    throw new ApiError(400, "campaignTitle, subject, and htmlContent are required");
  }

  const validRecipients = [];
  const seenEmails = new Set();

  for (const item of rawRecipients) {
    const email = trimString(item?.email).toLowerCase();
    if (!EMAIL_REGEX.test(email) || seenEmails.has(email)) continue;
    seenEmails.add(email);
    validRecipients.push({
      name: trimString(item?.name),
      email,
      businessName: trimString(item?.businessName),
      status: "Queued",
      detail: "",
    });
  }

  if (validRecipients.length === 0) {
    throw new ApiError(400, "At least one valid recipient email is required");
  }

  const tenantFilter = buildTenantFilter(req.user, "ownerId");
  const suppressedLeads = await CampaignLead.find({
    ...tenantFilter,
    email: { $in: validRecipients.map((recipient) => recipient.email) },
    $or: [{ unsubscribed: true }, { bounced: true }],
  })
    .select("email unsubscribed bounced bounceReason")
    .lean();

  const unsubscribedEmails = new Set();
  const bouncedReasonByEmail = new Map();

  for (const lead of suppressedLeads) {
    const email = trimString(lead.email).toLowerCase();
    if (!email) continue;
    if (lead.bounced === true) {
      bouncedReasonByEmail.set(email, trimString(lead.bounceReason));
    } else {
      unsubscribedEmails.add(email);
    }
  }

  const sender = resolveSenderConfig(req.body, req.user);

  let sentCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  const updatedRecipients = [...validRecipients];
  const candidateEntries = [];

  for (let index = 0; index < validRecipients.length; index += 1) {
    const recipient = validRecipients[index];
    if (unsubscribedEmails.has(recipient.email)) {
      skippedCount += 1;
      updatedRecipients[index] = {
        ...recipient,
        status: "Skipped",
        detail: "Skipped: recipient unsubscribed",
      };
    } else if (bouncedReasonByEmail.has(recipient.email)) {
      skippedCount += 1;
      const reason = bouncedReasonByEmail.get(recipient.email);
      updatedRecipients[index] = {
        ...recipient,
        status: "Skipped",
        detail: reason
          ? `Skipped: previously bounced (${reason})`
          : "Skipped: recipient previously bounced",
      };
    } else {
      candidateEntries.push({ recipient, index });
    }
  }

  const deliverableEntries = [];
  const noMxRecipients = [];

  if (candidateEntries.length > 0 && isMxCheckEnabled()) {
    const mxResult = await validateEmailsBatch(candidateEntries.map((entry) => entry.recipient.email));
    for (const entry of candidateEntries) {
      const check = mxResult.byEmail.get(entry.recipient.email);
      if (check && !check.valid && (check.code === "no_mx" || check.code === "invalid_syntax")) {
        skippedCount += 1;
        const skipDetail = check.reason || "Invalid domain (no MX record)";
        updatedRecipients[entry.index] = {
          ...entry.recipient,
          status: "Skipped",
          detail: `Skipped: ${skipDetail}`,
        };
        noMxRecipients.push({
          ...entry.recipient,
          status: "Bounced",
          brevoEvent: "softBounces",
          detail: skipDetail,
          bouncedAt: new Date(),
        });
      } else {
        deliverableEntries.push(entry);
      }
    }
  } else {
    deliverableEntries.push(...candidateEntries);
  }

  const warmup = getNewUserWarmupState(req.user);
  if (warmup.isWarmup && deliverableEntries.length > 0) {
    const usedToday = await sumSentTodayFromHistory(tenantFilter);
    const remainingToday = Math.max(0, warmup.warmupDailyLimit - usedToday);

    if (deliverableEntries.length > remainingToday) {
      await logActivity({
        userId: req.user._id,
        action: "WARMUP_DAILY_LIMIT_BLOCKED",
        category: "campaign",
        status: "blocked",
        statusCode: 429,
        resource: "EmailCampaign",
        description: `Blocked campaign send (${deliverableEntries.length} email(s)) — ${remainingToday} remaining of ${warmup.warmupDailyLimit}/day warm-up limit`,
        metadata: {
          attempted: deliverableEntries.length,
          usedToday,
          remainingToday,
          dailyLimit: warmup.warmupDailyLimit,
          warmupEndsAt: warmup.warmupEndsAt,
        },
        req,
      });

      const msg = remainingToday === 0
        ? `New account limit reached: you can send up to ${warmup.warmupDailyLimit} emails per day during your first ${warmup.warmupDays} days after your first payment. Please try again tomorrow.`
        : `New account limit: you can only send ${remainingToday} more email(s) today (max ${warmup.warmupDailyLimit}/day for your first ${warmup.warmupDays} days after your first payment). You tried to send ${deliverableEntries.length}.`;

      throw new ApiError(429, msg, true, "DAILY_LIMIT_EXCEEDED");
    }
  }

  const campaign = await EmailCampaign.create({
    ownerId: req.user._id,
    ...tenantCreateFields(req.user),
    campaignTitle,
    senderName: sender.senderName,
    senderEmail: sender.senderEmail,
    subject,
    htmlContent,
    total: validRecipients.length,
    sent: 0,
    failed: 0,
    skipped: skippedCount,
    status: "Sending",
    recipients: updatedRecipients,
    sentAt: new Date(),
    createdBy: req.user._id,
  });

  if (noMxRecipients.length > 0) {
    syncBouncedLeadsFromRecipients(campaign, noMxRecipients).catch(() => null);
  }

  const campaignTag = `campaign:${campaign._id}`;
  const concurrency = Math.min(getCampaignSendConcurrency(), Math.max(1, deliverableEntries.length));
  const sendDelayMs = getCampaignSendDelayMs();
  const allowBulkSmtpFallback =
    !process.env.BREVO_API_KEY?.trim()
    || process.env.BULK_SMTP_FALLBACK === "true";

  let useEnvFallbackSender = false;
  let nextCursor = 0;
  let completedSinceFlush = 0;
  let isFlushing = false;

  const flushProgress = async () => {
    if (deliverableEntries.length <= PROGRESS_FLUSH_INTERVAL || isFlushing) return;
    isFlushing = true;
    try {
      await EmailCampaign.findByIdAndUpdate(campaign._id, {
        $set: {
          sent: sentCount,
          failed: failedCount,
          skipped: skippedCount,
          recipients: updatedRecipients,
        },
      });
    } catch {
      // Final write after pool completes persists full state
    } finally {
      isFlushing = false;
    }
  };

  const runWorker = async () => {
    while (nextCursor < deliverableEntries.length) {
      const current = deliverableEntries[nextCursor];
      nextCursor += 1;
      const { recipient, index } = current;

      const unsubscribeToken = createUnsubscribeToken({
        email: recipient.email,
        ownerId: req.user._id,
        organizationId: req.user.organizationId || undefined,
        campaignId: campaign._id,
      });
      const unsubscribeUrl = buildUnsubscribeUrl({
        email: recipient.email,
        token: unsubscribeToken,
        campaignId: campaign._id,
      });
      const mergeContext = {
        name: recipient.name,
        businessName: recipient.businessName,
        unsubscribeUrl,
      };
      const mergedSubject = applyMergeTags(subject, mergeContext);
      const mergedHtml = applyMergeTags(htmlContent, mergeContext, { escapeHtmlValues: true });

      try {
        const sendResult = await sendEmail({
          to: recipient.email,
          from: useEnvFallbackSender ? undefined : sender.from,
          fromName: sender.fromName,
          replyTo: sender.replyTo,
          subject: mergedSubject,
          html: mergedHtml,
          headers: buildUnsubscribeHeaders(unsubscribeUrl),
          tags: [campaignTag],
          allowSmtpFallback: allowBulkSmtpFallback,
          onFallbackSender: () => {
            useEnvFallbackSender = true;
          },
        });
        sentCount += 1;
        updatedRecipients[index] = {
          ...recipient,
          status: "Sent",
          detail: "Accepted by Brevo (awaiting delivery status)",
          messageId: trimString(sendResult?.messageId),
          brevoEvent: sendResult?.messageId ? "request" : "",
          lastEventAt: new Date(),
        };
      } catch (error) {
        failedCount += 1;
        updatedRecipients[index] = {
          ...recipient,
          status: "Failed",
          detail:
            error?.response?.body?.errors?.[0]?.message
            || error?.message
            || "Delivery failed",
        };
      }

      completedSinceFlush += 1;
      if (completedSinceFlush >= PROGRESS_FLUSH_INTERVAL) {
        completedSinceFlush = 0;
        await flushProgress();
      }

      if (sendDelayMs > 0 && nextCursor < deliverableEntries.length) {
        await delayMs(sendDelayMs);
      }
    }
  };

  await Promise.all(
    Array.from({ length: concurrency }, () => runWorker()),
  );

  const completedAt = new Date();
  const updatedCampaign = await EmailCampaign.findByIdAndUpdate(
    campaign._id,
    {
      sent: sentCount,
      failed: failedCount,
      skipped: skippedCount,
      status: "Completed",
      recipients: updatedRecipients,
      sentAt: completedAt,
    },
    { new: true },
  );

  await logAudit({
    userId: req.user._id,
    action: "CAMPAIGN_DISPATCHED",
    category: "campaign",
    status: "success",
    statusCode: 201,
    resource: "EmailCampaign",
    resourceId: campaign._id,
    description: `Dispatched campaign "${campaignTitle}" (${sentCount} sent, ${failedCount} failed, ${skippedCount} skipped)`,
    metadata: {
      campaignTitle,
      total: validRecipients.length,
      sent: sentCount,
      failed: failedCount,
      skipped: skippedCount,
    },
    req,
  });

  const payload = updatedCampaign || {
    ...(campaign.toObject ? campaign.toObject() : campaign),
    sent: sentCount,
    failed: failedCount,
    skipped: skippedCount,
    status: "Completed",
    recipients: updatedRecipients,
    sentAt: completedAt,
  };

  res.status(201).json({
    success: true,
    message: "Campaign dispatched.",
    data: serializeCampaign(payload),
  });
});

export const selectBrevoEmailPlan = (plans = []) => {
  if (!Array.isArray(plans) || plans.length === 0) return null;

  const bySendLimit = plans.find((entry) => entry?.creditsType === "sendLimit");
  if (bySendLimit) return bySendLimit;

  const byEmailType = plans.find(
    (entry) =>
      (entry?.type === "free" || entry?.type === "payAsYouGo")
      && entry?.creditsType !== "sms"
      && String(entry?.type || "").toLowerCase() !== "sms",
  );
  return byEmailType || null;
};

const getBrevoDailyLimit = () => {
  const parsed = Number.parseInt(process.env.BREVO_DAILY_LIMIT || "300", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 300;
};

const sumSentTodayFromHistory = async (tenantFilter, now = new Date()) => {
  const startOfDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);

  const campaigns = await EmailCampaign.find({
    ...tenantFilter,
    sentAt: { $gte: startOfDay, $lt: endOfDay },
  })
    .select("sent failed recipients")
    .lean();

  let totalSent = 0;
  for (const campaign of campaigns) {
    if (Array.isArray(campaign.recipients) && campaign.recipients.length > 0) {
      totalSent += campaign.recipients.filter(
        (r) => r?.status !== "Skipped" && r?.status !== "Queued",
      ).length;
    } else {
      totalSent += Number(campaign.sent || 0) + Number(campaign.failed || 0);
    }
  }
  return totalSent;
};

export const getCampaignQuota = asyncHandler(async (req, res) => {
  const now = new Date();
  const updatedAt = now.toISOString();
  const superAdmin = isSuperAdminUser(req.user);

  // Non-superadmin users must NEVER see actual global Brevo remaining credits
  if (!superAdmin) {
    const warmup = getNewUserWarmupState(req.user, now);
    const usedToday = await sumSentTodayFromHistory(buildTenantFilter(req.user, "ownerId"), now);
    const dailyLimit = warmup.isWarmup ? warmup.warmupDailyLimit : getBrevoDailyLimit();
    const remainingToday = Math.max(0, dailyLimit - usedToday);

    return res.status(200).json({
      dailyLimit,
      usedToday,
      remainingToday,
      source: warmup.isWarmup ? "warmup" : "workspace",
      isWarmup: warmup.isWarmup,
      warmupDays: warmup.warmupDays,
      warmupEndsAt: warmup.warmupEndsAt,
      updatedAt,
    });
  }

  const dailyLimit = getBrevoDailyLimit();
  const todayIso = now.toISOString().slice(0, 10);

  if (process.env.BREVO_API_KEY?.trim()) {
    const [accountResult, reportResult] = await Promise.allSettled([
      fetchBrevoAccount(),
      fetchBrevoDailyReport(todayIso),
    ]);

    const reportRequests = reportResult.status === "fulfilled"
      && Number.isFinite(Number(reportResult.value?.requests))
      ? Math.max(0, Number(reportResult.value.requests))
      : null;

    if (accountResult.status === "fulfilled") {
      const selectedPlan = selectBrevoEmailPlan(accountResult.value?.plan);
      const rawCredits = Number(selectedPlan?.credits);
      if (selectedPlan && Number.isFinite(rawCredits)) {
        const remainingToday = Math.max(0, rawCredits);
        const usedToday = reportRequests !== null
          ? reportRequests
          : Math.max(0, dailyLimit - remainingToday);

        return res.status(200).json({
          dailyLimit,
          usedToday,
          remainingToday,
          source: "brevo",
          planType: selectedPlan.type || "free",
          isWarmup: false,
          warmupEndsAt: null,
          updatedAt,
        });
      }
    }

    if (reportRequests !== null) {
      const usedToday = reportRequests;
      const remainingToday = Math.max(0, dailyLimit - usedToday);

      return res.status(200).json({
        dailyLimit,
        usedToday,
        remainingToday,
        source: "brevo",
        planType: "free",
        isWarmup: false,
        warmupEndsAt: null,
        updatedAt,
      });
    }
  }

  const usedToday = await sumSentTodayFromHistory(buildTenantFilter(req.user, "ownerId"), now);
  const remainingToday = Math.max(0, dailyLimit - usedToday);

  return res.status(200).json({
    dailyLimit,
    usedToday,
    remainingToday,
    source: "history",
    planType: "free",
    isWarmup: false,
    warmupEndsAt: null,
    updatedAt,
  });
});

export const getCampaignHistory = asyncHandler(async (req, res) => {
  let campaigns = await EmailCampaign.find(buildTenantFilter(req.user, "ownerId"))
    .sort({ createdAt: -1 })
    .lean();

  const skipSync = String(req.query.sync || "").toLowerCase() === "false";
  const forceSync = String(req.query.sync || "").toLowerCase() === "true";

  if (!skipSync && process.env.BREVO_API_KEY?.trim() && campaigns.length > 0) {
    const staleCandidates = campaigns
      .slice(0, 20)
      .filter((c) => isCampaignSyncStale(c, forceSync));

    if (staleCandidates.length > 0) {
      try {
        const result = await syncCampaignsBatchWithBrevo(staleCandidates);
        const byId = new Map(result.campaigns.map((c) => [String(c._id), c]));
        campaigns = campaigns.map((c) => byId.get(String(c._id)) || c);
      } catch (error) {
        console.error("Auto Brevo history sync failed:", error.message);
      }
    }
  }

  res.status(200).json({
    success: true,
    data: campaigns.map(serializeCampaign),
  });
});

export const getCampaignHistoryById = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid campaign ID");
  }

  let campaign = await EmailCampaign.findOne({
    _id: id,
    ...buildTenantFilter(req.user, "ownerId"),
  }).lean();

  if (!campaign) {
    throw new ApiError(404, "Campaign not found");
  }

  const skipSync = String(req.query.sync || "").toLowerCase() === "false";
  const forceSync = String(req.query.sync || "").toLowerCase() === "true";

  if (!skipSync && process.env.BREVO_API_KEY?.trim() && isCampaignSyncStale(campaign, forceSync)) {
    try {
      const result = await syncCampaignWithBrevo(campaign);
      campaign = result.campaign;
    } catch (error) {
      console.error(`Auto Brevo sync failed for campaign ${campaign._id}:`, error.message);
    }
  }

  res.status(200).json({
    success: true,
    data: serializeCampaign(campaign),
  });
});

export const syncCampaignStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid campaign ID");
  }

  const campaign = await EmailCampaign.findOne({
    _id: id,
    ...buildTenantFilter(req.user, "ownerId"),
  });

  if (!campaign) {
    throw new ApiError(404, "Campaign not found");
  }

  const result = await syncCampaignWithBrevo(campaign);

  await logActivity({
    userId: req.user._id,
    action: "CAMPAIGN_SYNCED",
    category: "campaign",
    status: "success",
    statusCode: 200,
    resource: "EmailCampaign",
    resourceId: campaign._id,
    description: `Synced Brevo statuses for campaign "${campaign.campaignTitle || id}" (${result.updatedEventsCount} updates)`,
    metadata: {
      eventsProcessed: result.eventsProcessed,
      updatedEventsCount: result.updatedEventsCount,
    },
    req,
  });

  res.status(200).json({
    success: true,
    message: `Synced ${result.updatedEventsCount} status update(s) from Brevo.`,
    eventsProcessed: result.eventsProcessed,
    updatedEventsCount: result.updatedEventsCount,
    data: serializeCampaign(result.campaign),
  });
});

export const syncAllCampaignStatuses = asyncHandler(async (req, res) => {
  const campaigns = await EmailCampaign.find(buildTenantFilter(req.user, "ownerId"))
    .sort({ createdAt: -1 })
    .limit(20);

  const result = await syncCampaignsBatchWithBrevo(campaigns);
  const synced = result.campaigns.map(serializeCampaign);

  await logActivity({
    userId: req.user._id,
    action: "CAMPAIGN_ALL_SYNCED",
    category: "campaign",
    status: "success",
    statusCode: 200,
    resource: "EmailCampaign",
    description: `Synced Brevo statuses for ${synced.length} campaign(s) (${result.totalUpdatedEvents} updates)`,
    metadata: {
      campaignsCount: synced.length,
      updatedCampaigns: result.updatedCampaigns,
      totalUpdatedEvents: result.totalUpdatedEvents,
    },
    req,
  });

  res.status(200).json({
    success: true,
    message: `Synced ${synced.length} campaign(s) (${result.totalUpdatedEvents} status update(s)).`,
    updatedCampaigns: result.updatedCampaigns,
    totalUpdatedEvents: result.totalUpdatedEvents,
    eventsProcessed: result.eventsProcessed,
    data: synced,
  });
});

const verifyWebhookSecret = (req) => {
  const configuredSecret = process.env.BREVO_WEBHOOK_SECRET?.trim();
  if (!configuredSecret) return true;

  const providedSecret = String(
    req.headers["x-brevo-webhook-secret"] || req.query?.secret || "",
  ).trim();

  if (!providedSecret) return false;
  const a = Buffer.from(providedSecret, "utf8");
  const b = Buffer.from(configuredSecret, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

export const handleBrevoWebhook = asyncHandler(async (req, res) => {
  if (!verifyWebhookSecret(req)) {
    throw new ApiError(401, "Invalid webhook secret");
  }

  const rawEvents = Array.isArray(req.body) ? req.body : [req.body];
  let matched = 0;
  let updated = 0;

  for (const rawEvent of rawEvents) {
    const normalized = normalizeBrevoEvent(rawEvent);
    if (!normalized) continue;

    let campaign = null;

    if (normalized.messageId) {
      campaign = await EmailCampaign.findOne({ "recipients.messageId": normalized.messageId });
    }

    if (!campaign && normalized.tag?.startsWith("campaign:")) {
      const tagCampaignId = normalized.tag.slice("campaign:".length);
      if (mongoose.Types.ObjectId.isValid(tagCampaignId)) {
        campaign = await EmailCampaign.findById(tagCampaignId);
      }
    }

    if (!campaign && normalized.email) {
      campaign = await EmailCampaign.findOne({ "recipients.email": normalized.email })
        .sort({ sentAt: -1, createdAt: -1 });
    }

    if (!campaign) continue;
    matched += 1;

    const result = applyEventsToCampaign(campaign, [rawEvent]);
    if (result.updatedEventsCount > 0) {
      updated += 1;
      await EmailCampaign.findByIdAndUpdate(campaign._id, {
        $set: {
          recipients: result.recipients,
          ...result.counters,
          lastSyncedAt: new Date(),
        },
      });
    }

    if (
      normalized.status === "Bounced"
      && normalized.email
      && isPermanentBounceRecipient({
        status: "Bounced",
        brevoEvent: normalized.rawEvent,
        detail: normalized.detail,
      })
    ) {
      await syncBouncedLeadsFromRecipients(campaign, [
        {
          email: normalized.email,
          status: "Bounced",
          brevoEvent: normalized.rawEvent,
          detail: normalized.detail,
          bouncedAt: normalized.eventDate,
        },
      ]).catch(() => null);
    }

    if (normalized.status === "Unsubscribed" && (campaign.organizationId || campaign.ownerId) && normalized.email) {
      const matchFilter = campaign.organizationId
        ? { organizationId: campaign.organizationId, email: normalized.email }
        : { ownerId: campaign.ownerId, email: normalized.email };
      await CampaignLead.findOneAndUpdate(
        matchFilter,
        {
          $set: {
            unsubscribed: true,
            unsubscribedAt: normalized.eventDate,
            unsubscribeReason: "Unsubscribed via Brevo",
          },
          $setOnInsert: {
            ...(campaign.ownerId ? { ownerId: campaign.ownerId } : {}),
            ...(campaign.organizationId ? { organizationId: campaign.organizationId } : {}),
            email: normalized.email,
            name: "",
            businessName: "",
            source: "Unsubscribe",
          },
        },
        { upsert: true },
      ).catch(() => null);
    }
  }

  if (matched > 0) {
    await logActivity({
      action: "BREVO_WEBHOOK_PROCESSED",
      category: "webhook",
      status: "success",
      statusCode: 200,
      resource: "BrevoWebhook",
      description: `Processed Brevo webhook (${matched} matched, ${updated} updated)`,
      metadata: { received: rawEvents.length, matched, updated },
      req,
    });
  }

  res.status(200).json({
    success: true,
    matched,
    updated,
  });
});
