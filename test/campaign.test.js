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
const { ContactGroup } = await import("../src/models/contactGroup.model.js");
const { WebsiteLead } = await import("../src/models/websiteLead.model.js");
const { Partner } = await import("../src/models/partner.model.js");
const { EmailTemplate } = await import("../src/models/emailTemplate.model.js");
const { EmailCampaign, CAMPAIGN_STATUSES, CAMPAIGN_RECIPIENT_STATUSES } = await import(
  "../src/models/emailCampaign.model.js"
);
const { applyMergeTags } = await import("../src/controllers/campaign.controller.js");
const { buildUnsubscribeUrl, createUnsubscribeToken, verifyUnsubscribeToken } = await import(
  "../src/utils/unsubscribe.util.js"
);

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

const mockUserFindOne = (userRecord) => {
  const original = User.findOne;
  User.findOne = () => ({
    select() {
      return this;
    },
    async lean() {
      return userRecord;
    },
  });
  return () => {
    User.findOne = original;
  };
};

const sampleUser = {
  _id: "6b213e1ff1f5b2027d9bcc19",
  name: "Rohan Verma",
  email: "rohan@finscalelabs.in",
  companyName: "FinScale Labs",
  role: "owner",
  defaultSenderName: "FinScale Labs",
  defaultSenderEmail: "",
  plan: "pro_499",
  subscriptionStatus: "active",
  planValidTill: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
  tokenVersion: 0,
};

const adminUser = {
  ...sampleUser,
  _id: "6b213e1ff1f5b2027d9bcc20",
  email: "admin@jervix.com",
  role: "admin",
};

test("Schemas define required fields, enums, defaults, and indexes", () => {
  const tpl = new EmailTemplate({
    ownerId: sampleUser._id,
    name: "  Welcome Promo  ",
    subject: "  Hello {{name}}  ",
    htmlContent: "<p>Hi {{name}}</p>",
  });
  assert.equal(tpl.validateSync(), undefined);
  assert.equal(tpl.isDefault, false);

  assert.deepEqual(CAMPAIGN_STATUSES, ["Draft", "Sending", "Completed"]);
  assert.deepEqual(CAMPAIGN_RECIPIENT_STATUSES, [
    "Queued",
    "Skipped",
    "Sent",
    "Deferred",
    "Delivered",
    "Opened",
    "Clicked",
    "Bounced",
    "Blocked",
    "Failed",
    "Spam",
    "Unsubscribed",
  ]);

  const lead = new CampaignLead({
    ownerId: sampleUser._id,
    email: "lead@acme.com",
  });
  assert.equal(lead.validateSync(), undefined);
  assert.deepEqual(lead.groups, []);
  assert.equal(lead.website, "");
  assert.equal(lead.phone, "");
  assert.equal(lead.location, "");
  assert.equal(lead.category, "");
  assert.equal(lead.unsubscribed, false);
  assert.equal(lead.unsubscribedAt, null);
  assert.equal(lead.unsubscribeReason, "");

  const group = new ContactGroup({
    ownerId: sampleUser._id,
    name: "  Restaurant Partners  ",
    description: "Food & hospitality leads",
  });
  assert.equal(group.validateSync(), undefined);
  assert.equal(group.normalizedName, "restaurant partners");
  const groupIndexes = ContactGroup.schema.indexes();
  assert.ok(groupIndexes.some(([keys]) => keys.ownerId === 1 && keys.normalizedName === 1));

  const campaign = new EmailCampaign({
    ownerId: sampleUser._id,
    campaignTitle: "  Year-End Promo ",
    subject: "Free Website",
    htmlContent: "<p>Hello</p>",
    recipients: [{ email: "USER@EXAMPLE.COM", name: "User", businessName: "Acme" }],
  });
  assert.equal(campaign.validateSync(), undefined);
  assert.equal(campaign.senderName, "Jervix Technologies");
  assert.equal(campaign.senderEmail, "info@jervix.com");
  assert.equal(campaign.status, "Sending");
  assert.equal(campaign.skipped, 0);
  assert.equal(campaign.recipients[0].email, "user@example.com");
  assert.equal(campaign.recipients[0].status, "Queued");

  const campaignIndexes = EmailCampaign.schema.indexes();
  assert.ok(campaignIndexes.some(([keys]) => keys.ownerId === 1 && keys.createdAt === -1));

  const leadIndexes = CampaignLead.schema.indexes();
  assert.ok(leadIndexes.some(([keys]) => keys.ownerId === 1 && keys.email === 1));
});

