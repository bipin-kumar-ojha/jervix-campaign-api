export const SUPPLIER_NAME = "Jervix Technologies";
export const SUPPLIER_GSTIN = (process.env.SUPPLIER_GSTIN || "07GYSPK6617R1Z8").trim().toUpperCase();
export const SUPPLIER_ADDRESS = {
  line1: "B-44, GD Colony, Mayur Vihar Phase 3",
  city: "New Delhi",
  state: "Delhi",
  stateCode: "07",
  pincode: "110096",
};
export const SUPPLIER_ADDRESS_LINE = "B-44, GD Colony, Mayur Vihar Phase 3, New Delhi, 110096";
export const SUPPLIER_STATE_CODE = "07";
export const SUPPLIER_STATE = "Delhi";
export const SUPPLIER_EMAIL = "info@jervix.com";
export const SUPPLIER_WEBSITE = "www.jervix.com";
export const DEFAULT_SAC_CODE = (process.env.INVOICE_SAC_CODE || "998314").trim();

export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const PINCODE_REGEX = /^[1-9][0-9]{5}$/;

export const INDIAN_STATE_CODES = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "25": "Daman and Diu",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "28": "Andhra Pradesh (Before Division)",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
  "97": "Other Territory",
};

const cleanString = (value) => (typeof value === "string" ? value.trim() : "");

export const normalizeStateCode = (raw) => {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (/^[0-9]{1,2}$/.test(value)) {
    return value.padStart(2, "0");
  }
  return value.toUpperCase();
};

export const normalizeGstin = (raw) => {
  const value = String(raw ?? "").trim().toUpperCase();
  return value;
};

export const isValidGstin = (raw) => {
  const normalized = normalizeGstin(raw);
  if (!normalized) return true; // optional field
  return GSTIN_REGEX.test(normalized);
};

export const isValidStateCode = (raw) => {
  const code = normalizeStateCode(raw);
  return Boolean(code && Object.prototype.hasOwnProperty.call(INDIAN_STATE_CODES, code));
};

export const isValidPincode = (raw) => {
  const value = String(raw ?? "").trim();
  return PINCODE_REGEX.test(value);
};

export const normalizeBillingAddress = (raw = {}) => {
  const src = raw && typeof raw === "object" ? raw : {};
  const stateCode = normalizeStateCode(src.stateCode);
  const providedState = cleanString(src.state);
  const resolvedState = providedState || INDIAN_STATE_CODES[stateCode] || "";

  return {
    line1: cleanString(src.line1),
    city: cleanString(src.city),
    state: resolvedState,
    stateCode,
    pincode: cleanString(src.pincode),
  };
};

export const hasAnyBillingAddressField = (addr = {}) => {
  if (!addr || typeof addr !== "object") return false;
  return Boolean(
    cleanString(addr.line1)
    || cleanString(addr.city)
    || cleanString(addr.state)
    || cleanString(addr.stateCode)
    || cleanString(addr.pincode),
  );
};

export const validateBillingProfile = ({ billingAddress, customerGstin } = {}) => {
  const normalizedAddress = normalizeBillingAddress(billingAddress);
  const normalizedGstin = normalizeGstin(customerGstin);
  const missingFields = [];
  const errors = [];

  if (!normalizedAddress.line1) {
    missingFields.push("billingAddress.line1");
    errors.push("Billing address line 1 is required.");
  }
  if (!normalizedAddress.city) {
    missingFields.push("billingAddress.city");
    errors.push("Billing city is required.");
  }
  if (!normalizedAddress.state) {
    missingFields.push("billingAddress.state");
    errors.push("Billing state is required.");
  }
  if (!normalizedAddress.stateCode) {
    missingFields.push("billingAddress.stateCode");
    errors.push("Billing state code is required (e.g., 07 for Delhi, 10 for Bihar).");
  } else if (!isValidStateCode(normalizedAddress.stateCode)) {
    missingFields.push("billingAddress.stateCode");
    errors.push(`Invalid GST state code "${normalizedAddress.stateCode}".`);
  }
  if (!normalizedAddress.pincode) {
    missingFields.push("billingAddress.pincode");
    errors.push("Billing pincode is required.");
  } else if (!isValidPincode(normalizedAddress.pincode)) {
    missingFields.push("billingAddress.pincode");
    errors.push("Billing pincode must be a valid 6-digit Indian pincode.");
  }

  if (normalizedGstin && !GSTIN_REGEX.test(normalizedGstin)) {
    errors.push("customerGstin must be a valid 15-character GSTIN.");
  }

  return {
    complete: missingFields.length === 0 && errors.length === 0,
    missingFields: [...new Set(missingFields)],
    errors,
    billingAddress: normalizedAddress,
    customerGstin: normalizedGstin,
  };
};

