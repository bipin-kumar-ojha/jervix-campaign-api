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

const adminUser = {
  _id: "665200000000000000009001",
  name: "Platform Admin",
  email: "admin@jervix.com",
  companyName: "Jervix Technologies",
  role: "admin",
  approvalStatus: "approved",
  tokenVersion: 0,
};

const ownerUser = {
  ...adminUser,
  _id: "665200000000000000009002",
  email: "owner@acme.com",
  role: "owner",
};

test("Admin approval endpoints enforce 401 unauthenticated and 403 non-admin", async () => {
  const originalFindOne = User.findOne;
  const endpoints = [
    { method: "GET", url: "/api/v1/admin/users?status=pending" },
    {
      method: "PATCH",
      url: "/api/v1/admin/users/665200000000000000009100/approval",
      body: { status: "approved" },
    },
  ];

  try {
    for (const ep of endpoints) {
      const res = await invokeApp(ep);
      assert.equal(res.status, 401);
    }

    User.findOne = () => ({
      select() { return this; },
      async lean() { return ownerUser; },
    });

    const ownerToken = signAccessToken(ownerUser._id, 0);
    for (const ep of endpoints) {
      const res = await invokeApp({
        ...ep,
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert.equal(res.status, 403);
    }
  } finally {
    User.findOne = originalFindOne;
  }
});

test("GET /api/v1/admin/users filters by status and includes legacy users under approved", async () => {
  const originals = {
    findOne: User.findOne,
    find: User.find,
  };

  let capturedFilter = null;
  User.findOne = () => ({
    select() { return this; },
    async lean() { return adminUser; },
  });
  User.find = (filter) => {
    capturedFilter = filter;
    return {
      select() { return this; },
      sort() { return this; },
      async lean() {
        return [
          {
            _id: "665200000000000000009100",
            name: "New Signup",
            email: "new@client.com",
            companyName: "Client Co",
            role: "owner",
            approvalStatus: "pending",
            isActive: true,
          },
        ];
      },
    };
  };

  try {
    const token = signAccessToken(adminUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const pendingRes = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/users?status=pending",
      headers,
    });
    assert.equal(pendingRes.status, 200);
    assert.equal(capturedFilter?.isDeleted, false);
    assert.equal(capturedFilter?.approvalStatus, "pending");
    assert.equal(pendingRes.json?.data?.[0]?.approvalStatus, "pending");

    const approvedRes = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/users?status=approved",
      headers,
    });
    assert.equal(approvedRes.status, 200);
    assert.ok(Array.isArray(capturedFilter?.$or));
    assert.equal(capturedFilter.$or.some((c) => c.approvalStatus === "approved"), true);

    const badStatus = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/users?status=invalid",
      headers,
    });
    assert.equal(badStatus.status, 400);
  } finally {
    User.findOne = originals.findOne;
    User.find = originals.find;
  }
});

test("PATCH /api/v1/admin/users/:id/approval approves with email confirmation and rejects with session revocation", async () => {
  const originals = {
    findOne: User.findOne,
    findOneAndUpdate: User.findOneAndUpdate,
    fetch: globalThis.fetch,
  };

  const targetUser = {
    _id: "665200000000000000009100",
    name: "Neha Singh",
    email: "neha@delta.io",
    companyName: "Delta Corp",
    role: "owner",
    approvalStatus: "pending",
    isActive: true,
  };

  let capturedUpdate = null;
  const emailRequests = [];

  User.findOne = (filter) => ({
    select() { return this; },
    async lean() {
      if (filter._id === adminUser._id) return adminUser;
      if (filter._id === targetUser._id) return targetUser;
      return null;
    },
  });
  User.findOneAndUpdate = (filter, update) => {
    capturedUpdate = update;
    return {
      select() { return this; },
      async lean() {
        return {
          ...targetUser,
          ...update.$set,
        };
      },
    };
  };
  globalThis.fetch = async (url, options) => {
    emailRequests.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ messageId: "<approved-email>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const token = signAccessToken(adminUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const badRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/admin/users/${targetUser._id}/approval`,
      headers,
      body: { status: "pending" },
    });
    assert.equal(badRes.status, 400);

    const missingRes = await invokeApp({
      method: "PATCH",
      url: "/api/v1/admin/users/665200000000000000009999/approval",
      headers,
      body: { status: "approved" },
    });
    assert.equal(missingRes.status, 404);

    const approveRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/admin/users/${targetUser._id}/approval`,
      headers,
      body: { status: "approved" },
    });
    await new Promise((r) => setImmediate(r));

    assert.equal(approveRes.status, 200);
    assert.equal(capturedUpdate?.$set?.approvalStatus, "approved");
    assert.ok(capturedUpdate?.$set?.approvedAt instanceof Date);
    assert.equal(String(capturedUpdate?.$set?.approvedBy), adminUser._id);
    assert.equal(approveRes.json?.data?.approvalStatus, "approved");
    assert.equal(emailRequests.length, 1);
    assert.equal(emailRequests[0].body.to[0].email, "neha@delta.io");
    assert.match(emailRequests[0].body.htmlContent, /\/login/);

    const rejectRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/admin/users/${targetUser._id}/approval`,
      headers,
      body: { status: "rejected" },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(capturedUpdate?.$set?.approvalStatus, "rejected");
    assert.equal(capturedUpdate?.$set?.approvedAt, null);
    assert.equal(String(capturedUpdate?.$set?.approvedBy), adminUser._id);
    assert.equal(capturedUpdate?.$inc?.tokenVersion, 1);
    assert.deepEqual(capturedUpdate?.$set?.sessions, []);
  } finally {
    User.findOne = originals.findOne;
    User.findOneAndUpdate = originals.findOneAndUpdate;
    globalThis.fetch = originals.fetch;
  }
});
