import dns from "node:dns/promises";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MX_CACHE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_DNS_TIMEOUT_MS = 4000;
const DEFAULT_CONCURRENCY = 10;

const DEFINITIVE_DNS_ERRORS = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);
const mxCache = new Map();

export const isMxCheckEnabled = () => {
  const raw = String(process.env.EMAIL_MX_CHECK || "").trim().toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  return process.env.NODE_ENV !== "test";
};

export const clearMxCache = () => {
  mxCache.clear();
};

export const extractDomain = (email = "") => {
  const normalized = String(email || "").trim().toLowerCase();
  const atIdx = normalized.lastIndexOf("@");
  if (atIdx <= 0 || atIdx === normalized.length - 1) return "";
  return normalized.slice(atIdx + 1).trim();
};

export const isValidEmailSyntax = (email = "") =>
  EMAIL_REGEX.test(String(email || "").trim().toLowerCase());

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

export const checkDomainMx = async (
  domain,
  { resolver = defaultResolver, timeoutMs = DEFAULT_DNS_TIMEOUT_MS, useCache = true } = {},
) => {
  const normalized = String(domain || "").trim().toLowerCase();
  if (!normalized || !normalized.includes(".")) {
    return {
      domain: normalized,
      valid: false,
      code: "no_mx",
      reason: `Invalid email domain: ${normalized || "(empty)"}`,
    };
  }

  if (useCache) {
    const cached = mxCache.get(normalized);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
  }

  let result;
  try {
    const records = await withTimeout(resolver.resolveMx(normalized), timeoutMs);
    const hasValidMx = Array.isArray(records)
      && records.some((rec) => rec && typeof rec.exchange === "string" && rec.exchange.trim() !== "");

    if (hasValidMx) {
      result = { domain: normalized, valid: true, code: "ok", reason: "" };
    } else {
      // RFC 5321 fallback: check A record if MX list is empty
      result = await checkARecordFallback(normalized, { resolver, timeoutMs });
    }
  } catch (err) {
    const code = String(err?.code || "").toUpperCase();
    if (code === "ENOTFOUND" || code === "NXDOMAIN") {
      result = {
        domain: normalized,
        valid: false,
        code: "no_mx",
        reason: `Domain does not exist or has no MX record: ${normalized}`,
      };
    } else if (code === "ENODATA") {
      result = await checkARecordFallback(normalized, { resolver, timeoutMs });
    } else {
      // Transient DNS error or timeout: fail open so we never drop valid emails
      result = {
        domain: normalized,
        valid: true,
        code: "dns_unavailable",
        reason: "",
      };
    }
  }

  if (useCache && result.code !== "dns_unavailable") {
    mxCache.set(normalized, {
      result,
      expiresAt: Date.now() + MX_CACHE_TTL_MS,
    });
  }

  return result;
};

const checkARecordFallback = async (domain, { resolver, timeoutMs }) => {
  if (typeof resolver.resolve4 !== "function") {
    return {
      domain,
      valid: false,
      code: "no_mx",
      reason: `No MX record found for domain: ${domain}`,
    };
  }
  try {
    const addresses = await withTimeout(resolver.resolve4(domain), timeoutMs);
    if (Array.isArray(addresses) && addresses.length > 0) {
      return { domain, valid: true, code: "ok", reason: "" };
    }
    return {
      domain,
      valid: false,
      code: "no_mx",
      reason: `No MX record found for domain: ${domain}`,
    };
  } catch (err) {
    const code = String(err?.code || "").toUpperCase();
    if (DEFINITIVE_DNS_ERRORS.has(code)) {
      return {
        domain,
        valid: false,
        code: "no_mx",
        reason: `No MX record found for domain: ${domain}`,
      };
    }
    return {
      domain,
      valid: true,
      code: "dns_unavailable",
      reason: "",
    };
  }
};

export const validateEmailsBatch = async (
  rawEmails = [],
  { resolver = defaultResolver, timeoutMs = DEFAULT_DNS_TIMEOUT_MS, concurrency = DEFAULT_CONCURRENCY, useCache = true } = {},
) => {
  const seen = new Set();
  const normalizedEmails = [];
  const invalidSyntax = [];
  const domainsToCheck = new Set();

  for (const item of rawEmails) {
    const email = String(typeof item === "string" ? item : item?.email || "")
      .trim()
      .toLowerCase();
    if (!email || seen.has(email)) continue;
    seen.add(email);
    normalizedEmails.push(email);

    if (!isValidEmailSyntax(email)) {
      invalidSyntax.push({
        email,
        valid: false,
        code: "invalid_syntax",
        reason: "Invalid email format",
      });
    } else {
      const domain = extractDomain(email);
      if (domain) domainsToCheck.add(domain);
    }
  }

  const domainResults = new Map();
  const domainList = Array.from(domainsToCheck);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, concurrency), Math.max(1, domainList.length));

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < domainList.length) {
        const domain = domainList[cursor];
        cursor += 1;
        const res = await checkDomainMx(domain, { resolver, timeoutMs, useCache });
        domainResults.set(domain, res);
      }
    }),
  );

  const valid = [];
  const invalid = [...invalidSyntax];
  const byEmail = new Map();

  for (const entry of invalidSyntax) {
    byEmail.set(entry.email, entry);
  }

  for (const email of normalizedEmails) {
    if (byEmail.has(email)) continue;
    const domain = extractDomain(email);
    const domainCheck = domainResults.get(domain) || {
      domain,
      valid: false,
      code: "no_mx",
      reason: `No MX record found for domain: ${domain}`,
    };

    const entry = {
      email,
      valid: domainCheck.valid,
      code: domainCheck.code,
      reason: domainCheck.reason,
    };
    byEmail.set(email, entry);

    if (entry.valid) {
      valid.push(email);
    } else {
      invalid.push(entry);
    }
  }

  return {
    summary: {
      total: normalizedEmails.length,
      valid: valid.length,
      invalidSyntax: invalidSyntax.length,
      noMx: invalid.length - invalidSyntax.length,
    },
    valid,
    invalid,
    byEmail,
  };
};