test("applyMergeTags replaces tags case-insensitively with defaults and optional HTML escaping", () => {
  const merged = applyMergeTags(
    "Hello {{ NAME }} from {{business_name}} & {{ Business_Name }}",
    { name: "Priya", businessName: "Northbridge" },
  );
  assert.equal(merged, "Hello Priya from Northbridge & Northbridge");

  const fallback = applyMergeTags("Hi {{name}} at {{business_name}}", {});
  assert.equal(fallback, "Hi Partner at Your Business");

  const escaped = applyMergeTags(
    "<p>Hi {{name}} - {{business_name}} <a href=\"{{ unsubscribe_url }}\">Unsubscribe</a></p>",
    {
      name: "<script>",
      businessName: "A & B",
      unsubscribeUrl: "https://mail.jervix.com/unsubscribe?email=a%40b.com&campaignId=123",
    },
    { escapeHtmlValues: true },
  );
  assert.equal(
    escaped,
    "<p>Hi &lt;script&gt; - A &amp; B <a href=\"https://mail.jervix.com/unsubscribe?email=a%40b.com&amp;campaignId=123\">Unsubscribe</a></p>",
  );
});

test("All campaign endpoints require authentication (401)", async () => {
  const endpoints = [
    { method: "GET", url: "/api/v1/campaigns/leads" },
    { method: "POST", url: "/api/v1/campaigns/leads", body: { email: "a@b.com" } },
    { method: "PUT", url: "/api/v1/campaigns/leads/6b213e1ff1f5b2027d9bcc99", body: { groups: ["VIP"] } },
    { method: "DELETE", url: "/api/v1/campaigns/leads/6b213e1ff1f5b2027d9bcc99" },
    { method: "GET", url: "/api/v1/campaigns/groups" },
    { method: "POST", url: "/api/v1/campaigns/groups", body: { name: "VIP" } },
    { method: "DELETE", url: "/api/v1/campaigns/groups/6b213e1ff1f5b2027d9bcc99" },
    { method: "GET", url: "/api/v1/campaigns/templates" },
    { method: "GET", url: "/api/v1/campaigns/templates/6b213e1ff1f5b2027d9bcc99" },
    { method: "POST", url: "/api/v1/campaigns/templates", body: { name: "T", subject: "S", htmlContent: "<p>H</p>" } },
    { method: "PUT", url: "/api/v1/campaigns/templates/6b213e1ff1f5b2027d9bcc99", body: { name: "T", subject: "S", htmlContent: "<p>H</p>" } },
    { method: "DELETE", url: "/api/v1/campaigns/templates/6b213e1ff1f5b2027d9bcc99" },
    { method: "POST", url: "/api/v1/campaigns/test", body: { testEmail: "a@b.com", subject: "S", htmlContent: "<p>H</p>" } },
    { method: "POST", url: "/api/v1/campaigns/send", body: { campaignTitle: "C", subject: "S", htmlContent: "<p>H</p>", recipients: [{ email: "a@b.com" }] } },
    { method: "GET", url: "/api/v1/campaigns/history" },
    { method: "GET", url: "/api/campaigns/history/6b213e1ff1f5b2027d9bcc99" },
  ];

  for (const ep of endpoints) {
    const res = await invokeApp(ep);
    assert.equal(res.status, 401, `Expected 401 for ${ep.method} ${ep.url}`);
  }
});

