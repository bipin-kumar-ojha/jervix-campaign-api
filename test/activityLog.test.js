import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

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
const {
  ActivityLog,
  ACTIVITY_LOG_CATEGORIES,
  ACTIVITY_LOG_STATUSES,
} = await import("../src/models/activityLog.model.js");
const { sanitizeMetadata } = await import("../src/services/activityLog.service.js");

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
  _id: "665200000000000000009101",
  name: "Jervix Super Admin",
  email: "info@jervix.com",
  companyName: "Jervix Technologies",
  organizationId: "665200000000000000008101",
  role: "admin",
  isSuperAdmin: true,
  approvalStatus: "approved",
  tokenVersion: 0,
};

const regularAdminUser = {
  ...superAdminUser,
  _id: "665200000000000000009103",
  email: "other-admin@acme.com",
  role: "admin",
  isSuperAdmin: false,
};

const ownerUser = {
  ...superAdminUser,
  _id: "665200000000000000009102",
  email: "owner@acme.com",
  role: "owner",
  isSuperAdmin: false,
};

const makeFindChain = (docs) => ({
  select() { return this; },
  sort() { return this; },
  skip() { return this; },
  limit() { return this; },
  lean: async () => docs,
  then(resolve, reject) { return Promise.resolve(docs).then(resolve, reject); },
});

test("ActivityLog schema uses campaign_activity_logs collection, expected enums, defaults, and indexes", () => {
  assert.equal(ActivityLog.collection.name, "campaign_activity_logs");
  assert.deepEqual(ACTIVITY_LOG_STATUSES, ["success", "failure", "blocked"]);
  assert.ok(ACTIVITY_LOG_CATEGORIES.includes("auth"));
  assert.ok(ACTIVITY_LOG_CATEGORIES.includes("admin"));
  assert.ok(ACTIVITY_LOG_CATEGORIES.includes("campaign"));
  assert.ok(ACTIVITY_LOG_CATEGORIES.includes("follow_up"));

  const doc = new ActivityLog({ action: "LOGIN_SUCCESS" });
  assert.equal(doc.validateSync(), undefined);
  assert.equal(doc.status, "success");
  assert.equal(doc.category, "system");
  assert.equal(doc.isSuperAdmin, false);

  const indexes = ActivityLog.schema.indexes();
  assert.ok(indexes.some(([keys]) => keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) => keys.category === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) => keys.status === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) => keys.action === 1 && keys.createdAt === -1));
  assert.ok(indexes.some(([keys]) => keys.organizationId === 1 && keys.createdAt === -1));
});

test("sanitizeMetadata redacts sensitive keys recursively and converts ObjectId/Date", () => {
  const oid = new mongoose.Types.ObjectId("665200000000000000000099");
  const now = new Date("2026-12-23T10:00:00.000Z");

  const result = sanitizeMetadata({
    email: "user@example.com",
    password: "secret-password",
    nested: {
      accessToken: "jwt-123",
      refreshToken: "ref-456",
      authorization: "Bearer abc",
      secret: "top-secret",
      brevo_api_key: "xkeysib-123",
      ok: true,
    },
    items: [{ token: "tok-1", name: "Item 1" }],
    oid,
    now,
  });

  assert.equal(result.email, "user@example.com");
  assert.equal(result.password, "[REDACTED]");
  assert.equal(result.nested.accessToken, "[REDACTED]");
  assert.equal(result.nested.refreshToken, "[REDACTED]");
  assert.equal(result.nested.authorization, "[REDACTED]");
  assert.equal(result.nested.secret, "[REDACTED]");
  assert.equal(result.nested.brevo_api_key, "[REDACTED]");
  assert.equal(result.nested.ok, true);
  assert.equal(result.items[0].token, "[REDACTED]");
  assert.equal(result.items[0].name, "Item 1");
  assert.equal(result.oid, "665200000000000000000099");
  assert.equal(result.now, "2026-12-23T10:00:00.000Z");
});

