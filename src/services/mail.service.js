import nodemailer from "nodemailer";
import dotenv from "dotenv";

dotenv.config({ quiet: true });

const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";
const BREVO_EVENTS_API_URL = "https://api.brevo.com/v3/smtp/statistics/events";
const BREVO_ACCOUNT_API_URL = "https://api.brevo.com/v3/account";
const BREVO_REPORTS_API_URL = "https://api.brevo.com/v3/smtp/statistics/reports";
let smtpTransporter;

const getBrevoApiKey = () => process.env.BREVO_API_KEY?.trim();

const getBrevoTimeoutMs = () => {
  const parsed = Number.parseInt(process.env.BREVO_TIMEOUT_MS || "10000", 10);
  return Number.isFinite(parsed) && parsed >= 1000 ? parsed : 10000;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const parseRetryAfterMs = (response) => {
  const raw = response?.headers?.get?.("retry-after");
  if (!raw) return 0;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(seconds * 1000, 10000);
  }
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(0, dateMs - Date.now()), 10000);
  }
  return 0;
};

const RETRYABLE_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ECONNABORTED",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

export const isRetryableBrevoError = (error) => {
  if (!error) return false;
  const status = Number(error.code || error.response?.status || 0);
  if (status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (status >= 400 && status < 500) {
    return false;
  }
  if (error.name === "TimeoutError" || error.name === "AbortError") {
    return true;
  }
  const causeCode = error.cause?.code || error.code;
  if (typeof causeCode === "string" && RETRYABLE_NETWORK_CODES.has(causeCode)) {
    return true;
  }
  return /timed?\s*out|fetch failed|network|socket hang up/i.test(String(error.message || ""));
};

const hasSmtpConfig = () =>
  Boolean(
    (process.env.SMTP_HOST || process.env.MAIL_HOST)
    && (process.env.SMTP_PORT || process.env.MAIL_PORT),
  );

const parseEmailAddress = (value = "") => {
  const emailMatch = String(value).match(/<([^>]+)>/);
  return (emailMatch?.[1] || String(value)).trim();
};

const parseDisplayName = (value = "") => {
  const match = String(value).match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/);
  return match?.[1]?.trim() || "";
};

const getDefaultSenderString = () =>
  process.env.BREVO_FROM_EMAIL?.trim()
  || process.env.MAIL_FROM?.trim()
  || "";

const getSender = (fromName, from) => {
  if (from) {
    if (typeof from === "object" && from.email) {
      return {
        email: from.email.trim(),
        ...(from.name || fromName ? { name: (from.name || fromName).trim() } : {}),
      };
    }

    if (typeof from === "string") {
      const email = parseEmailAddress(from);
      const name = fromName?.trim() || parseDisplayName(from);
      return name ? { email, name } : { email };
    }
  }

  const envFrom = getDefaultSenderString();
  const email = parseEmailAddress(envFrom);
  const name = fromName?.trim() || process.env.BREVO_FROM_NAME?.trim() || parseDisplayName(envFrom);

  return name ? { email, name } : { email };
};

const toSmtpFrom = (sender) => {
  if (sender && typeof sender === "object" && sender.email) {
    return sender.name ? { name: sender.name, address: sender.email } : sender.email;
  }
  return sender;
};

const normalizeRecipients = (to) => {
  const list = Array.isArray(to) ? to : [to];
  return list
    .map((entry) => {
      if (entry && typeof entry === "object" && entry.email) {
        return {
          email: entry.email.trim(),
          ...(entry.name ? { name: entry.name.trim() } : {}),
        };
      }
      const email = parseEmailAddress(entry);
      return email ? { email } : null;
    })
    .filter(Boolean);
};

const getSmtpTransporter = () => {
  if (smtpTransporter) return smtpTransporter;

  const host = process.env.SMTP_HOST || process.env.MAIL_HOST;
  const port = Number.parseInt(process.env.SMTP_PORT || process.env.MAIL_PORT, 10);
  const user = process.env.SMTP_USER || process.env.MAIL_USER;
  const pass = process.env.SMTP_PASS || process.env.MAIL_PASS;
  const secureValue = process.env.SMTP_SECURE || process.env.MAIL_SECURE;
  const auth = user && pass ? { user, pass } : undefined;

  smtpTransporter = nodemailer.createTransport({
    host,
    port,
    secure: secureValue ? secureValue === "true" : port === 465,
    auth,
    pool: true,
    maxConnections: 5,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 15000,
  });

  return smtpTransporter;
};

