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

export const buildUnsubscribeUrl = ({ email, token, campaignId } = {}) => {
  const origin = env.frontendOrigin;
  const params = new URLSearchParams();
  if (email) params.set("email", String(email).trim().toLowerCase());
  if (token) params.set("token", String(token));
  if (campaignId) params.set("campaignId", String(campaignId));
  return `${origin}/unsubscribe?${params.toString()}`;
};