test("Activity log endpoints reject unauthenticated (401) and non-superadmin users (403) and record forbidden attempt", async () => {
  const origFindOne = User.findOne;
  const origCreate = ActivityLog.create;
  const captured = [];

  ActivityLog.create = async (doc) => {
    captured.push(doc);
    return doc;
  };

  try {
    for (const url of [
      "/api/v1/admin/logs",
      "/api/v1/admin/activity-logs",
      "/api/v1/auth/logs",
      "/api/v1/auth/activity-logs",
    ]) {
      const unauth = await invokeApp({ method: "GET", url });
      assert.equal(unauth.status, 401, `${url} should return 401 without token`);
    }

    for (const account of [ownerUser, regularAdminUser]) {
      User.findOne = () => makeFindChain(account);
      const token = signAccessToken(account._id);
      for (const url of [
        "/api/v1/admin/logs",
        "/api/v1/admin/activity-logs",
        "/api/v1/auth/logs",
        "/api/v1/auth/activity-logs",
      ]) {
        const res = await invokeApp({
          method: "GET",
          url,
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 403, `${url} should forbid ${account.email}`);
      }
    }

    // Fire-and-forget logActivity calls resolve on microtask queue
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(captured.some((entry) => entry.action === "AUTH_FORBIDDEN_SUPERADMIN"));
    assert.ok(captured.every((entry) => entry.status === "blocked"));
  } finally {
    User.findOne = origFindOne;
    ActivityLog.create = origCreate;
  }
});

test("Superadmin can fetch filtered, paginated activity logs with summary counts from both admin and auth routes", async () => {
  const origFindOne = User.findOne;
  const origFind = ActivityLog.find;
  const origCount = ActivityLog.countDocuments;

  const sampleLog = {
    _id: "665200000000000000007701",
    user: "665200000000000000009102",
    organizationId: "665200000000000000008102",
    userEmail: "alice@example.com",
    userName: "Alice",
    userRole: "owner",
    isSuperAdmin: false,
    action: "LOGIN_FAILED",
    category: "auth",
    status: "failure",
    resource: "Auth",
    resourceId: null,
    description: "Failed login attempt — wrong password (alice@example.com)",
    method: "POST",
    path: "/api/v1/auth/login",
    statusCode: 401,
    requestId: "req-1",
    metadata: { email: "alice@example.com", reason: "invalid_password" },
    ip: "203.0.113.10",
    userAgent: "Mozilla/5.0",
    createdAt: new Date("2026-12-23T12:00:00.000Z"),
    updatedAt: new Date("2026-12-23T12:00:00.000Z"),
  };

  let lastFindFilter = null;
  let capturedSort = null;
  let capturedSkip = null;
  let capturedLimit = null;

  User.findOne = () => makeFindChain(superAdminUser);
  ActivityLog.find = (filter) => {
    lastFindFilter = filter;
    return {
      sort(s) { capturedSort = s; return this; },
      skip(n) { capturedSkip = n; return this; },
      limit(n) { capturedLimit = n; return this; },
      lean: async () => [sampleLog],
    };
  };
  ActivityLog.countDocuments = async (q = {}) => {
    const keys = Object.keys(q);
    if (keys.length === 0) return 8;
    if (q.action === "LOGIN_FAILED" && q.status === "failure" && q.category === "auth") return 2;
    if (q.action === "LOGIN_SUCCESS") return 4;
    if (q.action === "LOGIN_FAILED") return 2;
    if (q.status === "success") return 5;
    if (q.status === "failure") return 2;
    if (q.status === "blocked") return 1;
    return 8;
  };

  try {
    const token = signAccessToken(superAdminUser._id);
    const res = await invokeApp({
      method: "GET",
      url:
        "/api/v1/admin/logs?page=2&limit=10&category=auth&status=failure" +
        "&action=LOGIN_FAILED&email=alice&organizationId=665200000000000000008102" +
        "&userId=665200000000000000009102&search=wrong" +
        "&startDate=2026-12-01&endDate=2026-12-23",
      headers: { Authorization: `Bearer ${token}` },
    });

    assert.equal(res.status, 200);
    assert.equal(res.json.success, true);
    assert.equal(res.json.logs.length, 1);
    assert.equal(res.json.data.length, 1);
    assert.equal(res.json.logs[0].action, "LOGIN_FAILED");
    assert.equal(res.json.logs[0].userEmail, "alice@example.com");
    assert.equal(res.json.logs[0].ip, "203.0.113.10");

    assert.deepEqual(res.json.summary, {
      total: 8,
      success: 5,
      failure: 2,
      blocked: 1,
      loginFailed: 2,
      loginSuccess: 4,
    });
    assert.deepEqual(res.json.pagination, {
      page: 2,
      limit: 10,
      total: 2,
      totalPages: 1,
    });

    assert.equal(lastFindFilter.action, "LOGIN_FAILED");
    assert.equal(lastFindFilter.category, "auth");
    assert.equal(lastFindFilter.status, "failure");
    assert.equal(String(lastFindFilter.organizationId), "665200000000000000008102");
    assert.equal(String(lastFindFilter.user), "665200000000000000009102");
    assert.ok(Array.isArray(lastFindFilter.$or));
    assert.equal(lastFindFilter.createdAt.$lte.toISOString(), "2026-12-23T23:59:59.999Z");
    assert.deepEqual(capturedSort, { createdAt: -1 });
    assert.equal(capturedSkip, 10);
    assert.equal(capturedLimit, 10);

    // Alias route under /api/v1/auth/logs (unfiltered summary)
    const authAlias = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/logs",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(authAlias.status, 200);
    assert.equal(authAlias.json.logs.length, 1);
    assert.deepEqual(authAlias.json.summary, {
      total: 8,
      success: 5,
      failure: 2,
      blocked: 1,
      loginFailed: 2,
      loginSuccess: 4,
    });

    // Validation errors
    const badStatus = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/logs?status=bogus",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(badStatus.status, 400);

    const badOrg = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/logs?organizationId=not-an-id",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(badOrg.status, 400);

    const badLimit = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/logs?limit=500",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(badLimit.status, 400);
  } finally {
    User.findOne = origFindOne;
    ActivityLog.find = origFind;
    ActivityLog.countDocuments = origCount;
  }
});

test("Login, profile view, logout, and rate-limited login attempts write sanitized ActivityLog entries", async () => {
  const origFindOne = User.findOne;
  const origUpdateOne = User.updateOne;
  const origCreate = ActivityLog.create;
  const captured = [];

  ActivityLog.create = async (doc) => {
    captured.push(doc);
    return doc;
  };
  User.updateOne = async () => ({ acknowledged: true });

  const mockUser = {
    _id: "665200000000000000009111",
    name: "Bob Builder",
    email: "bob-activity@example.com",
    companyName: "Bob Co",
    organizationId: "665200000000000000008111",
    role: "owner",
    isSuperAdmin: false,
    approvalStatus: "approved",
    tokenVersion: 0,
    loginAttempts: 0,
    lockUntil: null,
    isLocked: () => false,
    comparePassword: async (pw) => pw === "CorrectPass123!",
    incrementLoginAttempts: async function () { this.loginAttempts += 1; },
  };

  try {
    // 1. Unknown email login failure
    User.findOne = () => makeFindChain(null);
    const missing = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "ghost-activity@example.com", password: "SecretPassword99!" },
    });
    assert.equal(missing.status, 401);

    // 2. Wrong password failure
    User.findOne = () => makeFindChain(mockUser);
    const wrong = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "bob-activity@example.com", password: "WrongPassword!" },
    });
    assert.equal(wrong.status, 401);

    // 3. Successful login
    const ok = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "bob-activity@example.com", password: "CorrectPass123!" },
    });
    assert.equal(ok.status, 200);
    const token = ok.json.accessToken;

    // 4. Profile viewed (/me)
    const me = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(me.status, 200);

    // 5. Logout
    const out = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(out.status, 200);

    // 6. Rate limiter triggered on 6th failed attempt for same email
    User.findOne = () => makeFindChain(null);
    const rateEmail = "ratelimit-log-test@example.com";
    for (let i = 0; i < 5; i += 1) {
      const r = await invokeApp({
        method: "POST",
        url: "/api/v1/auth/login",
        body: { email: rateEmail, password: "bad" },
      });
      assert.equal(r.status, 401);
    }
    const blocked = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: rateEmail, password: "bad" },
    });
    assert.equal(blocked.status, 429);

    await new Promise((resolve) => setImmediate(resolve));

    const actions = captured.map((e) => e.action);
    assert.ok(actions.includes("LOGIN_FAILED"));
    assert.ok(actions.includes("LOGIN_SUCCESS"));
    assert.ok(actions.includes("PROFILE_VIEWED"));
    assert.ok(actions.includes("LOGOUT"));
    assert.ok(actions.includes("LOGIN_RATE_LIMITED"));

    // Verify no plaintext passwords ever appear in stored log metadata or descriptions
    const serialized = JSON.stringify(captured);
    assert.ok(!serialized.includes("SecretPassword99!"));
    assert.ok(!serialized.includes("WrongPassword!"));
    assert.ok(!serialized.includes("CorrectPass123!"));
  } finally {
    User.findOne = origFindOne;
    User.updateOne = origUpdateOne;
    ActivityLog.create = origCreate;
  }
});
