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
  checkDomainMx,
  clearMxCache,
  isDisposableDomain,
  isRoleAddressEmail,
  validateEmail,
  validateEmailsBatch,
} = await import("../src/utils/emailValidator.util.js");
const {
  isPermanentBounceRecipient,
  syncBouncedLeadsFromRecipients,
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
  organizationId: "665200000000000000008019",
  role: "owner",
  approvalStatus: "approved",
  plan: "pro_499",
  subscriptionStatus: "active",
  planValidTill: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  tokenVersion: 0,
};

test("checkDomainMx validates MX, uses A-record fallback, caches lookups, and fails open on transient DNS errors", async () => {
  clearMxCache();
  let calls = 0;

  const resolver = {
    resolveMx: async (domain) => {
      calls += 1;
      if (domain === "valid.com") return [{ exchange: "mx.valid.com", priority: 10 }];
      if (domain === "dead.com") {
        const err = new Error("ENOTFOUND");
        err.code = "ENOTFOUND";
        throw err;
      }
      if (domain === "afallback.com") {
        const err = new Error("ENODATA");
        err.code = "ENODATA";
        throw err;
      }
      if (domain === "nomx-noa.com") {
        const err = new Error("ENODATA");
        err.code = "ENODATA";
        throw err;
      }
      const err = new Error("SERVFAIL");
      err.code = "ESERVFAIL";
      throw err;
    },
    resolve4: async (domain) => {
      if (domain === "afallback.com") return ["1.2.3.4"];
      const err = new Error("ENODATA");
      err.code = "ENODATA";
      throw err;
    },
  };

  assert.equal((await checkDomainMx("valid.com", { resolver })).valid, true);
  assert.equal((await checkDomainMx("valid.com", { resolver })).valid, true);
  assert.equal(calls, 1, "should serve second lookup from cache");

  const dead = await checkDomainMx("dead.com", { resolver });
  assert.equal(dead.valid, false);
  assert.equal(dead.code, "no_mx");

  assert.equal((await checkDomainMx("afallback.com", { resolver })).valid, true);

  const noMxNoA = await checkDomainMx("nomx-noa.com", { resolver });
  assert.equal(noMxNoA.valid, false);
  assert.equal(noMxNoA.code, "no_mx");

  const transient = await checkDomainMx("flaky.com", { resolver });
  assert.equal(transient.valid, true);
  assert.equal(transient.code, "dns_unavailable");
});

test("validateEmailsBatch deduplicates domains and reports syntax + no-MX failures", async () => {
  clearMxCache();
  let domainLookups = 0;

  const resolver = {
    resolveMx: async (domain) => {
      domainLookups += 1;
      if (domain === "good.com") return [{ exchange: "mx.good.com", priority: 10 }];
      const err = new Error("ENOTFOUND");
      err.code = "ENOTFOUND";
      throw err;
    },
    resolve4: async () => [],
  };

  const result = await validateEmailsBatch(
    [
      "a@good.com",
      "b@good.com",
      "not-an-email",
      "ghost@bad.example",
      "A@GOOD.COM",
    ],
    { resolver },
  );

  assert.equal(domainLookups, 2, "should query each unique domain once");
  assert.deepEqual(result.summary, {
    total: 4,
    valid: 2,
    invalidSyntax: 1,
    noMx: 1,
  });
  assert.deepEqual(result.valid, ["a@good.com", "b@good.com"]);
  assert.equal(result.invalid.length, 2);
});

test("isPermanentBounceRecipient and syncBouncedLeadsFromRecipients auto-flag hard and no-MX bounces only", async () => {
  assert.equal(
    isPermanentBounceRecipient({ status: "Bounced", brevoEvent: "hardBounces", detail: "Hard bounce: 550" }),
    true,
  );
  assert.equal(
    isPermanentBounceRecipient({
      status: "Bounced",
      brevoEvent: "softBounces",
      detail: "Soft bounce: Unable to find MX of domain dead.com",
    }),
    true,
  );
  assert.equal(
    isPermanentBounceRecipient({
      status: "Bounced",
      brevoEvent: "softBounces",
      detail: "Soft bounce: Mailbox full",
    }),
    false,
  );

  const origUpdate = CampaignLead.findOneAndUpdate;
  const calls = [];
  CampaignLead.findOneAndUpdate = async (filter, update, opts) => {
    calls.push({ filter, update, opts });
    return {};
  };

  try {
    const count = await syncBouncedLeadsFromRecipients(
      { ownerId: sampleUser._id, organizationId: sampleUser.organizationId },
      [
        {
          email: "dead@nomx.com",
          status: "Bounced",
          brevoEvent: "softBounces",
          detail: "Soft bounce: Unable to find MX of domain nomx.com",
        },
        {
          email: "missing@real.com",
          status: "Bounced",
          brevoEvent: "hardBounces",
          detail: "Hard bounce: 550 5.1.1 User does not exist",
        },
        {
          email: "full@real.com",
          status: "Bounced",
          brevoEvent: "softBounces",
          detail: "Soft bounce: Mailbox full",
        },
      ],
    );

    assert.equal(count, 2);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].update.$set.bounced, true);
    assert.equal(calls[0].update.$set.bounceStatus, "No MX");
    assert.equal(calls[1].update.$set.bounced, true);
    assert.equal(calls[1].update.$set.bounceStatus, "Bounced");
  } finally {
    CampaignLead.findOneAndUpdate = origUpdate;
  }
});

