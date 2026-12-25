import dns from "node:dns/promises";

export const EMAIL_SYNTAX_REGEX = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/;
const MX_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_DNS_TIMEOUT_MS = 4000;
export const IMPORT_DNS_BATCH_SIZE = 15;

export const DEFAULT_DISPOSABLE_DOMAINS = new Set([
  "mailinator.com",
  "tempmail.com",
  "temp-mail.org",
  "10minutemail.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "yopmail.com",
  "trashmail.com",
  "throwawaymail.com",
  "sharklasers.com",
  "getnada.com",
  "maildrop.cc",
  "fakeinbox.com",
  "dispostable.com",
  "mintemail.com",
  "mohmal.com",
  "emailondeck.com",
]);

export const DEFAULT_ROLE_PREFIXES = new Set([
  "info",
  "sales",
  "care",
  "support",
  "admin",
  "noreply",
  "no-reply",
  "hello",
  "contact",
  "billing",
  "help",
  "office",
  "marketing",
  "hr",
  "customercare",
  "enquiry",
  "enquiries",
  "team",
  "webmaster",
]);

const DEFINITIVE_DNS_ERRORS = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);
const mxCache = new Map();

export const getDisposableDomainsSet = () => {
  const extraRaw = String(process.env.DISPOSABLE_EMAIL_DOMAINS || "").trim();
  if (!extraRaw) return DEFAULT_DISPOSABLE_DOMAINS;
  const combined = new Set(DEFAULT_DISPOSABLE_DOMAINS);
  for (const part of extraRaw.split(",")) {
    const clean = part.trim().toLowerCase();
    if (clean) combined.add(clean);
  }
  return combined;
};

export const isMxCheckEnabled = () => {
  const raw = String(process.env.EMAIL_MX_CHECK || "").trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  return process.env.NODE_ENV !== "test";
};

export const clearMxCache = () => {
  mxCache.clear();
};

export const normalizeEmail = (email = "") => String(email || "").trim().toLowerCase();

export const extractDomain = (email = "") => {
  const normalized = normalizeEmail(email);
  const match = normalized.match(EMAIL_SYNTAX_REGEX);
  if (match) return match[1].trim().toLowerCase();
  const atIdx = normalized.lastIndexOf("@");
  if (atIdx <= 0 || atIdx === normalized.length - 1) return "";
  return normalized.slice(atIdx + 1).trim();
};

export const isValidEmailSyntax = (email = "") =>
  EMAIL_SYNTAX_REGEX.test(normalizeEmail(email));

export const isDisposableDomain = (domain = "", disposableSet = getDisposableDomainsSet()) => {
  const normalized = String(domain || "").trim().toLowerCase();
  if (!normalized) return false;
  return disposableSet.has(normalized);
};

export const isRoleAddressEmail = (email = "", rolePrefixes = DEFAULT_ROLE_PREFIXES) => {
  const normalized = normalizeEmail(email);
  const atIdx = normalized.indexOf("@");
  if (atIdx <= 0) return false;
  const localPart = normalized.slice(0, atIdx).split("+")[0].trim();
  return rolePrefixes.has(localPart);
};

const withTimeout = (promise, ms) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`DNS lookup timed out after ${ms}ms`);
      err.code = "ETIMEDOUT";
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

const defaultResolver = {
  resolveMx: (domain) => dns.resolveMx(domain),
  resolve4: (domain) => dns.resolve4(domain),
};

const checkARecordFallback = async (domain, { resolver, timeoutMs }, dnsCode = "ENODATA") => {
  if (typeof resolver.resolve4 !== "function") {
    return {
      domain,
      valid: false,
      code: "no_mx",
      reasonCode: "no_mx_record",
      dnsCode,
      reason: `No MX record found for domain: ${domain}`,
    };
  }
  try {
    const addresses = await withTimeout(resolver.resolve4(domain), timeoutMs);
    if (Array.isArray(addresses) && addresses.length > 0) {
      return { domain, valid: true, code: "ok", reasonCode: "", dnsCode: "", reason: "" };
    }
    return {
      domain,
      valid: false,
      code: "no_mx",
      reasonCode: "no_mx_record",
      dnsCode,
      reason: `No MX record found for domain: ${domain}`,
    };
  } catch (err) {
    const code = String(err?.code || "").toUpperCase();
    if (DEFINITIVE_DNS_ERRORS.has(code)) {
      return {
        domain,
        valid: false,
        code: "no_mx",
        reasonCode: "no_mx_record",
        dnsCode: code,
        reason: `No MX record found for domain: ${domain}`,
      };
    }
    return {
      domain,
      valid: true,
      code: "dns_unavailable",
      reasonCode: "",
      dnsCode: code,
      reason: "",
    };
  }
};