test("Leads CRUD scopes to owner and optionally merges legacy WebsiteLead/Partner for admin", async () => {
  const restoreUser = mockUserFindOne(adminUser);
  const prevIncludeLegacy = env.includeLegacyLeads;
  env.includeLegacyLeads = true;

  const originals = {
    leadFind: CampaignLead.find,
    leadFindOne: CampaignLead.findOne,
    leadCreate: CampaignLead.create,
    leadUpdate: CampaignLead.findOneAndUpdate,
    leadDelete: CampaignLead.findOneAndDelete,
    websiteFind: WebsiteLead.find,
    partnerFind: Partner.find,
  };

  let capturedOwnerFilter = null;
  CampaignLead.find = (filter) => {
    capturedOwnerFilter = filter;
    return {
      select() { return this; },
      sort() { return this; },
      async lean() {
        return [
          {
            _id: "665200000000000000000001",
            name: "Manual Contact",
            email: "manual@acme.com",
            businessName: "Acme",
            source: "Manual Entry",
            groups: ["Restaurant", "VIP"],
            website: "https://acme.com",
            phone: "+91 9876543210",
            location: "Bengaluru",
            category: "Food & Beverage",
            unsubscribed: true,
            unsubscribedAt: "2026-12-19T08:00:00.000Z",
            unsubscribeReason: "I receive too many emails",
            createdAt: "2026-12-20T10:00:00.000Z",
          },
        ];
      },
    };
  };
  WebsiteLead.find = () => ({
    select() { return this; },
    sort() { return this; },
    async lean() {
      return [
        {
          _id: "665200000000000000000010",
          name: "Old Lead",
          email: "shared@acme.com",
          organizationName: "Acme Old",
          createdAt: "2026-12-01T10:00:00.000Z",
        },
      ];
    },
  });
  Partner.find = () => ({
    select() { return this; },
    sort() { return this; },
    async lean() {
      return [
        {
          _id: "665200000000000000000020",
          contactName: "Priya Nair",
          businessEmail: "SHARED@ACME.COM",
          companyName: "Northbridge Digital",
          source: "public_partners_page",
          createdAt: "2026-12-19T12:00:00.000Z",
        },
      ];
    },
  });
  CampaignLead.findOne = () => ({
    async lean() { return null; },
  });
  CampaignLead.create = async (payload) => ({
    _id: "665200000000000000000030",
    ...payload,
    createdAt: "2026-12-20T12:00:00.000Z",
  });
  CampaignLead.findOneAndUpdate = async (filter, update) =>
    filter._id === "665200000000000000000030"
      ? {
          _id: filter._id,
          name: "Neha",
          email: "neha@delta.io",
          businessName: "Delta Corp",
          source: "Manual Entry",
          ...update.$set,
        }
      : null;
  CampaignLead.findOneAndDelete = async (filter) =>
    filter._id === "665200000000000000000030" ? { _id: filter._id } : null;

  try {
    const token = signAccessToken(adminUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const listRes = await invokeApp({ method: "GET", url: "/api/v1/campaigns/leads", headers });
    assert.equal(listRes.status, 200);
    assert.equal(capturedOwnerFilter?.ownerId, adminUser._id);
    assert.equal(listRes.json?.data?.length, 2);
    assert.equal(listRes.json.data[0].email, "manual@acme.com");
    assert.deepEqual(listRes.json.data[0].groups, ["Restaurant", "VIP"]);
    assert.equal(listRes.json.data[0].group, "Restaurant");
    assert.equal(listRes.json.data[0].website, "https://acme.com");
    assert.equal(listRes.json.data[0].phone, "+91 9876543210");
    assert.equal(listRes.json.data[0].location, "Bengaluru");
    assert.equal(listRes.json.data[0].category, "Food & Beverage");
    assert.equal(listRes.json.data[0].unsubscribed, true);
    assert.equal(listRes.json.data[0].unsubscribedAt, "2026-12-19T08:00:00.000Z");
    assert.equal(listRes.json.data[0].unsubscribeReason, "I receive too many emails");
    assert.equal(listRes.json.data[1].name, "Priya Nair");
    assert.deepEqual(listRes.json.data[1].groups, []);
    assert.equal(listRes.json.data[1].unsubscribed, false);

    const createRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/leads",
      headers,
      body: {
        name: "Neha",
        email: "NEHA@DELTA.IO",
        businessName: "Delta Corp",
        groups: [" Healthcare ", "healthcare", "VIP"],
        websiteUrl: "https://delta.io",
        mobile: "+91 9988776655",
        city: "Mumbai",
        industry: "Healthcare",
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json?.data?.email, "neha@delta.io");
    assert.equal(createRes.json?.data?.source, "Manual Entry");
    assert.deepEqual(createRes.json?.data?.groups, ["Healthcare", "VIP"]);
    assert.equal(createRes.json?.data?.group, "Healthcare");
    assert.equal(createRes.json?.data?.website, "https://delta.io");
    assert.equal(createRes.json?.data?.phone, "+91 9988776655");
    assert.equal(createRes.json?.data?.location, "Mumbai");
    assert.equal(createRes.json?.data?.category, "Healthcare");

    const updateRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/campaigns/leads/665200000000000000000030",
      headers,
      body: {
        groups: ["Institute", "College"],
        group: "institute",
        website: "",
        phone: "+91 9000000000",
        location: "Pune",
        businessCategory: "EdTech",
      },
    });
    assert.equal(updateRes.status, 200);
    assert.deepEqual(updateRes.json?.data?.groups, ["Institute", "College"]);
    assert.equal(updateRes.json?.data?.group, "Institute");
    assert.equal(updateRes.json?.data?.website, "");
    assert.equal(updateRes.json?.data?.phone, "+91 9000000000");
    assert.equal(updateRes.json?.data?.location, "Pune");
    assert.equal(updateRes.json?.data?.category, "EdTech");

    const patchRes = await invokeApp({
      method: "PATCH",
      url: "/api/v1/campaigns/leads/665200000000000000000030",
      headers,
      body: {
        bounced: true,
        emailStatus: "bounced",
        bounceReason: "Marked invalid / bounced",
        bouncedAt: "2026-12-24T11:45:00.000Z",
      },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json?.data?.bounced, true);
    assert.equal(patchRes.json?.data?.emailStatus, "bounced");
    assert.equal(patchRes.json?.data?.bounceStatus, "Bounced");
    assert.equal(patchRes.json?.data?.bounceReason, "Marked invalid / bounced");
    assert.equal(patchRes.json?.data?.bouncedAt, "2026-12-24T11:45:00.000Z");

    const clearBounceRes = await invokeApp({
      method: "PATCH",
      url: "/api/v1/campaigns/leads/665200000000000000000030",
      headers,
      body: {
        bounced: false,
        emailStatus: "active",
        bounceReason: "",
        bouncedAt: null,
      },
    });
    assert.equal(clearBounceRes.status, 200);
    assert.equal(clearBounceRes.json?.data?.bounced, false);
    assert.equal(clearBounceRes.json?.data?.emailStatus, "active");
    assert.equal(clearBounceRes.json?.data?.bounceReason, "");
    assert.equal(clearBounceRes.json?.data?.bouncedAt, null);

    const updateEmptyRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/campaigns/leads/665200000000000000000030",
      headers,
      body: {},
    });
    assert.equal(updateEmptyRes.status, 400);

    const updateMissingRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/campaigns/leads/665200000000000000000999",
      headers,
      body: { groups: ["VIP"] },
    });
    assert.equal(updateMissingRes.status, 404);

    const delMissing = await invokeApp({
      method: "DELETE",
      url: "/api/v1/campaigns/leads/665200000000000000000999",
      headers,
    });
    assert.equal(delMissing.status, 404);

    const delOk = await invokeApp({
      method: "DELETE",
      url: "/api/v1/campaigns/leads/665200000000000000000030",
      headers,
    });
    assert.equal(delOk.status, 200);
  } finally {
    restoreUser();
    env.includeLegacyLeads = prevIncludeLegacy;
    CampaignLead.find = originals.leadFind;
    CampaignLead.findOne = originals.leadFindOne;
    CampaignLead.create = originals.leadCreate;
    CampaignLead.findOneAndUpdate = originals.leadUpdate;
    CampaignLead.findOneAndDelete = originals.leadDelete;
    WebsiteLead.find = originals.websiteFind;
    Partner.find = originals.partnerFind;
  }
});

