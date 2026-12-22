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
const {
  applyEventsToCampaign,
  buildSafeBrevoDateRange,
  normalizeBrevoEvent,
  recalculateCampaignCounters,
} = await import("../src/services/brevoEvents.service.js");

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

const sampleUser = {
  _id: "6b213e1ff1f5b2027d9bcc19",
  name: "Rohan Verma",
  email: "rohan@finscalelabs.in",
  companyName: "FinScale Labs",
  role: "owner",
  approvalStatus: "approved",
  tokenVersion: 0,
};

test("normalizeBrevoEvent maps Brevo REST and webhook event names to accurate statuses", () => {
  assert.equal(normalizeBrevoEvent({ event: "hardBounces", reason: "No such user" }).status, "Bounced");
  assert.match(normalizeBrevoEvent({ event: "hard_bounce", reason: "550" }).detail, /Hard bounce: 550/);
  assert.equal(normalizeBrevoEvent({ event: "softBounces" }).detail, "Soft bounce");
  assert.equal(normalizeBrevoEvent({ event: "firstOpening" }).detail, "First opening");
  assert.equal(normalizeBrevoEvent({ event: "unique_opened" }).status, "Opened");
  assert.equal(normalizeBrevoEvent({ event: "clicks", link: "https://jervix.com" }).status, "Clicked");
  assert.equal(normalizeBrevoEvent({ event: "delivered" }).status, "Delivered");
  assert.equal(normalizeBrevoEvent({ event: "loadedByProxy" }).status, "Delivered");
  assert.equal(normalizeBrevoEvent({ event: "loadedByProxy" }).detail, "Delivered (loaded by proxy)");
  assert.equal(normalizeBrevoEvent({ event: "requests" }).status, "Sent");
  assert.equal(normalizeBrevoEvent({ event: "blocked" }).status, "Blocked");
  assert.equal(normalizeBrevoEvent({ event: "invalid" }).detail, "Invalid email");
  assert.equal(normalizeBrevoEvent({ event: "deferred" }).status, "Deferred");
  assert.equal(normalizeBrevoEvent({ event: "spam" }).status, "Spam");
  assert.equal(normalizeBrevoEvent({ event: "unsubscribed" }).status, "Unsubscribed");

  const todayIso = new Date().toISOString().slice(0, 10);
  const range = buildSafeBrevoDateRange("2026-12-20T10:00:00.000Z");
  assert.equal(range.endDate, todayIso);
  assert.ok(range.startDate <= range.endDate);
  const futureRange = buildSafeBrevoDateRange(Date.now() + 5 * 24 * 60 * 60 * 1000);
  assert.equal(futureRange.endDate, todayIso);
  assert.equal(futureRange.startDate, todayIso);
});