test("POST /api/v1/campaigns/validate-emails requires auth (401) and validates request body", async () => {
  const unauth = await invokeApp({
    method: "POST",
    url: "/api/v1/campaigns/validate-emails",
    body: { emails: ["a@good.com"] },
  });
  assert.equal(unauth.status, 401);

  const origFindOne = User.findOne;
  User.findOne = () => ({
    select() { return this; },
    lean: async () => sampleUser,
  });

  try {
    const token = signAccessToken(sampleUser._id);
    const empty = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/validate-emails",
      headers: { Authorization: `Bearer ${token}` },
      body: { emails: [] },
    });
    assert.equal(empty.status, 400);

    const ok = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/validate-emails",
      headers: { Authorization: `Bearer ${token}` },
      body: { emails: ["bad-syntax", "valid@example.com"] },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.success, true);
    assert.equal(ok.json.summary.invalidSyntax, 1);
  } finally {
    User.findOne = origFindOne;
  }
});

test("POST /api/v1/campaigns/send skips previously bounced leads server-side without calling Brevo", async () => {
  const origUserFindOne = User.findOne;
  const origLeadFind = CampaignLead.find;
  const origCampaignCreate = EmailCampaign.create;
  const origCampaignUpdate = EmailCampaign.findByIdAndUpdate;
  const origFetch = globalThis.fetch;

  User.findOne = () => ({
    select() { return this; },
    lean: async () => sampleUser,
  });
  CampaignLead.find = () => ({
    select() { return this; },
    lean: async () => [
      { email: "unsub@example.com", unsubscribed: true, bounced: false },
      { email: "dead@example.com", unsubscribed: false, bounced: true, bounceReason: "550 User does not exist" },
    ],
  });

  let created = null;
  EmailCampaign.create = async (payload) => {
    created = payload;
    return { _id: "665200000000000000000501", ...payload };
  };
  EmailCampaign.findByIdAndUpdate = async (id, update) => ({
    _id: id,
    ...created,
    ...update,
  });

  const sentTo = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    sentTo.push(body.to[0].email);
    return new Response(JSON.stringify({ messageId: "<ok>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const token = signAccessToken(sampleUser._id);
    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/send",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        campaignTitle: "Suppression Test",
        subject: "Hi {{name}}",
        htmlContent: "<p>Hello {{name}} <a href='{{unsubscribe_url}}'>Unsub</a></p>",
        recipients: [
          { name: "Good", email: "good@example.com", businessName: "Good Co" },
          { name: "Unsub", email: "unsub@example.com", businessName: "Unsub Co" },
          { name: "Dead", email: "dead@example.com", businessName: "Dead Co" },
        ],
      },
    });

    assert.equal(res.status, 201);
    assert.deepEqual(sentTo, ["good@example.com"]);
    assert.equal(res.json.data.sent, 1);
    assert.equal(res.json.data.skipped, 2);
    assert.equal(res.json.data.recipients[1].status, "Skipped");
    assert.match(res.json.data.recipients[1].detail, /unsubscribed/i);
    assert.equal(res.json.data.recipients[2].status, "Skipped");
    assert.match(res.json.data.recipients[2].detail, /bounced/i);
  } finally {
    User.findOne = origUserFindOne;
    CampaignLead.find = origLeadFind;
    EmailCampaign.create = origCampaignCreate;
    EmailCampaign.findByIdAndUpdate = origCampaignUpdate;
    globalThis.fetch = origFetch;
  }
});