export const hasCompleteBillingProfile = (user) =>
  validateBillingProfile({
    billingAddress: user?.billingAddress,
    customerGstin: user?.customerGstin,
  }).complete;

export const getStateNameByCode = (code) => {
  const normalized = normalizeStateCode(code);
  return INDIAN_STATE_CODES[normalized] || "";
};

export const formatBillingAddressSingleLine = (addr = {}) => {
  const normalized = normalizeBillingAddress(addr);
  const parts = [
    normalized.line1,
    normalized.city,
    normalized.state,
    normalized.pincode,
  ].filter(Boolean);
  return parts.join(", ");
};

export const calculateGstBreakdown = ({
  baseAmountPaise = 49900,
  gstRatePercent = 18,
  billingStateCode = "",
  billingState = "",
} = {}) => {
  const baseAmount = Math.max(0, Math.round(Number(baseAmountPaise) || 0));
  const rate = Math.max(0, Number(gstRatePercent) || 0);
  const gstAmount = Math.round((baseAmount * rate) / 100);
  const totalAmount = baseAmount + gstAmount;
  const normalizedStateCode = normalizeStateCode(billingStateCode);
  const resolvedStateName = cleanString(billingState) || getStateNameByCode(normalizedStateCode);

  if (gstAmount === 0 || rate === 0) {
    return {
      baseAmount,
      gstRatePercent: 0,
      gstAmount: 0,
      totalAmount: baseAmount,
      taxType: "NONE",
      supplierStateCode: SUPPLIER_STATE_CODE,
      billingStateCode: normalizedStateCode,
      placeOfSupply: normalizedStateCode
        ? `${resolvedStateName || "State"} (${normalizedStateCode})`
        : "",
      cgstRatePercent: 0,
      cgstAmount: 0,
      sgstRatePercent: 0,
      sgstAmount: 0,
      igstRatePercent: 0,
      igstAmount: 0,
    };
  }

  if (!normalizedStateCode) {
    return {
      baseAmount,
      gstRatePercent: rate,
      gstAmount,
      totalAmount,
      taxType: "UNSPECIFIED",
      supplierStateCode: SUPPLIER_STATE_CODE,
      billingStateCode: "",
      placeOfSupply: "",
      cgstRatePercent: 0,
      cgstAmount: 0,
      sgstRatePercent: 0,
      sgstAmount: 0,
      igstRatePercent: 0,
      igstAmount: 0,
    };
  }

  const isIntraState = normalizedStateCode === SUPPLIER_STATE_CODE;
  const placeOfSupply = `${resolvedStateName || (isIntraState ? SUPPLIER_STATE : "Other State")} (${normalizedStateCode})`;

  if (isIntraState) {
    const halfRate = rate / 2;
    const cgstAmount = Math.floor(gstAmount / 2);
    const sgstAmount = gstAmount - cgstAmount;
    return {
      baseAmount,
      gstRatePercent: rate,
      gstAmount,
      totalAmount,
      taxType: "CGST_SGST",
      supplierStateCode: SUPPLIER_STATE_CODE,
      billingStateCode: normalizedStateCode,
      placeOfSupply,
      cgstRatePercent: halfRate,
      cgstAmount,
      sgstRatePercent: halfRate,
      sgstAmount,
      igstRatePercent: 0,
      igstAmount: 0,
    };
  }

  return {
    baseAmount,
    gstRatePercent: rate,
    gstAmount,
    totalAmount,
    taxType: "IGST",
    supplierStateCode: SUPPLIER_STATE_CODE,
    billingStateCode: normalizedStateCode,
    placeOfSupply,
    cgstRatePercent: 0,
    cgstAmount: 0,
    sgstRatePercent: 0,
    sgstAmount: 0,
    igstRatePercent: rate,
    igstAmount: gstAmount,
  };
};