test("GET/POST/DELETE /api/v1/campaigns/groups manage groups and remove deleted group from leads", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originals = {
    find: ContactGroup.find,
    findOne: ContactGroup.findOne,
    create: ContactGroup.create,
    findOneAndDelete: ContactGroup.findOneAndDelete,
    leadUpdateMany: CampaignLead.updateMany,
  };

  let createdGroup = null;
  let existingLookup = null;
  let pulledCall = null;

  ContactGroup.find = () => ({
    sort() { return this; },
    async lean() {
      return [
        {
          _id: "665200000000000000000701",
          name: "Restaurant",
          description: "Food businesses",
          createdAt: "2026-12-20T10:00:00.000Z",
        },
      ];
    },
  });
  ContactGroup.findOne = () => ({
    async lean() {
      return existingLookup;
    },
  });
  ContactGroup.create = async (payload) => {
    createdGroup = { _id: "665200000000000000000702", ...payload };
    return createdGroup;
  };
  ContactGroup.findOneAndDelete = async (filter) =>
    filter._id === "665200000000000000000701"
      ? { _id: filter._id, name: "Restaurant" }
      : null;
  CampaignLead.updateMany = async (filter, update) => {
    pulledCall = { filter, update };
    return { modifiedCount: 2 };
  };

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const listRes = await invokeApp({ method: "GET", url: "/api/v1/campaigns/groups", headers });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json?.data?.[0]?.name, "Restaurant");
    assert.equal(listRes.json?.data?.[0]?.id, "665200000000000000000701");

    const createRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/groups",
      headers,
      body: { name: "Healthcare", description: "Clinics & hospitals" },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json?.data?.name, "Healthcare");
    assert.equal(createdGroup.normalizedName, "healthcare");
    assert.equal(createdGroup.ownerId, sampleUser._id);

    existingLookup = { _id: "665200000000000000000702" };
    const dupRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/groups",
      headers,
      body: { name: "healthcare" },
    });
    assert.equal(dupRes.status, 409);

    const delMissing = await invokeApp({
      method: "DELETE",
      url: "/api/v1/campaigns/groups/665200000000000000000999",
      headers,
    });
    assert.equal(delMissing.status, 404);

    const delOk = await invokeApp({
      method: "DELETE",
      url: "/api/v1/campaigns/groups/665200000000000000000701",
      headers,
    });
    assert.equal(delOk.status, 200);
    assert.equal(pulledCall?.filter?.ownerId, sampleUser._id);
    assert.ok(pulledCall?.update?.$pull?.groups instanceof RegExp);
    assert.equal(pulledCall.update.$pull.groups.test("restaurant"), true);
    assert.equal(pulledCall.update.$pull.groups.test("restaurants"), false);
  } finally {
    restoreUser();
    ContactGroup.find = originals.find;
    ContactGroup.findOne = originals.findOne;
    ContactGroup.create = originals.create;
    ContactGroup.findOneAndDelete = originals.findOneAndDelete;
    CampaignLead.updateMany = originals.leadUpdateMany;
  }
});

