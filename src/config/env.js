import dotenv from "dotenv";

dotenv.config({ quiet: true });

const requiredEnvVars = [
  "NODE_ENV",
  "PORT",
  "MONGODB_URI",
  "JWT_SECRET",
  "JWT_EXPIRES_IN",
  "JWT_REFRESH_SECRET",
  "JWT_REFRESH_EXPIRES_IN",
];

requiredEnvVars.forEach((key) => {
  if (!process.env[key]) {
    console.error(`❌ Missing required env variable: ${key}`);
    process.exit(1);
  }
});

const DEFAULT_CORS_ORIGINS = [
  "http://localhost:4200",
  "http://localhost:3500",
  "http://localhost:5173",
  "http://localhost:4173",
  "http://localhost:3000",
  "https://jervix.com",
  "https://www.jervix.com",
  "https://one.jervix.com",
  "https://mail.jervix.com",
];

const parseOrigins = (raw) => {
  if (!raw || !raw.trim()) return DEFAULT_CORS_ORIGINS;
  return raw
    .split(",")
    .map((origin) => origin.trim().replace(/\/+$/, ""))
    .filter(Boolean);
};

const parseBoolean = (value, fallback = false) => {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value).trim().toLowerCase() === "true";
};

const DEFAULT_PUBLIC_FRONTEND_ORIGIN = "https://mail.jervix.com";
const LOCALHOST_ORIGIN_REGEX = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i;

const sanitizePublicOrigin = (rawValue, varName) => {
  const cleaned = String(rawValue || "").trim().replace(/\/+$/, "");
  if (!cleaned) return DEFAULT_PUBLIC_FRONTEND_ORIGIN;
  if (
    process.env.ALLOW_LOCALHOST_UNSUBSCRIBE !== "true"
    && LOCALHOST_ORIGIN_REGEX.test(cleaned)
  ) {
    console.warn(
      `⚠️  ${varName} is set to localhost ("${cleaned}"); falling back to ${DEFAULT_PUBLIC_FRONTEND_ORIGIN}. Set ALLOW_LOCALHOST_UNSUBSCRIBE=true only for local testing.`,
    );
    return DEFAULT_PUBLIC_FRONTEND_ORIGIN;
  }
  return cleaned;
};

const resolvedFrontendOrigin = sanitizePublicOrigin(
  process.env.FRONTEND_ORIGIN || process.env.FRONTEND_URL || DEFAULT_PUBLIC_FRONTEND_ORIGIN,
  "FRONTEND_ORIGIN/FRONTEND_URL",
);

const resolvedUnsubscribeBaseUrl = sanitizePublicOrigin(
  process.env.UNSUBSCRIBE_BASE_URL || resolvedFrontendOrigin,
  "UNSUBSCRIBE_BASE_URL",
);

export const env = {
  nodeEnv: process.env.NODE_ENV,
  port: Number.parseInt(process.env.PORT, 10) || 4000,
  mongoUri: process.env.MONGODB_URI,
  mongoMaxPoolSize: Number.parseInt(process.env.MONGODB_MAX_POOL_SIZE || "10", 10),
  mongoMinPoolSize: Number.parseInt(process.env.MONGODB_MIN_POOL_SIZE || "2", 10),

  corsOrigins: parseOrigins(process.env.CORS_ORIGINS),

  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN,
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN,
  jwtRememberRefreshExpiresIn: process.env.JWT_REMEMBER_REFRESH_EXPIRES_IN || "30d",
  jwtIssuer: "jervix-campaign-api",
  jwtAudience: "jervix-campaign-app",

  cookieSecure: parseBoolean(
    process.env.COOKIE_SECURE,
    process.env.NODE_ENV === "production",
  ),
  cookieSameSite: process.env.COOKIE_SAME_SITE || "lax",

  includeLegacyLeads: parseBoolean(process.env.INCLUDE_LEGACY_LEADS, false),
  legacyLeadsAdminEmail: (process.env.LEGACY_LEADS_ADMIN_EMAIL || "admin@jervix.com")
    .trim()
    .toLowerCase(),
  adminNotificationEmail: (
    process.env.ADMIN_NOTIFICATION_EMAIL
    || process.env.SUPER_ADMIN_EMAIL
    || process.env.LEGACY_LEADS_ADMIN_EMAIL
    || "info@jervix.com"
  )
    .trim()
    .toLowerCase(),
  superAdminEmail: (process.env.SUPER_ADMIN_EMAIL || "info@jervix.com")
    .trim()
    .toLowerCase(),

  frontendOrigin: resolvedFrontendOrigin,
  unsubscribeBaseUrl: resolvedUnsubscribeBaseUrl,
  unsubscribeSecret: (process.env.UNSUBSCRIBE_SECRET || process.env.JWT_SECRET).trim(),

  razorpayKeyId: (process.env.RAZORPAY_KEY_ID || "").trim(),
  razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET || "").trim(),
  razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET || "").trim(),

  proPlanBaseAmountPaise: (() => {
    const raw = process.env.PRO_PLAN_BASE_AMOUNT_PAISE;
    if (raw === undefined || raw === null || String(raw).trim() === "") return 49900;
    const parsed = Number.parseInt(String(raw).trim(), 10);
    if (!Number.isFinite(parsed) || parsed < 100) {
      console.warn(
        `⚠️  Invalid PRO_PLAN_BASE_AMOUNT_PAISE ("${raw}"); must be an integer >= 100 (₹1.00). Falling back to 49900 (₹499.00).`,
      );
      return 49900;
    }
    return parsed;
  })(),
  proPlanGstRatePercent: (() => {
    const raw = process.env.PRO_PLAN_GST_RATE_PERCENT;
    if (raw === undefined || raw === null || String(raw).trim() === "") return 18;
    const parsed = Number.parseFloat(String(raw).trim());
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
      console.warn(
        `⚠️  Invalid PRO_PLAN_GST_RATE_PERCENT ("${raw}"); must be between 0 and 100. Falling back to 18.`,
      );
      return 18;
    }
    return parsed;
  })(),

  newUserWarmupDays: Number.parseInt(process.env.NEW_USER_WARMUP_DAYS || "2", 10) || 2,
  newUserDailyLimit: Number.parseInt(process.env.NEW_USER_DAILY_LIMIT || "20", 10) || 20,
};