const getMailMessage = ({ to, subject, html, from, fromName, replyTo, headers, tags }) => ({
  to,
  from: getSender(fromName, from),
  replyTo: replyTo || process.env.MAIL_REPLY_TO?.trim() || "support@jervix.com",
  subject,
  html,
  ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
  ...(Array.isArray(tags) && tags.length > 0 ? { tags } : {}),
});

const formatTransportError = (error) =>
  error?.response?.body?.message
  || error?.response?.body?.errors?.[0]?.message
  || error?.message
  || "Unknown error";

const postBrevoEmail = async (apiKey, message) => {
  const replyEmail = parseEmailAddress(message.replyTo);
  const payload = {
    sender: message.from,
    to: normalizeRecipients(message.to),
    ...(replyEmail ? { replyTo: { email: replyEmail } } : {}),
    subject: message.subject,
    htmlContent: message.html,
    ...(message.headers ? { headers: message.headers } : {}),
    ...(message.tags ? { tags: message.tags } : {}),
  };

  const timeoutMs = getBrevoTimeoutMs();
  let response;
  try {
    response = await fetch(BREVO_API_URL, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "api-key": apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      const timeoutErr = new Error(`Brevo request timed out after ${timeoutMs}ms`);
      timeoutErr.name = err.name;
      timeoutErr.code = "ETIMEDOUT";
      throw timeoutErr;
    }
    throw err;
  }

  const responseText = await response.text();
  let responseData = null;
  try {
    responseData = responseText ? JSON.parse(responseText) : null;
  } catch {
    responseData = null;
  }

  if (!response.ok) {
    const error = new Error(
      responseData?.message || responseData?.code || `Brevo API error (${response.status})`,
    );
    error.code = response.status;
    error.retryAfterMs = parseRetryAfterMs(response);
    error.response = { status: response.status, body: responseData || responseText };
    throw error;
  }

  return responseData;
};

const sendWithBrevo = async (
  message,
  { fromName, maxRetries = 2, onFallbackSender } = {},
) => {
  const apiKey = getBrevoApiKey();
  if (!apiKey) {
    throw new Error("BREVO_API_KEY is not configured");
  }

  const executeWithRetries = async (msg) => {
    const totalAttempts = Math.max(1, maxRetries + 1);
    let lastError;
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        return await postBrevoEmail(apiKey, msg);
      } catch (err) {
        lastError = err;
        const canRetry = attempt < totalAttempts - 1 && isRetryableBrevoError(err);
        if (!canRetry) {
          throw err;
        }
        const backoffMs = err.retryAfterMs || (attempt === 0 ? 1000 : attempt === 1 ? 2500 : 5000);
        await sleep(backoffMs);
      }
    }
    throw lastError;
  };

  try {
    return await executeWithRetries(message);
  } catch (error) {
    const requestedEmail = message.from?.email;
    const defaultFrom = getDefaultSenderString();
    const verifiedEnvEmail = defaultFrom ? parseEmailAddress(defaultFrom) : "";

    if (
      (error?.code === 400 || error?.code === 403)
      && verifiedEnvEmail
      && requestedEmail
      && requestedEmail.toLowerCase() !== verifiedEnvEmail.toLowerCase()
    ) {
      onFallbackSender?.(verifiedEnvEmail);
      return executeWithRetries({
        ...message,
        from: getSender(fromName),
        replyTo: message.replyTo || requestedEmail,
      });
    }

    throw error;
  }
};

const sendWithSmtp = async (message) => {
  if (!hasSmtpConfig()) {
    throw new Error("SMTP_HOST/SMTP_PORT or MAIL_HOST/MAIL_PORT are not configured");
  }

  return getSmtpTransporter().sendMail({
    ...message,
    from: toSmtpFrom(message.from),
  });
};