export const generateInvoiceNumber = ({ orderId = "", paidAt = null, createdAt = null } = {}) => {
  const cleanSuffix = String(orderId || "ORDER")
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(-8)
    .toUpperCase();
  const dateObj = new Date(paidAt || createdAt || Date.now());
  const ym = Number.isNaN(dateObj.getTime())
    ? "202612"
    : `${dateObj.getFullYear()}${String(dateObj.getMonth() + 1).padStart(2, "0")}`;
  return `JM-${ym}-${cleanSuffix}`;
};

export const buildSupplierSnapshot = () => ({
  name: SUPPLIER_NAME,
  gstin: SUPPLIER_GSTIN,
  address: { ...SUPPLIER_ADDRESS },
  addressLine: SUPPLIER_ADDRESS_LINE,
  state: SUPPLIER_STATE,
  stateCode: SUPPLIER_STATE_CODE,
  email: SUPPLIER_EMAIL,
  website: SUPPLIER_WEBSITE,
  sacCode: DEFAULT_SAC_CODE,
});

export const buildBillingSnapshot = ({ user = {}, billingAddress, customerGstin } = {}) => {
  const address = normalizeBillingAddress(billingAddress ?? user.billingAddress);
  const gstin = normalizeGstin(customerGstin ?? user.customerGstin);

  return {
    buyerName: cleanString(user.name),
    buyerCompany: cleanString(user.companyName),
    buyerEmail: cleanString(user.email).toLowerCase(),
    customerGstin: gstin,
    billingAddress: address,
    supplierGstin: SUPPLIER_GSTIN,
    supplierStateCode: SUPPLIER_STATE_CODE,
    supplierAddress: SUPPLIER_ADDRESS_LINE,
    sacCode: DEFAULT_SAC_CODE,
  };
};

const ONES = [
  "",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
  "Ten",
  "Eleven",
  "Twelve",
  "Thirteen",
  "Fourteen",
  "Fifteen",
  "Sixteen",
  "Seventeen",
  "Eighteen",
  "Nineteen",
];
const TENS = [
  "",
  "",
  "Twenty",
  "Thirty",
  "Forty",
  "Fifty",
  "Sixty",
  "Seventy",
  "Eighty",
  "Ninety",
];

const twoDigits = (n) => {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`;
};

const integerToIndianWords = (num) => {
  if (num === 0) return "Zero";
  let n = num;
  const parts = [];
  const crore = Math.floor(n / 10000000);
  if (crore) {
    parts.push(`${integerToIndianWords(crore)} Crore`);
    n %= 10000000;
  }
  const lakh = Math.floor(n / 100000);
  if (lakh) {
    parts.push(`${twoDigits(lakh)} Lakh`);
    n %= 100000;
  }
  const thousand = Math.floor(n / 1000);
  if (thousand) {
    parts.push(`${twoDigits(thousand)} Thousand`);
    n %= 1000;
  }
  const hundred = Math.floor(n / 100);
  if (hundred) {
    parts.push(`${ONES[hundred]} Hundred`);
    n %= 100;
  }
  if (n) {
    parts.push(twoDigits(n));
  }
  return parts.join(" ");
};

export const amountPaiseToWords = (paise) => {
  const safe = Math.max(0, Math.round(Number.isFinite(Number(paise)) ? Number(paise) : 0));
  const rupees = Math.floor(safe / 100);
  const remPaise = safe % 100;
  const rupeeText = `${integerToIndianWords(rupees)} Rupee${rupees === 1 ? "" : "s"}`;
  if (remPaise === 0) return `${rupeeText} Only`;
  return `${rupeeText} and ${twoDigits(remPaise)} Paise Only`;
};