test("Templates CRUD restricts write/assign to Super Admin and scopes reads for regular users", async () => {
  const superAdmin = {
    ...sampleUser,
    _id: "665200000000000000009001",
    email: "info@jervix.com",
    role: "admin",
    isSuperAdmin: true,
  };
  const assignedUserId = "665200000000000000009055";
  const originals = {
    userFind: User.find,
    countDocuments: EmailTemplate.countDocuments,
    create: EmailTemplate.create,
    find: EmailTemplate.find,
    findOne: EmailTemplate.findOne,
    findOneAndUpdate: EmailTemplate.findOneAndUpdate,
    findOneAndDelete: EmailTemplate.findOneAndDelete,
  };

  let seededDoc = null;
  let lastFindFilter = null;
  const privateTemplate = {
    _id: "665200000000000000000102",
    name: "Custom",
    subject: "S",
    htmlContent: "<p>H</p>",
    isDefault: false,
    assignToAll: false,
    assignedTo: [{ _id: assignedUserId, name: "Assigned", email: "a@client.com", companyName: "Client A" }],
  };

  User.find = () => ({
    select() { return this; },
    async lean() {
      return [{ _id: assignedUserId, name: "Assigned", email: "a@client.com", companyName: "Client A" }];
    },
  });
  EmailTemplate.countDocuments = async () => 0;
  EmailTemplate.create = async (payload) => {
    const created = {
      _id: payload.isDefault ? "665200000000000000000101" : "665200000000000000000102",
      ...payload,
    };
    if (payload.isDefault) seededDoc = created;
    return created;
  };
  EmailTemplate.find = (filter) => {
    lastFindFilter = filter;
    return {
      populate() { return this; },
      sort() { return this; },
      async lean() { return seededDoc ? [seededDoc] : []; },
    };
  };
  EmailTemplate.findOne = (filter) => {
    const doc = filter._id === "665200000000000000000101"
      ? { _id: filter._id, name: "Default", subject: "S", htmlContent: "<p>H</p>", isDefault: true, assignToAll: true, assignedTo: [] }
      : filter._id === "665200000000000000000102"
        ? privateTemplate
        : null;
    return {
      populate() { return this; },
      async lean() { return doc; },
      then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); },
    };
  };
  EmailTemplate.findOneAndUpdate = async (filter, update) =>
    filter._id === "665200000000000000000102"
      ? { _id: filter._id, name: "Custom", subject: "S", htmlContent: "<p>H</p>", ...update.$set, isDefault: false }
      : null;
  EmailTemplate.findOneAndDelete = async (filter) =>
    filter._id === "665200000000000000000102" ? { _id: filter._id } : null;

  // 1. Regular user: read-scoped & blocked from create/update/delete/assign
  let restoreUser = mockUserFindOne(sampleUser);
  try {
    const userHeaders = { Authorization: `Bearer ${signAccessToken(sampleUser._id, 0)}` };

    const userList = await invokeApp({ method: "GET", url: "/api/v1/campaigns/templates", headers: userHeaders });
    assert.equal(userList.status, 200);
    assert.ok(Array.isArray(lastFindFilter?.$or));

    const blockedSingle = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/templates/665200000000000000000102",
      headers: userHeaders,
    });
    assert.equal(blockedSingle.status, 403);
    assert.equal(blockedSingle.json?.code, "FORBIDDEN");

    const allowedDefault = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/templates/665200000000000000000101",
      headers: userHeaders,
    });
    assert.equal(allowedDefault.status, 200);

    for (const req of [
      { method: "POST", url: "/api/v1/campaigns/templates", body: { name: "N", subject: "S", htmlContent: "<p>H</p>" } },
      { method: "PUT", url: "/api/v1/campaigns/templates/665200000000000000000102", body: { name: "N", subject: "S", htmlContent: "<p>H</p>" } },
      { method: "PUT", url: "/api/v1/campaigns/templates/665200000000000000000102/assign", body: { assignToAll: true } },
      { method: "DELETE", url: "/api/v1/campaigns/templates/665200000000000000000102" },
    ]) {
      const denied = await invokeApp({ ...req, headers: userHeaders });
      assert.equal(denied.status, 403);
      assert.equal(denied.json?.code, "FORBIDDEN");
      assert.equal(denied.json?.message, "Only Super Admin can manage email templates.");
    }
    restoreUser();

    // 2. Super Admin: full CRUD + assignment + default delete protection
    restoreUser = mockUserFindOne(superAdmin);
    const headers = { Authorization: `Bearer ${signAccessToken(superAdmin._id, 0)}` };

    const getRes = await invokeApp({ method: "GET", url: "/api/v1/campaigns/templates", headers });
    assert.equal(getRes.status, 200);
    assert.deepEqual(lastFindFilter, {});
    assert.equal(getRes.json?.data?.[0]?.isDefault, true);

    const singleRes = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/templates/665200000000000000000102",
      headers,
    });
    assert.equal(singleRes.status, 200);
    assert.equal(singleRes.json?.data?.assignedUsers?.[0]?.email, "a@client.com");

    const createRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/templates",
      headers,
      body: {
        name: "Q1 Follow-up",
        subject: "Hi {{name}}",
        htmlContent: "<p>Hello</p>",
        assignedTo: [assignedUserId, assignedUserId],
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.json?.data?.createdBy, superAdmin._id);
    assert.deepEqual(createRes.json?.data?.assignedTo, [assignedUserId]);

    const updateRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/campaigns/templates/665200000000000000000102",
      headers,
      body: { name: "Q1 Updated", subject: "Hello {{name}}", htmlContent: "<p>Updated</p>" },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.json?.data?.name, "Q1 Updated");

    const assignUsersRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/campaigns/templates/665200000000000000000102/assign",
      headers,
      body: { assignedTo: [assignedUserId, assignedUserId] },
    });
    assert.equal(assignUsersRes.status, 200);
    assert.equal(assignUsersRes.json?.data?.assignToAll, false);
    assert.deepEqual(assignUsersRes.json?.data?.assignedTo, [assignedUserId]);

    const assignAllRes = await invokeApp({
      method: "PUT",
      url: "/api/campaigns/templates/665200000000000000000102/assign",
      headers,
      body: { assignToAll: true },
    });
    assert.equal(assignAllRes.status, 200);
    assert.equal(assignAllRes.json?.data?.assignToAll, true);
    assert.deepEqual(assignAllRes.json?.data?.assignedTo, []);

    const delDefault = await invokeApp({
      method: "DELETE",
      url: "/api/v1/campaigns/templates/665200000000000000000101",
      headers,
    });
    assert.equal(delDefault.status, 400);

    const delOk = await invokeApp({
      method: "DELETE",
      url: "/api/v1/campaigns/templates/665200000000000000000102",
      headers,
    });
    assert.equal(delOk.status, 200);
  } finally {
    restoreUser();
    User.find = originals.userFind;
    EmailTemplate.countDocuments = originals.countDocuments;
    EmailTemplate.create = originals.create;
    EmailTemplate.find = originals.find;
    EmailTemplate.findOne = originals.findOne;
    EmailTemplate.findOneAndUpdate = originals.findOneAndUpdate;
    EmailTemplate.findOneAndDelete = originals.findOneAndDelete;
  }
});