export const sendEmail = async ({
  to,
  subject,
  html,
  from,
  fromName,
  replyTo,
  headers,
  tags,
  allowSmtpFallback = true,
  maxRetries = 2,
  onFallbackSender,
}) => {
  if (!from && !getDefaultSenderString()) {
    throw new Error("MAIL_FROM or BREVO_FROM_EMAIL is not configured");
  }

  const message = getMailMessage({ to, subject, html, from, fromName, replyTo, headers, tags });
  const smtpFallbackEnabled =
    allowSmtpFallback
    && process.env.SMTP_FALLBACK_ENABLED !== "false"
    && hasSmtpConfig();

  try {
    return await sendWithBrevo(message, { fromName, maxRetries, onFallbackSender });
  } catch (brevoError) {
    const brevoDetail = formatTransportError(brevoError);
    console.error("❌ Brevo error:", brevoError.response?.body || brevoError.message);

    if (!smtpFallbackEnabled) {
      const error = new Error(`Email delivery failed — Brevo: ${brevoDetail}`);
      error.statusCode = 502;
      error.code = brevoError.code;
      throw error;
    }

    try {
      return await sendWithSmtp(message);
    } catch (smtpError) {
      const smtpDetail = formatTransportError(smtpError);
      console.error("❌ SMTP fallback error:", smtpError.response?.body || smtpError.message);
      const combinedError = new Error(
        `Email delivery failed — Brevo: ${brevoDetail}; SMTP: ${smtpDetail}`,
      );
      combinedError.statusCode = 502;
      combinedError.code = smtpError.code || brevoError.code;
      throw combinedError;
    }
  }
};

export const fetchBrevoEvents = async ({
  startDate,
  endDate,
  messageId,
  tag,
  email,
  limit = 1000,
  offset = 0,
  sort = "desc",
} = {}) => {
  const apiKey = getBrevoApiKey();
  if (!apiKey) {
    const error = new Error("BREVO_API_KEY is not configured");
    error.statusCode = 500;
    throw error;
  }

  const params = new URLSearchParams();
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  params.set("sort", sort);
  if (startDate) params.set("startDate", startDate);
  if (endDate) params.set("endDate", endDate);
  if (messageId) params.set("messageId", messageId);
  if (tag) params.set("tags", tag);
  if (email) params.set("email", email);

  const response = await fetch(`${BREVO_EVENTS_API_URL}?${params.toString()}`, {
    method: "GET",
    headers: {
      accept: "application/json",
      "api-key": apiKey,
    },
    signal: AbortSignal.timeout(15000),
  });

  const responseText = await response.text();
  let responseData = null;
  try {
    responseData = responseText ? JSON.parse(responseText) : null;
  } catch {
    responseData = null;
  }

  if (!response.ok) {
    const error = new Error(
      responseData?.message || responseData?.code || `Brevo events API error (${response.status})`,
    );
    error.statusCode = response.status === 401 || response.status === 403 ? 502 : response.status;
    error.response = { status: response.status, body: responseData || responseText };
    throw error;
  }

  return Array.isArray(responseData?.events) ? responseData.events : [];
};

export const fetchBrevoAccount = async () => {
  const apiKey = getBrevoApiKey();
  if (!apiKey) {
    const error = new Error("BREVO_API_KEY is not configured");
    error.statusCode = 500;
    throw error;
  }

  const response = await fetch(BREVO_ACCOUNT_API_URL, {
    method: "GET",
    headers: {
      accept: "application/json",
      "api-key": apiKey,
    },
    signal: AbortSignal.timeout(10000),
  });

  const responseText = await response.text();
  let responseData = null;
  try {
    responseData = responseText ? JSON.parse(responseText) : null;
  } catch {
    responseData = null;
  }

  if (!response.ok) {
    const error = new Error(
      responseData?.message || responseData?.code || `Brevo account API error (${response.status})`,
    );
    error.statusCode = response.status;
    error.response = { status: response.status, body: responseData || responseText };
    throw error;
  }

  return responseData;
};

export const fetchBrevoDailyReport = async (dateIso) => {
  const apiKey = getBrevoApiKey();
  if (!apiKey) {
    const error = new Error("BREVO_API_KEY is not configured");
    error.statusCode = 500;
    throw error;
  }

  const day = dateIso || new Date().toISOString().slice(0, 10);
  const params = new URLSearchParams({ startDate: day, endDate: day });

  const response = await fetch(`${BREVO_REPORTS_API_URL}?${params.toString()}`, {
    method: "GET",
    headers: {
      accept: "application/json",
      "api-key": apiKey,
    },
    signal: AbortSignal.timeout(10000),
  });

  const responseText = await response.text();
  let responseData = null;
  try {
    responseData = responseText ? JSON.parse(responseText) : null;
  } catch {
    responseData = null;
  }

  if (!response.ok) {
    const error = new Error(
      responseData?.message || responseData?.code || `Brevo reports API error (${response.status})`,
    );
    error.statusCode = response.status;
    error.response = { status: response.status, body: responseData || responseText };
    throw error;
  }

  const reports = Array.isArray(responseData?.reports) ? responseData.reports : [];
  return reports.find((item) => item?.date === day) || reports[0] || null;
};
