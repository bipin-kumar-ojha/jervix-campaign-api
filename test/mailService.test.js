import assert from "node:assert/strict";
import test from "node:test";

const { sendEmail, isRetryableBrevoError } = await import("../src/services/mail.service.js");

test("isRetryableBrevoError classifies transient failures vs permanent 4xx errors", () => {
  assert.equal(isRetryableBrevoError({ code: 429 }), true);
  assert.equal(isRetryableBrevoError({ code: 500 }), true);
  assert.equal(isRetryableBrevoError({ code: 503 }), true);
  assert.equal(isRetryableBrevoError({ name: "TimeoutError" }), true);
  assert.equal(isRetryableBrevoError({ name: "AbortError" }), true);
  assert.equal(isRetryableBrevoError({ cause: { code: "ECONNRESET" } }), true);
  assert.equal(isRetryableBrevoError({ message: "Brevo request timed out after 10000ms" }), true);

  assert.equal(isRetryableBrevoError({ code: 400 }), false);
  assert.equal(isRetryableBrevoError({ code: 401 }), false);
  assert.equal(isRetryableBrevoError({ code: 403 }), false);
  assert.equal(isRetryableBrevoError(null), false);
});

test("sendEmail retries Brevo 429 and timeout errors and succeeds on retry", async () => {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.BREVO_API_KEY;
  const prevFrom = process.env.BREVO_FROM_EMAIL;
  process.env.BREVO_API_KEY = "xkeysib-test";
  process.env.BREVO_FROM_EMAIL = "info@jervix.com";

  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    if (attempts === 1) {
      return new Response(JSON.stringify({ message: "Too many requests" }), {
        status: 429,
        headers: {
          "content-type": "application/json",
          "retry-after": "0.01",
        },
      });
    }
    if (attempts === 2) {
      const err = new Error("aborted");
      err.name = "TimeoutError";
      throw err;
    }
    return new Response(JSON.stringify({ messageId: "<retry-ok>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const res = await sendEmail({
      to: "user@example.com",
      subject: "Hello",
      html: "<p>Hi</p>",
      allowSmtpFallback: false,
      maxRetries: 2,
    });
    assert.equal(res.messageId, "<retry-ok>");
    assert.equal(attempts, 3);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey !== undefined) process.env.BREVO_API_KEY = prevKey;
    else delete process.env.BREVO_API_KEY;
    if (prevFrom !== undefined) process.env.BREVO_FROM_EMAIL = prevFrom;
    else delete process.env.BREVO_FROM_EMAIL;
  }
});

test("sendEmail skips SMTP fallback when allowSmtpFallback is false and caches sender fallback callback", async () => {
  const originalFetch = globalThis.fetch;
  const prevKey = process.env.BREVO_API_KEY;
  const prevFrom = process.env.BREVO_FROM_EMAIL;
  const prevHost = process.env.MAIL_HOST;
  const prevPort = process.env.MAIL_PORT;

  process.env.BREVO_API_KEY = "xkeysib-test";
  process.env.BREVO_FROM_EMAIL = "info@jervix.com";
  process.env.MAIL_HOST = "127.0.0.1";
  process.env.MAIL_PORT = "587";

  const seenSenders = [];
  let fallbackTriggered = 0;

  globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    seenSenders.push(payload.sender.email);
    if (payload.sender.email === "unverified@other.com") {
      return new Response(JSON.stringify({ message: "Sender not verified" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    if (payload.to[0].email === "hardfail@example.com") {
      return new Response(JSON.stringify({ message: "Invalid recipient" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ messageId: "<fallback-ok>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const ok = await sendEmail({
      to: "ok@example.com",
      from: { email: "unverified@other.com", name: "Other" },
      subject: "Hi",
      html: "<p>Hi</p>",
      allowSmtpFallback: false,
      onFallbackSender: () => {
        fallbackTriggered += 1;
      },
    });
    assert.equal(ok.messageId, "<fallback-ok>");
    assert.equal(fallbackTriggered, 1);
    assert.deepEqual(seenSenders, ["unverified@other.com", "info@jervix.com"]);

    seenSenders.length = 0;
    await assert.rejects(
      () =>
        sendEmail({
          to: "hardfail@example.com",
          subject: "Hi",
          html: "<p>Hi</p>",
          allowSmtpFallback: false,
          maxRetries: 2,
        }),
      /Email delivery failed — Brevo: Invalid recipient/,
    );
    // Permanent 400 must fail fast with 1 attempt and zero SMTP fallback wait
    assert.equal(seenSenders.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (prevKey !== undefined) process.env.BREVO_API_KEY = prevKey;
    else delete process.env.BREVO_API_KEY;
    if (prevFrom !== undefined) process.env.BREVO_FROM_EMAIL = prevFrom;
    else delete process.env.BREVO_FROM_EMAIL;
    if (prevHost !== undefined) process.env.MAIL_HOST = prevHost;
    else delete process.env.MAIL_HOST;
    if (prevPort !== undefined) process.env.MAIL_PORT = prevPort;
    else delete process.env.MAIL_PORT;
  }
});