test("POST /api/v1/campaigns/test merges sample tags, sends via Brevo, and falls back on 400", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originalFetch = globalThis.fetch;
  const prevBrevoKey = process.env.BREVO_API_KEY;
  const prevMailFrom = process.env.MAIL_FROM;
  process.env.BREVO_API_KEY = "xkeysib-test-key";
  process.env.MAIL_FROM = "info@jervix.com";

  const sentRequests = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    sentRequests.push({ url, headers: options.headers, body });
    if (body.sender?.email === "unverified@jervix.com") {
      return new Response(JSON.stringify({ message: "Sender not verified" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ messageId: "<brevo-1>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/test",
      headers,
      body: {
        testEmail: "tester@jervix.com",
        senderName: "Bipin",
        senderEmail: "bipin@jervix.com",
        subject: "Promo for {{name}} ({{business_name}})",
        htmlContent: "<p>Hello {{ name }}, welcome to {{ business_name }}</p>",
      },
    });
    assert.equal(res.status, 200);
    assert.equal(sentRequests[0].body.subject, "Promo for Rohan Verma (FinScale Labs)");
    assert.equal(sentRequests[0].body.htmlContent, "<p>Hello Rohan Verma, welcome to FinScale Labs</p>");

    const retryRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/test",
      headers,
      body: {
        testEmail: "tester@jervix.com",
        senderName: "Marketing",
        senderEmail: "unverified@jervix.com",
        subject: "Promo",
        htmlContent: "<p>Hi</p>",
      },
    });
    assert.equal(retryRes.status, 200);
    assert.deepEqual(sentRequests[2].body.sender, { email: "info@jervix.com", name: "Marketing" });
  } finally {
    restoreUser();
    globalThis.fetch = originalFetch;
    if (prevBrevoKey !== undefined) process.env.BREVO_API_KEY = prevBrevoKey;
    process.env.MAIL_FROM = prevMailFrom;
  }
});

