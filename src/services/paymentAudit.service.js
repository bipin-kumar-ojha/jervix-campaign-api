import mongoose from "mongoose";
import { PaymentEvent } from "../models/paymentEvent.model.js";
import { env } from "../config/env.js";
import { logActivity, sanitizeMetadata } from "./activityLog.service.js";
import { sendEmail } from "./mail.service.js";

const getClientIp = (req) => {
  if (!req) return "";
  const forwarded = req.headers?.["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.trim()) {
    return forwarded.split(",")[0].trim();
  }
  return String(req.ip || req.socket?.remoteAddress || "").trim();
};

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

export const notifyAdminPaymentAlert = async ({
  subject,
  eventType,
  orderId = "",
  paymentId = "",
  userId = "",
  userEmail = "",
  message = "",
  details = null,
}) => {
  if (process.env.NODE_ENV === "test") return;
  const adminEmail = String(env.adminNotificationEmail || env.superAdminEmail || "").trim();
  if (!adminEmail || !process.env.BREVO_API_KEY?.trim()) return;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;padding:20px;border:1px solid #fecaca;border-radius:10px;background:#fef2f2;color:#1f2937;">
      <h2 style="margin:0 0 10px;color:#b91c1c;">JervixMail Payment Alert: ${escapeHtml(eventType)}</h2>
      <p style="margin:0 0 12px;font-size:14px;">${escapeHtml(message)}</p>
      <table style="width:100%;font-size:13px;border-collapse:collapse;">
        <tr><td style="padding:4px 0;font-weight:bold;">Order ID:</td><td>${escapeHtml(orderId || "—")}</td></tr>
        <tr><td style="padding:4px 0;font-weight:bold;">Payment ID:</td><td>${escapeHtml(paymentId || "—")}</td></tr>
        <tr><td style="padding:4px 0;font-weight:bold;">User ID:</td><td>${escapeHtml(String(userId || "—"))}</td></tr>
        <tr><td style="padding:4px 0;font-weight:bold;">Email:</td><td>${escapeHtml(userEmail || "—")}</td></tr>
      </table>
      ${details ? `<pre style="margin-top:12px;padding:10px;background:#fff;border:1px solid #e5e7eb;border-radius:6px;font-size:11px;overflow:auto;">${escapeHtml(JSON.stringify(sanitizeMetadata(details), null, 2))}</pre>` : ""}
    </div>
  `.trim();

  await sendEmail({
    to: adminEmail,
    subject: subject || `[JervixMail Alert] ${eventType} (${orderId || paymentId || "billing"})`,
    html,
    allowSmtpFallback: false,
  }).catch((err) => {
    console.error("Admin payment alert email failed:", err.message);
  });
};

export const hasProcessedWebhookEvent = async (webhookEventId) => {
  const id = String(webhookEventId || "").trim();
  if (!id) return false;

  const canQuery =
    mongoose.connection.readyState === 1
    || PaymentEvent.findOne !== mongoose.Model.findOne;
  if (!canQuery) return false;

  try {
    const existing = await PaymentEvent.findOne({ webhookEventId: id }).select("_id").lean();
    return Boolean(existing);
  } catch {
    return false;
  }
};

export const recordPaymentEvent = async ({
  payment = null,
  userId = null,
  organizationId = null,
  razorpayOrderId = "",
  razorpayPaymentId = "",
  webhookEventId = null,
  eventType,
  source = "system",
  severity = "info",
  status = "",
  amount = null,
  currency = "INR",
  message = "",
  payload = null,
  req = null,
  alertAdmin = false,
}) => {
  if (!eventType) return null;

  const cleanPayload = sanitizeMetadata(payload);
  const resolvedUserId = userId || req?.user?._id || null;
  const resolvedOrgId = organizationId || req?.user?.organizationId || null;
  const cleanWebhookEventId = String(webhookEventId || "").trim() || undefined;

  let created = null;
  try {
    const isMocked = PaymentEvent.create !== mongoose.Model.create;
    if (mongoose.connection.readyState === 1 || isMocked) {
      created = await PaymentEvent.create({
        payment,
        userId: resolvedUserId,
        organizationId: resolvedOrgId,
        razorpayOrderId: String(razorpayOrderId || "").trim(),
        razorpayPaymentId: String(razorpayPaymentId || "").trim(),
        webhookEventId: cleanWebhookEventId,
        eventType: String(eventType).trim(),
        source,
        severity,
        status: String(status || "").trim(),
        amount: typeof amount === "number" && Number.isFinite(amount) ? amount : null,
        currency: String(currency || "").trim().toUpperCase(),
        message: String(message || "").trim(),
        ip: getClientIp(req),
        userAgent: String(req?.headers?.["user-agent"] || "").trim(),
        requestId: String(req?.id || "").trim(),
        payload: cleanPayload,
      });
    }
  } catch (err) {
    // Duplicate webhookEventId means Razorpay replayed an already-processed event
    if (err?.code === 11000 && cleanWebhookEventId) {
      return { duplicate: true };
    }
    console.error("PaymentEvent log failed:", err.message);
  }

  await logActivity({
    userId: resolvedUserId,
    organizationId: resolvedOrgId,
    action: String(eventType).trim(),
    category: "payment",
    status: severity === "critical" ? "blocked" : severity === "warning" ? "failure" : "success",
    resource: "Payment",
    resourceId: razorpayOrderId || razorpayPaymentId || null,
    description: message || eventType,
    metadata: {
      orderId: razorpayOrderId || null,
      paymentId: razorpayPaymentId || null,
      source,
      severity,
      amount,
      ...(cleanPayload && typeof cleanPayload === "object" ? { details: cleanPayload } : {}),
    },
    req,
  });

  if (alertAdmin || severity === "critical") {
    notifyAdminPaymentAlert({
      eventType,
      orderId: razorpayOrderId,
      paymentId: razorpayPaymentId,
      userId: resolvedUserId,
      userEmail: req?.user?.email || cleanPayload?.email || "",
      message,
      details: cleanPayload,
    }).catch(() => null);
  }

  return created;
};
