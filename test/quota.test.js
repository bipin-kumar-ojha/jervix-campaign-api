import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import jwt from "jsonwebtoken";

process.env.NODE_ENV ||= "test";
process.env.PORT ||= "0";
process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/jervix_campaign_test";
process.env.JWT_SECRET ||= "test-jwt-secret";
process.env.JWT_EXPIRES_IN ||= "15m";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret";
process.env.JWT_REFRESH_EXPIRES_IN ||= "7d";
process.env.BREVO_API_KEY ||= "xkeysib-test-key";
process.env.MAIL_FROM ||= "Jervix <info@jervix.com>";

const { default: app } = await import("../src/app.js");
const { env } = await import("../src/config/env.js");
const { User } = await import("../src/models/user.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");
const { CampaignLead } = await import("../src/models/campaignLead.model.js");
const { EmailCampaign } = await import("../src/models/emailCampaign.model.js");
const { selectBrevoEmailPlan } = await import("../src/controllers/campaign.controller.js");

AuditLog.create = async () => ({});

const signAccessToken = (userId, tv = 0) =>
  jwt.sign(
    { sub: userId, tv, type: "access" },
    env.jwtSecret,
    {
      expiresIn: "15m",
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      algorithm: "HS256",
    },
  );

const invokeApp = ({ method = "GET", url = "/", headers = {}, body } = {}) =>
  new Promise((resolve, reject) => {
    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = "127.0.0.1";
    const resSocket = new PassThrough();

    const payload = body !== undefined ? JSON.stringify(body) : "";
    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
      ...Object.fromEntries(
        Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
      ),
      ...(payload
        ? {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(payload)),
          }
        : {}),
    };

    const res = new http.ServerResponse(req);
    const chunks = [];
    resSocket.on("data", (chunk) => chunks.push(chunk));
    res.assignSocket(resSocket);

    res.on("finish", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const headerSplit = raw.indexOf("\r\n\r\n");
      const bodyText = headerSplit >= 0 ? raw.slice(headerSplit + 4) : raw;
      let json = null;
      try {
        json = bodyText ? JSON.parse(bodyText) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, headers: res.getHeaders(), json });
    });

    res.on("error", reject);
    app(req, res, reject);
    setImmediate(() => {
      if (payload) req.push(Buffer.from(payload));
      req.push(null);
    });
  });

const superAdminUser = {
  _id: "6b213e1ff1f5b2027d9bcc01",
  name: "Jervix Super Admin",
  email: "info@jervix.com",
  companyName: "Jervix Technologies",
  role: "admin",
  isSuperAdmin: true,
  approvalStatus: "approved",
  createdAt: new Date(),
  tokenVersion: 0,
};

const sampleUser = {
  _id: "6b213e1ff1f5b2027d9bcc19",
  name: "Rohan Verma",
  email: "rohan@finscalelabs.in",
  companyName: "FinScale Labs",
  role: "owner",
  isSuperAdmin: false,
  approvalStatus: "approved",
  plan: "pro_499",
  subscriptionStatus: "active",
  planStartedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
  planValidTill: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  createdAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000),
  tokenVersion: 0,
};

const mockAuth = (userRecord = superAdminUser) => {
  const original = User.findOne;
  User.findOne = () => ({
    select() { return this; },
    async lean() { return userRecord; },
  });
  return () => { User.findOne = original; };
};

test("selectBrevoEmailPlan prefers sendLimit entry then free/payAsYouGo email plan", () => {
  assert.equal(
    selectBrevoEmailPlan([
      { type: "sms", creditsType: "sendLimit", credits: 50 },
    ])?.credits,
    50,
  );
  assert.equal(
    selectBrevoEmailPlan([
      { type: "free", creditsType: "sendLimit", credits: 243 },
      { type: "payAsYouGo", creditsType: "credits", credits: 1000 },
    ])?.credits,
    243,
  );
  assert.equal(
    selectBrevoEmailPlan([
      { type: "sms", creditsType: "sms", credits: 100 },
      { type: "payAsYouGo", creditsType: "credits", credits: 500 },
    ])?.type,
    "payAsYouGo",
  );
  assert.equal(selectBrevoEmailPlan([]), null);
});

