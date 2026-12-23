import assert from "node:assert/strict";
import crypto from "node:crypto";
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
const { User, APPROVAL_STATUSES } = await import("../src/models/user.model.js");
const { Organization } = await import("../src/models/organization.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");
const { APPROVAL_MESSAGES } = await import("../src/utils/approval.util.js");

AuditLog.create = async () => ({});

const hashToken = (token) => crypto.createHash("sha256").update(token).digest("hex");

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

const signRefreshToken = (userId, rememberMe = true) =>
  jwt.sign(
    { sub: userId, type: "refresh", rm: rememberMe },
    env.jwtRefreshSecret,
    {
      expiresIn: "7d",
      issuer: env.jwtIssuer,
      audience: env.jwtAudience,
      algorithm: "HS256",
    },
  );

test("User schema defines approvalStatus enum, organizationId, and unique partial isSuperAdmin index", () => {
  assert.deepEqual(APPROVAL_STATUSES, ["pending", "approved", "rejected"]);
  const user = new User({
    name: "Rohan",
    email: "rohan@example.com",
    password: "securepassword123",
    companyName: "FinScale Labs",
  });
  assert.equal(user.approvalStatus, "pending");
  assert.equal(user.approvedAt, null);
  assert.equal(user.approvedBy, null);
  assert.equal(user.organizationId, null);
  assert.equal(user.isSuperAdmin, false);

  const superIdx = User.schema.indexes().find(([keys]) => keys.isSuperAdmin === 1);
  assert.ok(superIdx);
  assert.equal(superIdx[1]?.unique, true);
  assert.deepEqual(superIdx[1]?.partialFilterExpression, { isSuperAdmin: true });
});

test("POST /api/v1/auth/register creates organization, saves pending user, returns NO tokens/cookies, and notifies admin", async () => {
  const originals = {
    findOne: User.findOne,
    create: User.create,
    orgCreate: Organization.create,
    orgUpdateOne: Organization.updateOne,
    fetch: globalThis.fetch,
  };

  let createdOrg = null;
  let createdData = null;
  const emailRequests = [];

  Organization.create = async (payload) => {
    createdOrg = { _id: "665200000000000000002001", ...payload };
    return createdOrg;
  };
  Organization.updateOne = async () => ({ acknowledged: true });
  User.findOne = () => ({
    async lean() {
      return null;
    },
  });
  User.create = async (payload) => {
    createdData = payload;
    return {
      _id: "665200000000000000001001",
      ...payload,
      tokenVersion: 0,
      createdAt: new Date("2026-12-20T10:00:00.000Z"),
    };
  };
  globalThis.fetch = async (url, options) => {
    emailRequests.push({ url, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({ messageId: "<admin-notify>" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/register",
      body: {
        name: "Rohan Verma",
        companyName: "FinScale Labs",
        email: "ROHAN@FINSCALELABS.IN",
        password: "securepassword123",
        isSuperAdmin: true, // must be ignored
      },
    });

    await new Promise((r) => setImmediate(r));

    assert.equal(res.status, 201);
    assert.equal(res.json?.success, true);
    assert.equal(res.json?.message, APPROVAL_MESSAGES.PENDING_REGISTER);
    assert.equal(res.json?.token, undefined);
    assert.equal(res.json?.accessToken, undefined);
    assert.equal(res.json?.refreshToken, undefined);
    assert.equal(res.headers["set-cookie"], undefined);
    assert.deepEqual(res.json?.user, {
      name: "Rohan Verma",
      email: "rohan@finscalelabs.in",
      companyName: "FinScale Labs",
      organizationId: "665200000000000000002001",
      isSuperAdmin: false,
      approvalStatus: "pending",
    });
    assert.equal(createdOrg.name, "FinScale Labs");
    assert.equal(createdData.email, "rohan@finscalelabs.in");
    assert.equal(createdData.organizationId, "665200000000000000002001");
    assert.equal(createdData.isSuperAdmin, false);
    assert.equal(createdData.approvalStatus, "pending");
    assert.equal(emailRequests.length, 1);
    assert.equal(emailRequests[0].body.to[0].email, env.adminNotificationEmail);
  } finally {
    User.findOne = originals.findOne;
    User.create = originals.create;
    Organization.create = originals.orgCreate;
    Organization.updateOne = originals.orgUpdateOne;
    globalThis.fetch = originals.fetch;
  }
});

test("POST /api/v1/auth/register rejects duplicate email (409) and weak password (400)", async () => {
  const originalFindOne = User.findOne;

  try {
    const weakRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/register",
      body: {
        name: "Rohan",
        companyName: "FinScale",
        email: "rohan@finscalelabs.in",
        password: "short",
      },
    });
    assert.equal(weakRes.status, 400);

    User.findOne = () => ({
      async lean() {
        return { _id: "665200000000000000001001" };
      },
    });

    const dupRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/register",
      body: {
        name: "Rohan",
        companyName: "FinScale",
        email: "rohan@finscalelabs.in",
        password: "securepassword123",
      },
    });
    assert.equal(dupRes.status, 409);
  } finally {
    User.findOne = originalFindOne;
  }
});