export const checkDomainMx = async (
  domain,
  {
    resolver = defaultResolver,
    timeoutMs = DEFAULT_DNS_TIMEOUT_MS,
    useCache = true,
    cache = null,
  } = {},
) => {
  const normalized = String(domain || "").trim().toLowerCase();
  if (!normalized || !normalized.includes(".")) {
    return {
      domain: normalized,
      valid: false,
      code: "no_mx",
      reasonCode: "no_mx_record",
      dnsCode: "ENOTFOUND",
      reason: `Invalid email domain: ${normalized || "(empty)"}`,
    };
  }

  if (cache && cache.has(normalized)) {
    return cache.get(normalized);
  }

  if (useCache) {
    const cached = mxCache.get(normalized);
    if (cached && cached.expiresAt > Date.now()) {
      if (cache) cache.set(normalized, cached.result);
      return cached.result;
    }
  }

  let result;
  try {
    const records = await withTimeout(resolver.resolveMx(normalized), timeoutMs);
    const hasValidMx = Array.isArray(records)
      && records.some((rec) => rec && typeof rec.exchange === "string" && rec.exchange.trim() !== "");

    if (hasValidMx) {
      result = { domain: normalized, valid: true, code: "ok", reasonCode: "", dnsCode: "", reason: "" };
    } else {
      result = await checkARecordFallback(normalized, { resolver, timeoutMs }, "ENODATA");
    }
  } catch (err) {
    const code = String(err?.code || "").toUpperCase();
    if (code === "ENOTFOUND" || code === "NXDOMAIN") {
      result = {
        domain: normalized,
        valid: false,
        code: "no_mx",
        reasonCode: "no_mx_record",
        dnsCode: code,
        reason: `Domain does not exist or has no MX record: ${normalized}`,
      };
    } else if (code === "ENODATA") {
      result = await checkARecordFallback(normalized, { resolver, timeoutMs }, code);
    } else {
      // Transient DNS error or timeout: fail open so we never drop valid emails
      result = {
        domain: normalized,
        valid: true,
        code: "dns_unavailable",
        reasonCode: "",
        dnsCode: code,
        reason: "",
      };
    }
  }

  if (cache) {
    cache.set(normalized, result);
  }
  if (useCache && result.code !== "dns_unavailable") {
    mxCache.set(normalized, {
      result,
      expiresAt: Date.now() + MX_CACHE_TTL_MS,
    });
  }

  return result;
};

export const validateEmail = async (
  rawEmail,
  {
    resolver = defaultResolver,
    timeoutMs = DEFAULT_DNS_TIMEOUT_MS,
    useCache = true,
    cache = null,
    disposableDomains = getDisposableDomainsSet(),
    rolePrefixes = DEFAULT_ROLE_PREFIXES,
    checkMx = isMxCheckEnabled(),
  } = {},
) => {
  const email = normalizeEmail(rawEmail);
  const match = email.match(EMAIL_SYNTAX_REGEX);
  if (!match) {
    return {
      email,
      valid: false,
      code: "invalid_syntax",
      reason: "invalid_syntax",
      detail: "Invalid email format",
      isRoleAddress: false,
    };
  }

  const domain = match[1].toLowerCase();
  if (isDisposableDomain(domain, disposableDomains)) {
    return {
      email,
      domain,
      valid: false,
      code: "disposable_domain",
      reason: "disposable_domain",
      detail: `Disposable email domain is not allowed: ${domain}`,
      isRoleAddress: false,
    };
  }

  const roleFlag = isRoleAddressEmail(email, rolePrefixes);

  if (!checkMx) {
    return {
      email,
      domain,
      valid: true,
      code: "ok",
      reason: "",
      detail: "",
      isRoleAddress: roleFlag,
    };
  }

  const mxResult = await checkDomainMx(domain, { resolver, timeoutMs, useCache, cache });
  if (!mxResult.valid) {
    return {
      email,
      domain,
      valid: false,
      code: mxResult.code,
      reason: mxResult.reasonCode || "no_mx_record",
      dnsCode: mxResult.dnsCode || "",
      detail: mxResult.reason,
      isRoleAddress: roleFlag,
    };
  }

  return {
    email,
    domain,
    valid: true,
    code: mxResult.code,
    reason: "",
    detail: "",
    isRoleAddress: roleFlag,
  };
};

