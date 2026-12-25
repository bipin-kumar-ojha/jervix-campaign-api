import crypto from "crypto";
import { env } from "../config/env.js";

const signPayload = (encodedPayload) =>
  crypto
    .createHmac("sha256", env.unsubscribeSecret)
    .update(encodedPayload)
    .digest("base64url");

export const createUnsubscribeToken = ({ email, ownerId, organizationId, campaignId } = {}) => {
  const payload = {
    email: String(email || "").trim().toLowerCase(),
    ...(ownerId ? { ownerId: String(ownerId) } : {}),
    ...(organizationId ? { organizationId: String(organizationId) } : {}),
    ...(campaignId ? { campaignId: String(campaignId) } : {}),
  };

  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = signPayload(encodedPayload);
  return `${encodedPayload}.${signature}`;
};

export const verifyUnsubscribeToken = (token) => {
  if (typeof token !== "string" || !token.includes(".")) return null;

  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = signPayload(encodedPayload);
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");

  if (providedBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || typeof parsed.email !== "string") {
      return null;
    }
    return {
      email: parsed.email.trim().toLowerCase(),
      ownerId: parsed.ownerId ? String(parsed.ownerId) : null,
      organizationId: parsed.organizationId ? String(parsed.organizationId) : null,
      campaignId: parsed.campaignId ? String(parsed.campaignId) : null,
    };
  } catch {
    return null;
  }
};

const DEFAULT_UNSUBSCRIBE_BASE_URL = "https://mail.jervix.com";
const LOCALHOST_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i;

export const resolveUnsubscribeBaseUrl = () => {
  const candidate = String(
    process.env.UNSUBSCRIBE_BASE_URL
    || process.env.FRONTEND_ORIGIN
    || process.env.FRONTEND_URL
    || env.unsubscribeBaseUrl
    || env.frontendOrigin
    || DEFAULT_UNSUBSCRIBE_BASE_URL,
  )
    .trim()
    .replace(/\/+$/, "");

  if (!candidate) return DEFAULT_UNSUBSCRIBE_BASE_URL;
  if (
    process.env.ALLOW_LOCALHOST_UNSUBSCRIBE !== "true"
    && LOCALHOST_ORIGIN_REGEX.test(candidate)
  ) {
    console.warn(
      `⚠️  Refusing localhost unsubscribe URL ("${candidate}"); using ${DEFAULT_UNSUBSCRIBE_BASE_URL}. Set ALLOW_LOCALHOST_UNSUBSCRIBE=true only for local testing.`,
    );
    return DEFAULT_UNSUBSCRIBE_BASE_URL;
  }
  return candidate;
};

export const buildUnsubscribeUrl = ({ email, token, campaignId } = {}) => {
  const origin = resolveUnsubscribeBaseUrl();
  const params = new URLSearchParams();
  if (email) params.set("email", String(email).trim().toLowerCase());
  if (token) params.set("token", String(token));
  if (campaignId) params.set("campaignId", String(campaignId));
  return `${origin}/unsubscribe?${params.toString()}`;
};