test("POST /api/v1/auth/login blocks pending and rejected users with 403 and allows approved/legacy users", async () => {
  const originals = {
    findOne: User.findOne,
    updateOne: User.updateOne,
  };

  let incremented = false;
  let updatedArgs = null;

  const makeUser = (overrides = {}) => ({
    _id: "665200000000000000001001",
    name: "Rohan Verma",
    email: "rohan@finscalelabs.in",
    companyName: "FinScale Labs",
    role: "owner",
    approvalStatus: "approved",
    approvedAt: new Date("2026-12-20T11:00:00.000Z"),
    defaultSenderName: "FinScale Team",
    defaultSenderEmail: "hello@finscalelabs.in",
    tokenVersion: 2,
    createdAt: new Date("2026-12-20T10:00:00.000Z"),
    isLocked: () => false,
    comparePassword: async (pw) => pw === "correct-password",
    incrementLoginAttempts: async () => {
      incremented = true;
    },
    ...overrides,
  });

  User.updateOne = async (filter, update) => {
    updatedArgs = { filter, update };
    return { acknowledged: true };
  };

  try {
    // Wrong password on pending user still returns 401 before revealing approvalStatus
    User.findOne = () => ({ async select() { return makeUser({ approvalStatus: "pending" }); } });
    const wrongRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "wrong-password" },
    });
    assert.equal(wrongRes.status, 401);
    assert.equal(incremented, true);

    // Pending user with correct password -> 403, no token/cookies
    const pendingRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "correct-password" },
    });
    assert.equal(pendingRes.status, 403);
    assert.equal(pendingRes.json?.success, false);
    assert.equal(pendingRes.json?.message, APPROVAL_MESSAGES.PENDING_LOGIN);
    assert.equal(pendingRes.json?.token, undefined);
    assert.equal(pendingRes.headers["set-cookie"], undefined);

    // Rejected user with correct password -> 403, no token/cookies
    User.findOne = () => ({ async select() { return makeUser({ approvalStatus: "rejected" }); } });
    const rejectedRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "correct-password" },
    });
    assert.equal(rejectedRes.status, 403);
    assert.equal(rejectedRes.json?.success, false);
    assert.equal(rejectedRes.json?.message, APPROVAL_MESSAGES.REJECTED);
    assert.equal(rejectedRes.json?.token, undefined);

    // Approved user -> 200 with session
    User.findOne = () => ({ async select() { return makeUser({ approvalStatus: "approved" }); } });
    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "correct-password", rememberMe: false },
    });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.json?.token);
    assert.ok(okRes.json?.refreshToken);
    assert.equal(okRes.json?.user?.approvalStatus, "approved");
    assert.equal(updatedArgs?.update?.$push?.sessions?.rememberMe, false);
    assert.equal(
      okRes.headers["set-cookie"].some((c) => c.includes("Max-Age=")),
      false,
    );

    // Legacy user missing approvalStatus -> treated as approved (not locked out)
    User.findOne = () => ({ async select() { return makeUser({ approvalStatus: undefined }); } });
    const legacyRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "correct-password" },
    });
    assert.equal(legacyRes.status, 200);
    assert.equal(legacyRes.json?.user?.approvalStatus, "approved");

    // Locked user -> 423
    User.findOne = () => ({ async select() { return makeUser({ isLocked: () => true }); } });
    const lockRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "correct-password" },
    });
    assert.equal(lockRes.status, 423);
  } finally {
    User.findOne = originals.findOne;
    User.updateOne = originals.updateOne;
  }
});