test("POST /api/v1/campaigns/unsubscribe works publicly with token, campaignId, or email fallback", async () => {
  const originals = {
    findOneAndUpdate: CampaignLead.findOneAndUpdate,
    updateMany: CampaignLead.updateMany,
    findById: EmailCampaign.findById,
  };

  let upsertCall = null;
  let updateManyCall = null;

  CampaignLead.findOneAndUpdate = async (filter, update, options) => {
    upsertCall = { filter, update, options };
    return { _id: "665200000000000000000501" };
  };
  CampaignLead.updateMany = async (filter, update) => {
    updateManyCall = { filter, update };
    return { modifiedCount: 1 };
  };
  EmailCampaign.findById = (id) => ({
    select() { return this; },
    async lean() {
      return id === "665200000000000000000201" ? { ownerId: sampleUser._id } : null;
    },
  });

  try {
    const validToken = createUnsubscribeToken({
      email: "alice@acme.com",
      ownerId: sampleUser._id,
      campaignId: "665200000000000000000201",
    });
    assert.deepEqual(verifyUnsubscribeToken(validToken), {
      email: "alice@acme.com",
      ownerId: sampleUser._id,
      organizationId: null,
      campaignId: "665200000000000000000201",
    });

    const tokenRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/unsubscribe",
      body: {
        email: "ALICE@ACME.COM",
        token: validToken,
        campaignId: "665200000000000000000201",
        reason: "Too many emails",
      },
    });
    assert.equal(tokenRes.status, 200);
    assert.equal(tokenRes.json?.success, true);
    assert.equal(upsertCall?.filter?.ownerId, sampleUser._id);
    assert.equal(upsertCall?.filter?.email, "alice@acme.com");
    assert.equal(upsertCall?.update?.$set?.unsubscribed, true);
    assert.equal(upsertCall?.update?.$set?.unsubscribeReason, "Too many emails");
    assert.equal(upsertCall?.options?.upsert, true);

    const badTokenRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/unsubscribe",
      body: { email: "alice@acme.com", token: "tampered.token" },
    });
    assert.equal(badTokenRes.status, 400);

    const mismatchTokenRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/unsubscribe",
      body: { email: "other@acme.com", token: validToken },
    });
    assert.equal(mismatchTokenRes.status, 400);

    upsertCall = null;
    const campaignRes = await invokeApp({
      method: "POST",
      url: "/api/campaigns/unsubscribe",
      body: {
        email: "bob@acme.com",
        campaignId: "665200000000000000000201",
        reason: "Not relevant",
      },
    });
    assert.equal(campaignRes.status, 200);
    assert.equal(upsertCall?.filter?.ownerId, sampleUser._id);
    assert.equal(upsertCall?.filter?.email, "bob@acme.com");

    const emailOnlyRes = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/unsubscribe",
      body: { email: "carol@acme.com", reason: "Other" },
    });
    assert.equal(emailOnlyRes.status, 200);
    assert.equal(updateManyCall?.filter?.email, "carol@acme.com");
    assert.equal(updateManyCall?.update?.$set?.unsubscribed, true);
    assert.equal(updateManyCall?.update?.$set?.unsubscribeReason, "Other");
  } finally {
    CampaignLead.findOneAndUpdate = originals.findOneAndUpdate;
    CampaignLead.updateMany = originals.updateMany;
    EmailCampaign.findById = originals.findById;
  }
});