test("validateEmail enforces syntax, disposable, MX order and flags role addresses without rejecting them", async () => {
  clearMxCache();
  assert.equal(isDisposableDomain("mailinator.com"), true);
  assert.equal(isDisposableDomain("yopmail.com"), true);
  assert.equal(isDisposableDomain("gmail.com"), false);

  assert.equal(isRoleAddressEmail("Info@Acme.com"), true);
  assert.equal(isRoleAddressEmail("care+vip@acme.com"), true);
  assert.equal(isRoleAddressEmail("noreply@acme.com"), true);
  assert.equal(isRoleAddressEmail("rahul.sharma@acme.com"), false);

  const resolver = {
    resolveMx: async (domain) => {
      if (domain === "real.com") return [{ exchange: "mx.real.com", priority: 10 }];
      const err = new Error("ENOTFOUND");
      err.code = "ENOTFOUND";
      throw err;
    },
    resolve4: async () => [],
  };

  const badSyntax = await validateEmail("not-an-email", { resolver, checkMx: true });
  assert.equal(badSyntax.valid, false);
  assert.equal(badSyntax.reason, "invalid_syntax");

  const disposable = await validateEmail("  Test@Mailinator.com ", { resolver, checkMx: true });
  assert.equal(disposable.valid, false);
  assert.equal(disposable.reason, "disposable_domain");

  const deadMx = await validateEmail("care@dead-domain.example", { resolver, checkMx: true });
  assert.equal(deadMx.valid, false);
  assert.equal(deadMx.reason, "no_mx_record");
  assert.equal(deadMx.isRoleAddress, true);

  const roleOk = await validateEmail("  SALES@REAL.COM ", { resolver, checkMx: true });
  assert.equal(roleOk.valid, true);
  assert.equal(roleOk.email, "sales@real.com");
  assert.equal(roleOk.isRoleAddress, true);
});

test("POST /api/v1/campaigns/leads rejects disposable domains and POST /leads/import returns full validation summary", async () => {
  const origUserFindOne = User.findOne;
  const origLeadFind = CampaignLead.find;
  const origLeadFindOne = CampaignLead.findOne;
  const origLeadInsertMany = CampaignLead.insertMany;

  const unauth = await invokeApp({
    method: "POST",
    url: "/api/v1/campaigns/leads/import",
    body: { leads: [{ email: "a@real.com" }] },
  });
  assert.equal(unauth.status, 401);

  User.findOne = () => ({
    select() { return this; },
    lean: async () => sampleUser,
  });
  CampaignLead.findOne = () => ({
    lean: async () => null,
  });
  CampaignLead.find = () => ({
    select() { return this; },
    lean: async () => [{ email: "existing@acme.com" }],
  });

  let insertedDocs = [];
  CampaignLead.insertMany = async (docs) => {
    insertedDocs = docs;
    return docs.map((d, idx) => ({ _id: `66520000000000000000070${idx}`, ...d }));
  };

  try {
    const token = signAccessToken(sampleUser._id);

    const singleDisposable = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/leads",
      headers: { Authorization: `Bearer ${token}` },
      body: { name: "Temp", email: "fake@tempmail.com" },
    });
    assert.equal(singleDisposable.status, 400);
    assert.match(singleDisposable.json.message, /disposable_domain/i);

    const emptyImport = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/leads/import",
      headers: { Authorization: `Bearer ${token}` },
      body: { leads: [] },
    });
    assert.equal(emptyImport.status, 400);

    const importRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/leads/import",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        leads: [
          { name: "Info Desk", email: "INFO@acme.com", businessName: "Acme", group: "Retail" },
          { name: "Alice", email: "alice@acme.com", businessName: "Acme" },
          { name: "Alice Dup", email: "  ALICE@acme.com " },
          { name: "Bad", email: "bad-email" },
          { name: "Throwaway", email: "x@10minutemail.com" },
          { name: "Existing", email: "existing@acme.com" },
        ],
      },
    });

    assert.equal(importRes.status, 200);
    assert.equal(importRes.json.success, true);
    assert.equal(importRes.json.totalReceived, 6);
    assert.equal(importRes.json.importedCount, 2);
    assert.equal(importRes.json.rejectedCount, 4);
    assert.equal(importRes.json.rejectedTruncated, false);
    assert.equal(insertedDocs.length, 2);
    assert.equal(insertedDocs[0].email, "info@acme.com");
    assert.equal(insertedDocs[0].isRoleAddress, true);
    assert.equal(insertedDocs[1].email, "alice@acme.com");
    assert.equal(insertedDocs[1].isRoleAddress, false);

    const reasons = importRes.json.rejectedPreview.map((r) => r.reason).sort();
    assert.deepEqual(reasons, [
      "already_exists",
      "disposable_domain",
      "duplicate_in_file",
      "invalid_syntax",
    ]);
  } finally {
    User.findOne = origUserFindOne;
    CampaignLead.find = origLeadFind;
    CampaignLead.findOne = origLeadFindOne;
    CampaignLead.insertMany = origLeadInsertMany;
  }
});
