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
const {
  ClientFollowUp,
  FOLLOW_UP_CHANNELS,
  FOLLOW_UP_OUTCOMES,
} = await import("../src/models/clientFollowUp.model.js");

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
  tokenVersion: 0,
};

test("ClientFollowUp schema uses separate collection, optional email, enums, defaults, and required indexes", () => {
  assert.equal(ClientFollowUp.collection.name, "client_follow_ups");
  assert.deepEqual(FOLLOW_UP_CHANNELS, [
    "Phone Call",
    "WhatsApp",
    "Email",
    "Instagram",
    "LinkedIn",
    "In-Person Visit",
    "Other",
  ]);
  assert.deepEqual(FOLLOW_UP_OUTCOMES, [
    "Interested",
    "Follow-Up Needed",
    "Proposal Sent",
    "Converted",
    "Not Interested",
  ]);

  const doc = new ClientFollowUp({
    user: sampleUser._id,
    businessName: "  Spice Garden  ",
    contactPerson: "  Amit Shah  ",
    visitDate: "2026-12-21",
    remarks: "  Met on Instagram DM  ",
  });
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.channel, "Phone Call");
  assert.equal(doc.outcome, "Follow-Up Needed");
  assert.equal(doc.email, "");
  assert.equal(doc.socialLink, "");
  assert.equal(doc.followUpCompleted, false);
  assert.equal(doc.movedToContacts, false);
  assert.deepEqual(doc.logs, []);

  const indexes = ClientFollowUp.schema.indexes();
  assert.ok(indexes.some(([keys]) => keys.user === 1 && keys.visitDate === -1));
  assert.ok(indexes.some(([keys]) => keys.user === 1 && keys.followUpDate === 1));
  assert.equal(
    indexes.some(([keys, opts]) => keys.email === 1 && opts?.unique),
    false,
  );
});

test("Follow-up routes enforce authentication (401)", async () => {
  const endpoints = [
    { method: "GET", url: "/api/v1/follow-ups" },
    { method: "POST", url: "/api/v1/follow-ups", body: { businessName: "A", contactPerson: "B", remarks: "C" } },
    { method: "PUT", url: "/api/v1/follow-ups/665200000000000000000801", body: { followUpCompleted: true } },
    { method: "POST", url: "/api/v1/follow-ups/665200000000000000000801/logs", body: { note: "Called again" } },
    { method: "DELETE", url: "/api/v1/follow-ups/665200000000000000000801" },
  ];

  for (const ep of endpoints) {
    const res = await invokeApp(ep);
    assert.equal(res.status, 401, `Expected 401 for ${ep.method} ${ep.url}`);
  }
});