test("POST /api/campaigns/send handles >10kb payload, dedupes, skips unsubscribed, merges unsubscribe_url, and sets List-Unsubscribe header", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originalFetch = globalThis.fetch;
  const originalCreate = EmailCampaign.create;
  const originalFindByIdAndUpdate = EmailCampaign.findByIdAndUpdate;
  const originalLeadFind = CampaignLead.find;
  const prevBrevoKey = process.env.BREVO_API_KEY;
  const prevSmtpHost = process.env.SMTP_HOST;
  const prevMailHost = process.env.MAIL_HOST;
  process.env.BREVO_API_KEY = "xkeysib-test-key";
  delete process.env.SMTP_HOST;
  delete process.env.MAIL_HOST;

  CampaignLead.find = () => ({
    select() { return this; },
    async lean() {
      return [{ email: "unsub@acme.com" }];
    },
  });

  const sentBodies = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    sentBodies.push(body);
    if (body.to[0].email === "fail@acme.com") {
      return new Response(JSON.stringify({ message: "Mailbox unavailable" }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ messageId: "<brevo-ok>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  let createdInitial = null;
  EmailCampaign.create = async (payload) => {
    createdInitial = payload;
    return { _id: "665200000000000000000201", ...payload };
  };
  EmailCampaign.findByIdAndUpdate = async (id, update) => ({
    _id: id,
    ...createdInitial,
    ...update,
  });

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const padding = "<!-- " + "x".repeat(12000) + " -->";
    const res = await invokeApp({
      method: "POST",
      url: "/api/campaigns/send",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        campaignTitle: "December Promo",
        subject: "Hi {{name}} at {{business_name}}",
        htmlContent: `<p>Offer for {{name}} (${padding}) <a href="{{unsubscribe_url}}">Unsubscribe</a></p>`,
        recipients: [
          { name: "Alice", email: "alice@acme.com", businessName: "Alice Co" },
          { name: "Unsub", email: "UNSUB@ACME.COM", businessName: "Opt Out Co" },
          { name: "", email: "fail@acme.com", businessName: "" },
          { name: "Duplicate", email: "ALICE@ACME.COM", businessName: "Dup" },
          { name: "Bad", email: "not-an-email" },
        ],
      },
    });

    assert.equal(res.status, 201);
    assert.equal(createdInitial.ownerId, sampleUser._id);
    assert.equal(createdInitial.total, 3);
    assert.equal(res.json?.data?.status, "Completed");
    assert.equal(res.json?.data?.sent, 1);
    assert.equal(res.json?.data?.failed, 1);
    assert.equal(res.json?.data?.skipped, 1);
    assert.equal(res.json?.data?.recipients?.[1]?.status, "Skipped");
    assert.equal(res.json?.data?.recipients?.[1]?.detail, "Skipped: recipient unsubscribed");

    const aliceBody = sentBodies.find((b) => b.to[0].email === "alice@acme.com");
    assert.ok(aliceBody);
    assert.equal(sentBodies.some((b) => b.to[0].email === "unsub@acme.com"), false);
    assert.match(
      aliceBody.htmlContent,
      /https:\/\/mail\.jervix\.com\/unsubscribe\?email=alice%40acme\.com/,
    );
    assert.match(aliceBody.htmlContent, /token=/);
    assert.match(aliceBody.htmlContent, /campaignId=665200000000000000000201/);
    assert.equal(aliceBody.htmlContent.includes("{{unsubscribe_url}}"), false);
    assert.equal(aliceBody.htmlContent.includes("localhost"), false);
    assert.match(
      aliceBody.headers?.["List-Unsubscribe"] || "",
      /^<https:\/\/mail\.jervix\.com\/unsubscribe\?email=alice%40acme\.com.*>$/,
    );
    assert.equal(aliceBody.headers?.["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  } finally {
    restoreUser();
    globalThis.fetch = originalFetch;
    EmailCampaign.create = originalCreate;
    EmailCampaign.findByIdAndUpdate = originalFindByIdAndUpdate;
    CampaignLead.find = originalLeadFind;
    if (prevBrevoKey !== undefined) process.env.BREVO_API_KEY = prevBrevoKey;
    if (prevSmtpHost !== undefined) process.env.SMTP_HOST = prevSmtpHost;
    if (prevMailHost !== undefined) process.env.MAIL_HOST = prevMailHost;
  }
});

test("buildUnsubscribeUrl defaults to https://mail.jervix.com and refuses localhost in production", () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevOrigin = process.env.FRONTEND_ORIGIN;
  const prevUrl = process.env.FRONTEND_URL;
  const prevUnsub = process.env.UNSUBSCRIBE_BASE_URL;

  try {
    delete process.env.FRONTEND_ORIGIN;
    delete process.env.FRONTEND_URL;
    delete process.env.UNSUBSCRIBE_BASE_URL;
    process.env.NODE_ENV = "test";

    const fallbackUrl = buildUnsubscribeUrl({
      email: "User@Example.com",
      token: "tok.sig",
      campaignId: "camp123",
    });
    assert.equal(
      fallbackUrl,
      "https://mail.jervix.com/unsubscribe?email=user%40example.com&token=tok.sig&campaignId=camp123",
    );

    process.env.NODE_ENV = "production";
    process.env.FRONTEND_ORIGIN = "http://localhost:5173";
    process.env.UNSUBSCRIBE_BASE_URL = "http://localhost:4173";
    const prodSafeUrl = buildUnsubscribeUrl({
      email: "alice@acme.com",
      token: "tok.sig",
      campaignId: "camp123",
    });
    assert.equal(
      prodSafeUrl,
      "https://mail.jervix.com/unsubscribe?email=alice%40acme.com&token=tok.sig&campaignId=camp123",
    );
    assert.equal(prodSafeUrl.includes("localhost"), false);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevOrigin !== undefined) process.env.FRONTEND_ORIGIN = prevOrigin;
    else delete process.env.FRONTEND_ORIGIN;
    if (prevUrl !== undefined) process.env.FRONTEND_URL = prevUrl;
    else delete process.env.FRONTEND_URL;
    if (prevUnsub !== undefined) process.env.UNSUBSCRIBE_BASE_URL = prevUnsub;
    else delete process.env.UNSUBSCRIBE_BASE_URL;
  }
});

test("GET /api/v1/campaigns/history and /history/:id return workspace logs and 404 when missing", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originalFind = EmailCampaign.find;
  const originalFindOne = EmailCampaign.findOne;

  const sampleCampaign = {
    _id: "665200000000000000000201",
    campaignTitle: "December Promo",
    total: 2,
    sent: 2,
    failed: 0,
    status: "Completed",
    sentAt: "2026-12-20T10:00:00.000Z",
  };

  let capturedFilter = null;
  EmailCampaign.find = (filter) => {
    capturedFilter = filter;
    return {
      sort() { return this; },
      async lean() { return [sampleCampaign]; },
    };
  };
  EmailCampaign.findOne = (filter) => ({
    async lean() {
      return filter._id === "665200000000000000000201" && filter.ownerId === sampleUser._id
        ? sampleCampaign
        : null;
    },
  });

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const listRes = await invokeApp({ method: "GET", url: "/api/v1/campaigns/history", headers });
    assert.equal(listRes.status, 200);
    assert.equal(capturedFilter?.ownerId, sampleUser._id);
    assert.equal(listRes.json?.data?.[0]?.id, "665200000000000000000201");

    const oneRes = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/history/665200000000000000000201",
      headers,
    });
    assert.equal(oneRes.status, 200);
    assert.equal(oneRes.json?.data?.date, "2026-12-20T10:00:00.000Z");

    const missingRes = await invokeApp({
      method: "GET",
      url: "/api/v1/campaigns/history/665200000000000000000999",
      headers,
    });
    assert.equal(missingRes.status, 404);
  } finally {
    restoreUser();
    EmailCampaign.find = originalFind;
    EmailCampaign.findOne = originalFindOne;
  }
});