test("applyEventsToCampaign enforces precedence, retains timestamps, skips Skipped, and matches legacy emails", () => {
  const campaign = {
    _id: "665200000000000000000201",
    sentAt: "2026-12-20T10:00:00.000Z",
    recipients: [
      { email: "bounce@acme.com", status: "Sent", detail: "Accepted by Brevo", messageId: "<m1>" },
      { email: "click@acme.com", status: "Sent", detail: "Accepted by Brevo", messageId: "<m2>" },
      { email: "legacy@acme.com", status: "Sent", detail: "Accepted by Brevo", messageId: "" },
      { email: "skip@acme.com", status: "Skipped", detail: "Skipped: recipient unsubscribed" },
    ],
  };

  const events = [
    { email: "bounce@acme.com", messageId: "<m1>", event: "hardBounces", reason: "550 unknown", date: "2026-12-20T10:05:00Z" },
    { email: "bounce@acme.com", messageId: "<m1>", event: "delivered", date: "2026-12-20T10:06:00Z" },
    { email: "click@acme.com", messageId: "<m2>", event: "clicked", link: "https://jervix.com", date: "2026-12-20T10:15:00Z" },
    { email: "click@acme.com", messageId: "<m2>", event: "delivered", date: "2026-12-20T10:02:00Z" },
    { email: "legacy@acme.com", event: "firstOpening", date: "2026-12-20T10:20:00Z" },
    { email: "legacy@acme.com", event: "delivered", date: "2026-12-19T00:00:00Z" }, // before sentAt, ignored
    { email: "skip@acme.com", event: "delivered", date: "2026-12-20T10:10:00Z" }, // skipped, ignored
  ];

  const { recipients, counters } = applyEventsToCampaign(campaign, events);
  assert.equal(recipients[0].status, "Bounced");
  assert.match(recipients[0].detail, /Hard bounce/);
  assert.equal(recipients[1].status, "Clicked");
  assert.ok(recipients[1].deliveredAt);
  assert.ok(recipients[1].openedAt);
  assert.ok(recipients[1].clickedAt);
  assert.equal(recipients[2].status, "Opened");
  assert.equal(recipients[2].detail, "First opening");
  assert.equal(recipients[3].status, "Skipped");

  assert.deepEqual(recalculateCampaignCounters(recipients), counters);
  assert.equal(counters.total, 4);
  assert.equal(counters.delivered, 2);
  assert.equal(counters.opened, 2);
  assert.equal(counters.clicked, 1);
  assert.equal(counters.bounced, 1);
  assert.equal(counters.failed, 1);
  assert.equal(counters.skipped, 1);
  assert.equal(counters.sent, 2);

  // Legacy subject matching prevents cross-campaign event leakage & fixes stale "Delivered" detail
  const salonCampaign = {
    _id: "6b2a6e4ecbc622c6a6a4e199",
    subject: "Free first page website design for {{business_name}} (Till 31st Dec)",
    sentAt: "2026-12-22T12:34:23.564Z",
    recipients: [
      {
        name: "Amrit Singh",
        email: "style@dopulencesalon.com",
        businessName: "D'opulence Privy",
        status: "Sent",
        detail: "Delivered",
      },
      {
        name: "Bipin Kumar",
        email: "bipinkumarojha123@gmail.com",
        businessName: "Jervix Technologies",
        status: "Sent",
        detail: "Delivered",
      },
    ],
  };

  const salonResult = applyEventsToCampaign(salonCampaign, [
    {
      email: "style@dopulencesalon.com",
      event: "requests",
      subject: "Free first page website design for D'opulence Privy (Till 31st Dec)",
      date: "2026-12-22T12:34:23.594Z",
    },
    {
      email: "bipinkumarojha123@gmail.com",
      event: "opened",
      subject: "A completely different campaign subject",
      date: "2026-12-22T12:40:00.000Z",
    },
    {
      email: "bipinkumarojha123@gmail.com",
      event: "requests",
      subject: "Free first page website design for Jervix Technologies (Till 31st Dec)",
      date: "2026-12-22T12:35:00.000Z",
    },
  ]);

  assert.equal(salonResult.recipients[0].status, "Sent");
  assert.equal(salonResult.recipients[0].detail, "Sent"); // fixed stale "Delivered"
  assert.equal(salonResult.recipients[1].status, "Sent"); // did NOT leak open from other campaign
  assert.equal(salonResult.recipients[1].detail, "Sent");
});