test("GET/POST/PUT/DELETE /api/v1/follow-ups enforce user scoping, default visitDate, and initial log seeding", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originals = {
    find: ClientFollowUp.find,
    create: ClientFollowUp.create,
    findOneAndUpdate: ClientFollowUp.findOneAndUpdate,
    findOneAndDelete: ClientFollowUp.findOneAndDelete,
  };

  let capturedFilter = null;
  let capturedSort = null;
  let createdPayload = null;
  let updatedCall = null;

  ClientFollowUp.find = (filter) => {
    capturedFilter = filter;
    return {
      sort(arg) {
        capturedSort = arg;
        return this;
      },
      async lean() {
        return [
          {
            _id: "665200000000000000000801",
            user: sampleUser._id,
            businessName: "Spice Garden",
            contactPerson: "Amit Shah",
            channel: "Instagram",
            socialLink: "@spicegarden",
            phone: "",
            email: "",
            location: "Jaipur",
            category: "Restaurant",
            website: "",
            visitDate: "2026-12-21",
            visitedBy: "Rohan",
            outcome: "Interested",
            remarks: "Asked for pricing",
            followUpDate: "2026-12-24",
            followUpNote: "",
            followUpCompleted: false,
            movedToContacts: false,
            logs: [],
          },
        ];
      },
    };
  };

  ClientFollowUp.create = async (payload) => {
    createdPayload = payload;
    return {
      _id: "665200000000000000000802",
      ...payload,
      logs: payload.logs.map((log, i) => ({ _id: `66520000000000000000090${i}`, ...log })),
      createdAt: "2026-12-21T10:00:00.000Z",
      updatedAt: "2026-12-21T10:00:00.000Z",
    };
  };

  ClientFollowUp.findOneAndUpdate = async (filter, update) => {
    updatedCall = { filter, update };
    if (filter._id !== "665200000000000000000801" || filter.user !== sampleUser._id) {
      return null;
    }
    return {
      _id: filter._id,
      user: filter.user,
      businessName: "Spice Garden",
      contactPerson: "Amit Shah",
      channel: "Instagram",
      outcome: "Converted",
      visitDate: "2026-12-21",
      remarks: "Asked for pricing",
      ...update.$set,
    };
  };

  ClientFollowUp.findOneAndDelete = async (filter) =>
    filter._id === "665200000000000000000801" && filter.user === sampleUser._id
      ? { _id: filter._id }
      : null;

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const listRes = await invokeApp({ method: "GET", url: "/api/v1/follow-ups", headers });
    assert.equal(listRes.status, 200);
    assert.equal(capturedFilter?.user, sampleUser._id);
    assert.deepEqual(capturedSort, { visitDate: -1, createdAt: -1 });
    assert.equal(listRes.json?.data?.[0]?.id, "665200000000000000000801");

    const badCreate = await invokeApp({
      method: "POST",
      url: "/api/v1/follow-ups",
      headers,
      body: { businessName: "No Remarks", contactPerson: "Test", remarks: "" },
    });
    assert.equal(badCreate.status, 400);

    const createRes = await invokeApp({
      method: "POST",
      url: "/api/v1/follow-ups",
      headers,
      body: {
        businessName: "Urban Fit Studio",
        contactPerson: "Karan",
        channel: "LinkedIn",
        socialLink: "https://linkedin.com/in/karan",
        outcome: "Interested",
        remarks: "Initial DM outreach",
        visitedBy: "Rohan",
        followUpDate: "2026-12-25",
      },
    });
    assert.equal(createRes.status, 201);
    assert.equal(createdPayload.user, sampleUser._id);
    assert.match(createdPayload.visitDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(createdPayload.email, "");
    assert.equal(createdPayload.logs.length, 1);
    assert.equal(createdPayload.logs[0].note, "Initial DM outreach");
    assert.equal(createdPayload.logs[0].channel, "LinkedIn");
    assert.equal(createdPayload.logs[0].outcome, "Interested");
    assert.equal(createdPayload.logs[0].nextFollowUpDate, "2026-12-25");
    assert.equal(createdPayload.logs[0].addedBy, "Rohan");
    assert.equal(createRes.json?.data?.id, "665200000000000000000802");

    const updateRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/follow-ups/665200000000000000000801",
      headers,
      body: {
        followUpCompleted: true,
        movedToContacts: true,
        movedAt: "2026-12-21T12:00:00.000Z",
        movedLeadId: "665200000000000000000030",
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updatedCall?.filter?.user, sampleUser._id);
    assert.equal(updateRes.json?.data?.movedToContacts, true);
    assert.equal(updateRes.json?.data?.movedLeadId, "665200000000000000000030");

    const updateEmpty = await invokeApp({
      method: "PUT",
      url: "/api/v1/follow-ups/665200000000000000000801",
      headers,
      body: {},
    });
    assert.equal(updateEmpty.status, 400);

    const updateMissing = await invokeApp({
      method: "PUT",
      url: "/api/v1/follow-ups/665200000000000000000999",
      headers,
      body: { outcome: "Converted" },
    });
    assert.equal(updateMissing.status, 404);

    const delMissing = await invokeApp({
      method: "DELETE",
      url: "/api/v1/follow-ups/665200000000000000000999",
      headers,
    });
    assert.equal(delMissing.status, 404);

    const delOk = await invokeApp({
      method: "DELETE",
      url: "/api/v1/follow-ups/665200000000000000000801",
      headers,
    });
    assert.equal(delOk.status, 200);
    assert.equal(delOk.json?.message, "Follow-up record deleted");
  } finally {
    restoreUser();
    ClientFollowUp.find = originals.find;
    ClientFollowUp.create = originals.create;
    ClientFollowUp.findOneAndUpdate = originals.findOneAndUpdate;
    ClientFollowUp.findOneAndDelete = originals.findOneAndDelete;
  }
});