export const validateEmailsBatch = async (
  rawEmails = [],
  {
    resolver = defaultResolver,
    timeoutMs = DEFAULT_DNS_TIMEOUT_MS,
    concurrency = IMPORT_DNS_BATCH_SIZE,
    useCache = true,
    cache = new Map(),
    disposableDomains = getDisposableDomainsSet(),
    rolePrefixes = DEFAULT_ROLE_PREFIXES,
    checkMx = true,
  } = {},
) => {
  const seen = new Set();
  const normalizedEmails = [];
  const immediateInvalid = [];
  const domainsToCheck = new Set();
  let invalidSyntaxCount = 0;
  let disposableCount = 0;

  for (const item of rawEmails) {
    const email = normalizeEmail(typeof item === "string" ? item : item?.email || "");
    if (!email || seen.has(email)) continue;
    seen.add(email);
    normalizedEmails.push(email);

    const match = email.match(EMAIL_SYNTAX_REGEX);
    if (!match) {
      invalidSyntaxCount += 1;
      immediateInvalid.push({
        email,
        valid: false,
        code: "invalid_syntax",
        reason: "Invalid email format",
        reasonCode: "invalid_syntax",
        isRoleAddress: false,
      });
      continue;
    }

    const domain = match[1].toLowerCase();
    if (isDisposableDomain(domain, disposableDomains)) {
      disposableCount += 1;
      immediateInvalid.push({
        email,
        valid: false,
        code: "disposable_domain",
        reason: `Disposable email domain is not allowed: ${domain}`,
        reasonCode: "disposable_domain",
        isRoleAddress: false,
      });
      continue;
    }

    domainsToCheck.add(domain);
  }

  const domainResults = new Map();
  const domainList = Array.from(domainsToCheck);
  const batchSize = Math.max(1, concurrency);

  if (checkMx) {
    for (let i = 0; i < domainList.length; i += batchSize) {
      const batch = domainList.slice(i, i + batchSize);
      await Promise.all(
        batch.map(async (domain) => {
          const res = await checkDomainMx(domain, { resolver, timeoutMs, useCache, cache });
          domainResults.set(domain, res);
        }),
      );
    }
  } else {
    for (const domain of domainList) {
      domainResults.set(domain, { domain, valid: true, code: "ok", reasonCode: "", reason: "" });
    }
  }

  const valid = [];
  const roleAddresses = [];
  const invalid = [...immediateInvalid];
  const byEmail = new Map();

  for (const entry of immediateInvalid) {
    byEmail.set(entry.email, entry);
  }

  let noMxCount = 0;
  for (const email of normalizedEmails) {
    if (byEmail.has(email)) continue;
    const domain = extractDomain(email);
    const domainCheck = domainResults.get(domain) || {
      domain,
      valid: false,
      code: "no_mx",
      reasonCode: "no_mx_record",
      reason: `No MX record found for domain: ${domain}`,
    };
    const roleFlag = isRoleAddressEmail(email, rolePrefixes);

    const entry = {
      email,
      valid: domainCheck.valid,
      code: domainCheck.code,
      reason: domainCheck.reason,
      reasonCode: domainCheck.reasonCode || (domainCheck.valid ? "" : "no_mx_record"),
      dnsCode: domainCheck.dnsCode || "",
      isRoleAddress: roleFlag,
    };
    byEmail.set(email, entry);

    if (entry.valid) {
      valid.push(email);
      if (roleFlag) roleAddresses.push(email);
    } else {
      noMxCount += 1;
      invalid.push(entry);
    }
  }

  return {
    summary: {
      total: normalizedEmails.length,
      valid: valid.length,
      invalidSyntax: invalidSyntaxCount,
      noMx: noMxCount,
    },
    disposableCount,
    roleAddresses,
    valid,
    invalid,
    byEmail,
  };
};