test("POST /api/v1/campaigns/history/:id/sync fetches Brevo events and updates statuses", async () => {
  const originals = {
    userFindOne: User.findOne,
    campaignFindOne: EmailCampaign.findOne,
    campaignUpdate: EmailCampaign.findByIdAndUpdate,
    fetch: globalThis.fetch,
  };

  User.findOne = () => ({ select() { return this; }, async lean() { return sampleUser; } });
  const campaignDoc = {
    _id: "665200000000000000000201",
    ownerId: sampleUser._id,
    campaignTitle: "Dec Promo",
    sentAt: "2026-12-20T10:00:00.000Z",
    recipients: [
      { email: "a@acme.com", status: "Sent", detail: "Accepted by Brevo", messageId: "<msg-a>" },
      { email: "b@acme.com", status: "Sent", detail: "Accepted by Brevo", messageId: "<msg-b>" },
    ],
  };
  EmailCampaign.findOne = async () => campaignDoc;
  EmailCampaign.findByIdAndUpdate = async (id, update) => ({
    ...campaignDoc,
    ...update.$set,
  });

  const fetchedUrls = [];
  globalThis.fetch = async (url) => {
    fetchedUrls.push(String(url));
    return new Response(
      JSON.stringify({
        events: [
          { email: "a@acme.com", messageId: "<msg-a>", event: "hardBounces", reason: "Mailbox missing", date: "2026-12-20T10:05:00Z" },
          { email: "b@acme.com", messageId: "<msg-b>", event: "opened", date: "2026-12-20T10:08:00Z" },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/history/665200000000000000000201/sync",
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.match(fetchedUrls[0], /api\.brevo\.com\/v3\/smtp\/statistics\/events/);
    const parsedUrl = new URL(fetchedUrls[0]);
    const todayIso = new Date().toISOString().slice(0, 10);
    assert.ok((parsedUrl.searchParams.get("endDate") || "") <= todayIso);
    assert.equal(res.json?.data?.bounced, 1);
    assert.equal(res.json?.data?.failed, 1);
    assert.equal(res.json?.data?.opened, 1);
    assert.equal(res.json?.data?.delivered, 1);
    assert.equal(res.json?.data?.recipients?.[0]?.status, "Bounced");
    assert.equal(res.json?.data?.recipients?.[1]?.status, "Opened");
  } finally {
    User.findOne = originals.userFindOne;
    EmailCampaign.findOne = originals.campaignFindOne;
    EmailCampaign.findByIdAndUpdate = originals.campaignUpdate;
    globalThis.fetch = originals.fetch;
  }
});

test("POST /api/v1/campaigns/webhooks/brevo verifies optional secret, updates recipient, and syncs unsubscribes", async () => {
  const originals = {
    findOne: EmailCampaign.findOne,
    findByIdAndUpdate: EmailCampaign.findByIdAndUpdate,
    leadUpsert: CampaignLead.findOneAndUpdate,
    secret: process.env.BREVO_WEBHOOK_SECRET,
  };

  process.env.BREVO_WEBHOOK_SECRET = "my-webhook-secret";

  const campaignDoc = {
    _id: "665200000000000000000201",
    ownerId: sampleUser._id,
    sentAt: "2026-12-20T10:00:00.000Z",
    recipients: [
      { email: "optout@acme.com", status: "Delivered", detail: "Delivered", messageId: "<msg-opt>" },
    ],
  };

  let updatedPayload = null;
  let unsubUpsert = null;

  EmailCampaign.findOne = async () => campaignDoc;
  EmailCampaign.findByIdAndUpdate = async (id, update) => {
    updatedPayload = update.$set;
    return { ...campaignDoc, ...update.$set };
  };
  CampaignLead.findOneAndUpdate = async (filter, update, options) => {
    unsubUpsert = { filter, update, options };
    return { _id: "665200000000000000000999" };
  };

  try {
    const unauthorizedRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/webhooks/brevo",
      body: { event: "unsubscribed", email: "optout@acme.com", "message-id": "<msg-opt>" },
    });
    assert.equal(unauthorizedRes.status, 401);

    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/webhooks/brevo",
      headers: { "x-brevo-webhook-secret": "my-webhook-secret" },
      body: { event: "unsubscribed", email: "optout@acme.com", "message-id": "<msg-opt>" },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json?.matched, 1);
    assert.equal(okRes.json?.updated, 1);
    assert.equal(updatedPayload?.unsubscribed, 1);
    assert.equal(updatedPayload?.recipients?.[0]?.status, "Unsubscribed");
    assert.equal(unsubUpsert?.filter?.email, "optout@acme.com");
    assert.equal(unsubUpsert?.update?.$set?.unsubscribed, true);
  } finally {
    EmailCampaign.findOne = originals.findOne;
    EmailCampaign.findByIdAndUpdate = originals.findByIdAndUpdate;
    CampaignLead.findOneAndUpdate = originals.leadUpsert;
    if (originals.secret === undefined) delete process.env.BREVO_WEBHOOK_SECRET;
    else process.env.BREVO_WEBHOOK_SECRET = originals.secret;
  }
});

test("GET /api/v1/campaigns/history auto-syncs stale campaigns from Brevo in one batched fetch", async () => {
  const originals = {
    userFindOne: User.findOne,
    campaignFind: EmailCampaign.find,
    campaignUpdate: EmailCampaign.findByIdAndUpdate,
    fetch: globalThis.fetch,
  };

  User.findOne = () => ({ select() { return this; }, async lean() { return sampleUser; } });
  const staleCampaign = {
    _id: "6b2a6e4ecbc622c6a6a4e199",
    ownerId: sampleUser._id,
    campaignTitle: "Bihar Salons",
    subject: "Free first page website design for {{business_name}} (Till 31st Dec)",
    sentAt: "2026-12-22T12:34:23.564Z",
    lastSyncedAt: null,
    recipients: [
      {
        name: "Amrit Singh",
        email: "style@dopulencesalon.com",
        businessName: "D'opulence Privy",
        status: "Sent",
        detail: "Delivered",
      },
    ],
  };

  EmailCampaign.find = () => ({
    sort() { return this; },
    async lean() { return [staleCampaign]; },
  });
  EmailCampaign.findByIdAndUpdate = async (id, update) => ({ ...staleCampaign, ...update.$set });

  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    return new Response(
      JSON.stringify({
        events: [
          {
            email: "style@dopulencesalon.com",
            event: "hardBounces",
            reason: "550 5.1.1 User does not exist",
            subject: "Free first page website design for D'opulence Privy (Till 31st Dec)",
            date: "2026-12-22T12:34:25.000Z",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const res = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/history",
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.equal(fetchCalls, 1);
    assert.equal(res.json?.data?.[0]?.bounced, 1);
    assert.equal(res.json?.data?.[0]?.failed, 1);
    assert.equal(res.json?.data?.[0]?.recipients?.[0]?.status, "Bounced");
    assert.match(res.json?.data?.[0]?.recipients?.[0]?.detail, /Hard bounce/);
    assert.ok(res.json?.data?.[0]?.lastSyncedAt);
  } finally {
    User.findOne = originals.userFindOne;
    EmailCampaign.find = originals.campaignFind;
    EmailCampaign.findByIdAndUpdate = originals.campaignUpdate;
    globalThis.fetch = originals.fetch;
  }
});