test("GET /api/v1/campaigns/quota requires authentication (401)", async () => {
  const res = await invokeApp({ method: "GET", url: "/api/v1/campaigns/quota" });
  assert.equal(res.status, 401);
});

test("GET /api/v1/campaigns/quota reads live Brevo account + daily report", async () => {
  const restoreAuth = mockAuth();
  const originalFetch = globalThis.fetch;
  const prevLimit = process.env.BREVO_DAILY_LIMIT;
  const prevKey = process.env.BREVO_API_KEY;
  process.env.BREVO_DAILY_LIMIT = "300";
  process.env.BREVO_API_KEY = "xkeysib-test-key";

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/v3/account")) {
      return new Response(
        JSON.stringify({
          plan: [{ type: "free", creditsType: "sendLimit", credits: 243 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (u.includes("/v3/smtp/statistics/reports")) {
      const todayIso = new Date().toISOString().slice(0, 10);
      return new Response(
        JSON.stringify({ reports: [{ date: todayIso, requests: 57 }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  try {
    const token = signAccessToken(superAdminUser._id, 0);
    const res = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/quota",
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.equal(res.json?.dailyLimit, 300);
    assert.equal(res.json?.usedToday, 57);
    assert.equal(res.json?.remainingToday, 243);
    assert.equal(res.json?.source, "brevo");
    assert.equal(res.json?.planType, "free");
    assert.equal(res.json?.isWarmup, false);
    assert.ok(res.json?.updatedAt);
  } finally {
    restoreAuth();
    globalThis.fetch = originalFetch;
    if (prevLimit === undefined) delete process.env.BREVO_DAILY_LIMIT;
    else process.env.BREVO_DAILY_LIMIT = prevLimit;
    if (prevKey === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = prevKey;
  }
});

test("GET /api/v1/campaigns/quota computes usedToday when reports API fails and uses reports when account API returns 403", async () => {
  const restoreAuth = mockAuth();
  const originalFetch = globalThis.fetch;
  const prevLimit = process.env.BREVO_DAILY_LIMIT;
  const prevKey = process.env.BREVO_API_KEY;
  process.env.BREVO_DAILY_LIMIT = "400";
  process.env.BREVO_API_KEY = "xkeysib-test-key";

  try {
    const token = signAccessToken(superAdminUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    // Case 1: Account OK, Reports fails -> usedToday = max(0, dailyLimit - remainingToday)
    globalThis.fetch = async (url) => {
      if (String(url).includes("/v3/account")) {
        return new Response(
          JSON.stringify({ plan: [{ type: "payAsYouGo", creditsType: "sendLimit", credits: 320 }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ message: "Unavailable" }), { status: 500 });
    };

    const res1 = await invokeApp({ method: "GET", url: "/api/v1/campaigns/quota", headers });
    assert.equal(res1.status, 200);
    assert.equal(res1.json?.dailyLimit, 400);
    assert.equal(res1.json?.remainingToday, 320);
    assert.equal(res1.json?.usedToday, 80);
    assert.equal(res1.json?.source, "brevo");
    assert.equal(res1.json?.planType, "payAsYouGo");

    // Case 2: Account 403, Reports 200 -> live usedToday from reports
    globalThis.fetch = async (url) => {
      if (String(url).includes("/v3/account")) {
        return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });
      }
      const todayIso = new Date().toISOString().slice(0, 10);
      return new Response(
        JSON.stringify({ reports: [{ date: todayIso, requests: 187 }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const res2 = await invokeApp({ method: "GET", url: "/api/v1/campaigns/quota", headers });
    assert.equal(res2.status, 200);
    assert.equal(res2.json?.dailyLimit, 400);
    assert.equal(res2.json?.usedToday, 187);
    assert.equal(res2.json?.remainingToday, 213);
    assert.equal(res2.json?.source, "brevo");
  } finally {
    restoreAuth();
    globalThis.fetch = originalFetch;
    if (prevLimit === undefined) delete process.env.BREVO_DAILY_LIMIT;
    else process.env.BREVO_DAILY_LIMIT = prevLimit;
    if (prevKey === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = prevKey;
  }
});

test("GET /api/v1/campaigns/quota falls back to MongoDB today sent counts when Brevo APIs fail", async () => {
  const restoreAuth = mockAuth();
  const originalFetch = globalThis.fetch;
  const originalFind = EmailCampaign.find;
  const prevLimit = process.env.BREVO_DAILY_LIMIT;
  const prevKey = process.env.BREVO_API_KEY;
  process.env.BREVO_DAILY_LIMIT = "300";
  process.env.BREVO_API_KEY = "xkeysib-test-key";

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });

  let capturedFilter = null;
  EmailCampaign.find = (filter) => {
    capturedFilter = filter;
    return {
      select() { return this; },
      async lean() {
        return [
          {
            recipients: [
              { status: "Delivered" },
              { status: "Bounced" }, // still consumed daily credit
              { status: "Skipped" }, // excluded
              { status: "Queued" }, // excluded
            ],
          },
          {
            sent: 10,
            failed: 2,
            recipients: [],
          },
        ];
      },
    };
  };

  try {
    const token = signAccessToken(superAdminUser._id, 0);
    const res = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/quota",
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.equal(capturedFilter?.ownerId, superAdminUser._id);
    assert.ok(capturedFilter?.sentAt?.$gte instanceof Date);
    assert.ok(capturedFilter?.sentAt?.$lt instanceof Date);
    assert.equal(res.json?.dailyLimit, 300);
    assert.equal(res.json?.usedToday, 14);
    assert.equal(res.json?.remainingToday, 286);
    assert.equal(res.json?.source, "history");
    assert.ok(res.json?.updatedAt);
  } finally {
    restoreAuth();
    globalThis.fetch = originalFetch;
    EmailCampaign.find = originalFind;
    if (prevLimit === undefined) delete process.env.BREVO_DAILY_LIMIT;
    else process.env.BREVO_DAILY_LIMIT = prevLimit;
    if (prevKey === undefined) delete process.env.BREVO_API_KEY;
    else process.env.BREVO_API_KEY = prevKey;
  }
});

test("Non-superadmin users never see global Brevo quota; new users get 20/day warm-up cap for first 2 days", async () => {
  const originalFetch = globalThis.fetch;
  const originalCampaignFind = EmailCampaign.find;
  const originalCampaignCreate = EmailCampaign.create;
  const originalCampaignUpdate = EmailCampaign.findByIdAndUpdate;
  const originalLeadFind = CampaignLead.find;

  let brevoAccountCalled = false;
  let brevoSendCalls = 0;
  let campaignCreateCalls = 0;

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/v3/account") || u.includes("/v3/smtp/statistics/reports")) {
      brevoAccountCalled = true;
      throw new Error("Non-superadmin must not call Brevo account/report API");
    }
    brevoSendCalls += 1;
    return new Response(JSON.stringify({ messageId: "<ok>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  CampaignLead.find = () => ({
    select() { return this; },
    async lean() { return []; },
  });
  EmailCampaign.find = () => ({
    select() { return this; },
    async lean() {
      return [{ sent: 15, failed: 0, recipients: [] }];
    },
  });
  let createdPayload = null;
  EmailCampaign.create = async (payload) => {
    campaignCreateCalls += 1;
    createdPayload = payload;
    return { _id: "665200000000000000000601", ...payload };
  };
  EmailCampaign.findByIdAndUpdate = async (id, update) => ({
    _id: id,
    ...createdPayload,
    ...update,
  });

  // 1. Post-warmup regular user: sees workspace usage only, never calls Brevo
  const restoreOld = mockAuth(sampleUser);
  try {
    const oldToken = signAccessToken(sampleUser._id, 0);
    const oldQuota = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/quota",
      headers: { Authorization: `Bearer ${oldToken}` },
    });
    assert.equal(oldQuota.status, 200);
    assert.equal(brevoAccountCalled, false);
    assert.equal(oldQuota.json?.source, "workspace");
    assert.equal(oldQuota.json?.isWarmup, false);
    assert.equal(oldQuota.json?.dailyLimit, 300);
    assert.equal(oldQuota.json?.usedToday, 15);
    assert.equal(oldQuota.json?.remainingToday, 285);
    assert.equal("planType" in oldQuota.json, false);
  } finally {
    restoreOld();
  }

  // 2. User registered 30 days ago, but made FIRST PAYMENT 2 hours ago -> 20/day limit applies
  const newUser = {
    ...sampleUser,
    _id: "6b213e1ff1f5b2027d9bcc99",
    email: "newuser@acme.com",
    createdAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
    planStartedAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
  };
  const restoreNew = mockAuth(newUser);
  try {
    const newToken = signAccessToken(newUser._id, 0);
    const headers = { Authorization: `Bearer ${newToken}` };

    const newQuota = await invokeApp({ method: "GET", url: "/api/v1/campaigns/quota", headers });
    assert.equal(newQuota.status, 200);
    assert.equal(brevoAccountCalled, false);
    assert.equal(newQuota.json?.source, "warmup");
    assert.equal(newQuota.json?.isWarmup, true);
    assert.equal(newQuota.json?.dailyLimit, 20);
    assert.equal(newQuota.json?.usedToday, 15);
    assert.equal(newQuota.json?.remainingToday, 5);
    assert.ok(newQuota.json?.warmupEndsAt);

    // Trying to send 10 more (total 25 > 20) must be blocked with 429
    const tenRecipients = Array.from({ length: 10 }, (_, i) => ({
      name: `U${i}`,
      email: `u${i}@example.com`,
      businessName: "Co",
    }));
    const blockedRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/send",
      headers,
      body: {
        campaignTitle: "Too Many",
        subject: "Hi",
        htmlContent: "<p>Hi</p>",
        recipients: tenRecipients,
      },
    });
    assert.equal(blockedRes.status, 429);
    assert.equal(blockedRes.json?.code, "DAILY_LIMIT_EXCEEDED");
    assert.match(blockedRes.json?.message || "", /5 more email/i);
    assert.equal(campaignCreateCalls, 0);
    assert.equal(brevoSendCalls, 0);

    // Sending exactly 5 more (15 + 5 = 20) must succeed
    const fiveRecipients = tenRecipients.slice(0, 5);
    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/send",
      headers,
      body: {
        campaignTitle: "Fits Limit",
        subject: "Hi",
        htmlContent: "<p>Hi</p>",
        recipients: fiveRecipients,
      },
    });
    assert.equal(okRes.status, 201);
    assert.equal(campaignCreateCalls, 1);
    assert.equal(brevoSendCalls, 5);
  } finally {
    restoreNew();
  }

  // 3. Superadmin bypasses warm-up limit even with brand-new createdAt
  const restoreSuper = mockAuth(superAdminUser);
  try {
    const superToken = signAccessToken(superAdminUser._id, 0);
    const tenRecipients = Array.from({ length: 10 }, (_, i) => ({
      name: `S${i}`,
      email: `s${i}@example.com`,
      businessName: "Co",
    }));
    const superRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/send",
      headers: { Authorization: `Bearer ${superToken}` },
      body: {
        campaignTitle: "SuperAdmin Unlimited",
        subject: "Hi",
        htmlContent: "<p>Hi</p>",
        recipients: tenRecipients,
      },
    });
    assert.equal(superRes.status, 201);
    assert.equal(brevoSendCalls, 15);
  } finally {
    restoreSuper();
    globalThis.fetch = originalFetch;
    EmailCampaign.find = originalCampaignFind;
    EmailCampaign.create = originalCampaignCreate;
    EmailCampaign.findByIdAndUpdate = originalCampaignUpdate;
    CampaignLead.find = originalLeadFind;
  }
});