test("GET /api/v1/auth/me, PUT /api/v1/auth/profile, and POST /api/v1/auth/logout enforce approval status", async () => {
  const originals = {
    findOne: User.findOne,
    findOneAndUpdate: User.findOneAndUpdate,
    updateOne: User.updateOne,
  };

  let currentUser = {
    _id: "665200000000000000001001",
    name: "Rohan Verma",
    email: "rohan@finscalelabs.in",
    companyName: "FinScale Labs",
    role: "owner",
    approvalStatus: "approved",
    defaultSenderName: "FinScale Labs",
    defaultSenderEmail: "rohan@finscalelabs.in",
    tokenVersion: 0,
    createdAt: "2026-12-20T10:00:00.000Z",
  };

  User.findOne = () => ({
    select() { return this; },
    async lean() { return currentUser; },
  });
  User.findOneAndUpdate = (filter, update) => ({
    select() { return this; },
    async lean() { return { ...currentUser, ...update.$set }; },
  });

  let revoked = false;
  User.updateOne = async (filter, update) => {
    if (update?.$inc?.tokenVersion === 1) revoked = true;
    return { acknowledged: true };
  };

  try {
    const token = signAccessToken(currentUser._id, 0);

    const meCookieRes = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { Cookie: `accessToken=${encodeURIComponent(token)}` },
    });
    assert.equal(meCookieRes.status, 200);
    assert.equal(meCookieRes.json?.user?.email, "rohan@finscalelabs.in");
    assert.equal(meCookieRes.json?.user?.approvalStatus, "approved");

    // Pending/rejected blocked by auth middleware even with a valid JWT
    currentUser = { ...currentUser, approvalStatus: "pending" };
    const pendingMeRes = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(pendingMeRes.status, 403);
    assert.equal(pendingMeRes.json?.message, APPROVAL_MESSAGES.PENDING_LOGIN);

    currentUser = { ...currentUser, approvalStatus: "rejected" };
    const rejectedMeRes = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(rejectedMeRes.status, 403);
    assert.equal(rejectedMeRes.json?.message, APPROVAL_MESSAGES.REJECTED);

    currentUser = { ...currentUser, approvalStatus: "approved" };
    const updateRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/auth/profile",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        name: "Rohan V.",
        companyName: "FinScale Technologies",
        defaultSenderName: "FinScale Team",
        defaultSenderEmail: "hello@finscalelabs.in",
      },
    });
    assert.equal(updateRes.status, 200);
    assert.equal(updateRes.json?.user?.companyName, "FinScale Technologies");

    const logoutRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/logout",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(revoked, true);
  } finally {
    User.findOne = originals.findOne;
    User.findOneAndUpdate = originals.findOneAndUpdate;
    User.updateOne = originals.updateOne;
  }
});

test("POST /api/v1/auth/refresh rotates valid token, blocks non-approved users, and revokes on mismatch", async () => {
  const originalFindOne = User.findOne;
  const userId = "665200000000000000001001";
  const validRefresh = signRefreshToken(userId, true);

  let savedCount = 0;
  const makeMockUser = (storedHash, approvalStatus = "approved") => ({
    _id: userId,
    tokenVersion: 1,
    approvalStatus,
    sessions: [{ token: storedHash, rememberMe: true }],
    async save() {
      savedCount += 1;
    },
  });

  try {
    User.findOne = () => ({ async select() { return makeMockUser(hashToken(validRefresh), "rejected"); } });
    const rejectedRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/refresh",
      body: { refreshToken: validRefresh },
    });
    assert.equal(rejectedRes.status, 403);

    const okUser = makeMockUser(hashToken(validRefresh), "approved");
    User.findOne = () => ({ async select() { return okUser; } });

    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/refresh",
      body: { refreshToken: validRefresh },
    });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.json?.accessToken);
    assert.ok(okRes.json?.refreshToken);
    assert.equal(okUser.sessions[0].token, hashToken(okRes.json.refreshToken));

    const stolenUser = makeMockUser(hashToken("different-token"), "approved");
    User.findOne = () => ({ async select() { return stolenUser; } });

    const mismatchRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/refresh",
      body: { refreshToken: validRefresh },
    });
    assert.equal(mismatchRes.status, 401);
    assert.equal(stolenUser.tokenVersion, 2);
    assert.equal(stolenUser.sessions.length, 0);
    assert.equal(savedCount, 2);
  } finally {
    User.findOne = originalFindOne;
  }
});
