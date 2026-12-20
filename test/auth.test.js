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
const { User } = await import("../src/models/user.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");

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

test("POST /api/v1/auth/register creates account, sets cookies, and returns token + user", async () => {
  const originals = {
    findOne: User.findOne,
    create: User.create,
    updateOne: User.updateOne,
  };

  let createdData = null;
  let updatedSession = null;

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
  User.updateOne = async (filter, update) => {
    updatedSession = { filter, update };
    return { acknowledged: true };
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
      },
    });

    assert.equal(res.status, 201);
    assert.equal(res.json?.success, true);
    assert.ok(res.json?.token);
    assert.equal(res.json?.token, res.json?.accessToken);
    assert.ok(res.json?.refreshToken);
    assert.equal(res.json?.user?.email, "rohan@finscalelabs.in");
    assert.equal(res.json?.user?.companyName, "FinScale Labs");
    assert.equal(res.json?.user?.role, "owner");
    assert.equal(res.json?.user?.defaultSenderName, "FinScale Labs");
    assert.equal(res.json?.user?.defaultSenderEmail, "rohan@finscalelabs.in");
    assert.equal(createdData.email, "rohan@finscalelabs.in");
    assert.ok(updatedSession?.update?.$push?.sessions?.token);
    assert.ok(Array.isArray(res.headers["set-cookie"]));
    assert.ok(res.headers["set-cookie"].some((c) => c.startsWith("accessToken=")));
  } finally {
    User.findOne = originals.findOne;
    User.create = originals.create;
    User.updateOne = originals.updateOne;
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

test("POST /api/v1/auth/login validates password, locks after repeated failures, and issues session", async () => {
  const originals = {
    findOne: User.findOne,
    updateOne: User.updateOne,
  };

  let incremented = false;
  let updatedArgs = null;

  const baseUser = {
    _id: "665200000000000000001001",
    name: "Rohan Verma",
    email: "rohan@finscalelabs.in",
    companyName: "FinScale Labs",
    role: "owner",
    defaultSenderName: "FinScale Team",
    defaultSenderEmail: "hello@finscalelabs.in",
    tokenVersion: 2,
    createdAt: new Date("2026-12-20T10:00:00.000Z"),
    isLocked: () => false,
    comparePassword: async (pw) => pw === "correct-password",
    incrementLoginAttempts: async () => {
      incremented = true;
    },
  };

  User.findOne = () => ({
    async select() {
      return baseUser;
    },
  });
  User.updateOne = async (filter, update) => {
    updatedArgs = { filter, update };
    return { acknowledged: true };
  };

  try {
    const wrongRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "wrong-password" },
    });
    assert.equal(wrongRes.status, 401);
    assert.equal(incremented, true);

    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      body: { email: "rohan@finscalelabs.in", password: "correct-password", rememberMe: false },
    });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.json?.token);
    assert.ok(okRes.json?.refreshToken);
    assert.equal(updatedArgs?.update?.$push?.sessions?.rememberMe, false);
    assert.equal(
      okRes.headers["set-cookie"].some((c) => c.includes("Max-Age=")),
      false,
    );

    const lockedUser = { ...baseUser, isLocked: () => true };
    User.findOne = () => ({
      async select() {
        return lockedUser;
      },
    });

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

test("GET /api/v1/auth/me, PUT /api/v1/auth/profile, and POST /api/v1/auth/logout work with Bearer and cookies", async () => {
  const originals = {
    findOne: User.findOne,
    findOneAndUpdate: User.findOneAndUpdate,
    updateOne: User.updateOne,
  };

  const userRecord = {
    _id: "665200000000000000001001",
    name: "Rohan Verma",
    email: "rohan@finscalelabs.in",
    companyName: "FinScale Labs",
    role: "owner",
    defaultSenderName: "FinScale Labs",
    defaultSenderEmail: "rohan@finscalelabs.in",
    tokenVersion: 0,
    createdAt: "2026-12-20T10:00:00.000Z",
  };

  User.findOne = () => ({
    select() {
      return this;
    },
    async lean() {
      return userRecord;
    },
  });
  User.findOneAndUpdate = (filter, update) => ({
    select() {
      return this;
    },
    async lean() {
      return { ...userRecord, ...update.$set };
    },
  });

  let revoked = false;
  User.updateOne = async (filter, update) => {
    if (update?.$inc?.tokenVersion === 1) revoked = true;
    return { acknowledged: true };
  };

  try {
    const token = signAccessToken(userRecord._id, 0);

    const meCookieRes = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { Cookie: `accessToken=${encodeURIComponent(token)}` },
    });
    assert.equal(meCookieRes.status, 200);
    assert.equal(meCookieRes.json?.user?.email, "rohan@finscalelabs.in");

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
    assert.equal(updateRes.json?.user?.defaultSenderEmail, "hello@finscalelabs.in");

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

test("POST /api/v1/auth/refresh rotates valid token and revokes sessions on mismatch", async () => {
  const originalFindOne = User.findOne;
  const userId = "665200000000000000001001";
  const validRefresh = signRefreshToken(userId, true);

  let savedCount = 0;
  const makeMockUser = (storedHash) => ({
    _id: userId,
    tokenVersion: 1,
    sessions: [{ token: storedHash, rememberMe: true }],
    async save() {
      savedCount += 1;
    },
  });

  try {
    const okUser = makeMockUser(hashToken(validRefresh));
    User.findOne = () => ({
      async select() {
        return okUser;
      },
    });

    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/refresh",
      body: { refreshToken: validRefresh },
    });
    assert.equal(okRes.status, 200);
    assert.ok(okRes.json?.accessToken);
    assert.ok(okRes.json?.refreshToken);
    assert.equal(okUser.sessions[0].token, hashToken(okRes.json.refreshToken));

    const stolenUser = makeMockUser(hashToken("different-token"));
    User.findOne = () => ({
      async select() {
        return stolenUser;
      },
    });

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
