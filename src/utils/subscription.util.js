export const PRO_PLAN_ID = "pro_499";
export const PRO_PLAN_AMOUNT_PAISE = 49900;
export const PRO_PLAN_CURRENCY = "INR";
export const PRO_PLAN_DURATION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const hasActiveSubscription = (user, now = new Date()) => {
  if (!user || user.subscriptionStatus !== "active") return false;
  if (!user.planValidTill) return false;
  const validTillMs = new Date(user.planValidTill).getTime();
  if (Number.isNaN(validTillMs)) return false;
  return validTillMs > now.getTime();
};

export const getEffectiveSubscriptionStatus = (user, now = new Date()) => {
  const raw = user?.subscriptionStatus || "none";
  if (raw === "active" && !hasActiveSubscription(user, now)) {
    return "expired";
  }
  return raw;
};

export const formatSubscriptionSummary = (user, now = new Date()) => ({
  plan: user?.plan || "none",
  subscriptionStatus: getEffectiveSubscriptionStatus(user, now),
  planStartedAt: user?.planStartedAt || null,
  planValidTill: user?.planValidTill || null,
  hasActiveSubscription: hasActiveSubscription(user, now),
});

export const computeNextPlanValidTill = (
  existingValidTill,
  now = new Date(),
  durationDays = PRO_PLAN_DURATION_DAYS,
) => {
  const nowMs = now.getTime();
  const existingMs = existingValidTill ? new Date(existingValidTill).getTime() : 0;
  const baseMs = !Number.isNaN(existingMs) && existingMs > nowMs ? existingMs : nowMs;
  return new Date(baseMs + durationDays * MS_PER_DAY);
};
