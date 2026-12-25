export const PRO_PLAN_ID = "pro_499";
export const PRO_PLAN_BASE_AMOUNT_PAISE = 49900; // ₹499.00
export const PRO_PLAN_GST_RATE_PERCENT = 18;
export const PRO_PLAN_GST_AMOUNT_PAISE = Math.round(
  (PRO_PLAN_BASE_AMOUNT_PAISE * PRO_PLAN_GST_RATE_PERCENT) / 100,
); // ₹89.82 (8982 paise)
export const PRO_PLAN_AMOUNT_PAISE = PRO_PLAN_BASE_AMOUNT_PAISE + PRO_PLAN_GST_AMOUNT_PAISE; // ₹588.82 (58882 paise)
export const PRO_PLAN_CURRENCY = "INR";
export const PRO_PLAN_DURATION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export const getProPlanPricing = () => ({
  plan: PRO_PLAN_ID,
  currency: PRO_PLAN_CURRENCY,
  baseAmount: PRO_PLAN_BASE_AMOUNT_PAISE,
  baseAmountINR: PRO_PLAN_BASE_AMOUNT_PAISE / 100,
  gstRatePercent: PRO_PLAN_GST_RATE_PERCENT,
  gstAmount: PRO_PLAN_GST_AMOUNT_PAISE,
  gstAmountINR: PRO_PLAN_GST_AMOUNT_PAISE / 100,
  totalAmount: PRO_PLAN_AMOUNT_PAISE,
  totalAmountINR: PRO_PLAN_AMOUNT_PAISE / 100,
});

export const resolvePaymentBreakdown = (doc = {}) => {
  const amount = Number(doc.amount ?? PRO_PLAN_AMOUNT_PAISE);
  const hasStoredBreakdown =
    doc.baseAmount !== undefined
    && doc.baseAmount !== null
    && doc.gstAmount !== undefined
    && doc.gstAmount !== null;

  if (hasStoredBreakdown) {
    return {
      amount,
      baseAmount: Number(doc.baseAmount),
      gstRatePercent: Number(doc.gstRatePercent ?? PRO_PLAN_GST_RATE_PERCENT),
      gstAmount: Number(doc.gstAmount),
    };
  }

  // Legacy pre-GST ₹499 records should not falsely show GST
  if (amount === PRO_PLAN_BASE_AMOUNT_PAISE) {
    return {
      amount,
      baseAmount: PRO_PLAN_BASE_AMOUNT_PAISE,
      gstRatePercent: 0,
      gstAmount: 0,
    };
  }

  return {
    amount,
    baseAmount: PRO_PLAN_BASE_AMOUNT_PAISE,
    gstRatePercent: PRO_PLAN_GST_RATE_PERCENT,
    gstAmount: Math.max(0, amount - PRO_PLAN_BASE_AMOUNT_PAISE),
  };
};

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