test("POST /api/v1/follow-ups/:id/logs prepends log entry and syncs parent fields", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originalFindOne = ClientFollowUp.findOne;

  let savedCount = 0;
  const mockDoc = {
    _id: "665200000000000000000801",
    user: sampleUser._id,
    businessName: "Spice Garden",
    contactPerson: "Amit Shah",
    channel: "Phone Call",
    outcome: "Follow-Up Needed",
    visitDate: "2026-12-20",
    remarks: "Initial call",
    followUpDate: "2026-12-21",
    followUpNote: "Old note",
    followUpCompleted: true,
    logs: [
      { _id: "665200000000000000000901", date: new Date("2026-12-20T09:00:00Z"), note: "Initial call" },
    ],
    async save() {
      savedCount += 1;
    },
  };

  ClientFollowUp.findOne = async (filter) =>
    filter._id === "665200000000000000000801" && filter.user === sampleUser._id ? mockDoc : null;

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const missingRes = await invokeApp({
      method: "POST",
      url: "/api/v1/follow-ups/665200000000000000000999/logs",
      headers,
      body: { note: "Follow up" },
    });
    assert.equal(missingRes.status, 404);

    // Rescheduling with nextFollowUpDate resets followUpCompleted to false
    const res1 = await invokeApp({
      method: "POST",
      url: "/api/v1/follow-ups/665200000000000000000801/logs",
      headers,
      body: {
        note: "Sent proposal on WhatsApp",
        channel: "WhatsApp",
        outcome: "Proposal Sent",
        nextFollowUpDate: "2026-12-28",
        addedBy: "Rohan",
      },
    });
    assert.equal(res1.status, 200);
    assert.equal(mockDoc.logs.length, 2);
    assert.equal(mockDoc.logs[0].note, "Sent proposal on WhatsApp");
    assert.equal(mockDoc.channel, "WhatsApp");
    assert.equal(mockDoc.outcome, "Proposal Sent");
    assert.equal(mockDoc.followUpNote, "Sent proposal on WhatsApp");
    assert.equal(mockDoc.followUpDate, "2026-12-28");
    assert.equal(mockDoc.followUpCompleted, false);

    // Explicit followUpCompleted boolean overrides automatic reset
    const res2 = await invokeApp({
      method: "POST",
      url: "/api/v1/follow-ups/665200000000000000000801/logs",
      headers,
      body: {
        note: "Closed deal",
        outcome: "Converted",
        nextFollowUpDate: "",
        followUpCompleted: true,
      },
    });
    assert.equal(res2.status, 200);
    assert.equal(mockDoc.logs.length, 3);
    assert.equal(mockDoc.followUpDate, "");
    assert.equal(mockDoc.followUpCompleted, true);
    assert.equal(mockDoc.channel, "WhatsApp"); // preserved when omitted
    assert.equal(savedCount, 2);
  } finally {
    restoreUser();
    ClientFollowUp.findOne = originalFindOne;
  }
});

test("POST /api/v1/campaigns/leads accepts free-text outreach sources when moving follow-ups to contacts", async () => {
  const restoreUser = mockUserFindOne(sampleUser);
  const originals = {
    findOne: CampaignLead.findOne,
    create: CampaignLead.create,
  };

  CampaignLead.findOne = () => ({ async lean() { return null; } });
  CampaignLead.create = async (payload) => ({ _id: "665200000000000000000050", ...payload });

  try {
    const token = signAccessToken(sampleUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    for (const source of ["LinkedIn", "Instagram", "Phone Call", "WhatsApp", "Email", "In-Person Visit"]) {
      const res = await invokeApp({
        method: "POST",
        url: "/api/v1/campaigns/leads",
        headers,
        body: {
          name: "Lead Name",
          email: `${source.toLowerCase().replace(/[^a-z]/g, "")}@example.com`,
          businessName: "Test Biz",
          source,
          phone: "+91 9876543210",
          location: "Delhi",
          category: "Retail",
          website: "https://example.com",
          groups: ["Outreach"],
        },
      });
      assert.equal(res.status, 201);
      assert.equal(res.json?.data?.source, source);
      assert.deepEqual(res.json?.data?.groups, ["Outreach"]);
    }
  } finally {
    restoreUser();
    CampaignLead.findOne = originals.findOne;
    CampaignLead.create = originals.create;
  }
});
