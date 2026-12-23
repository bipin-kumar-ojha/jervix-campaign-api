import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough } from "node:stream";
import test from "node:test";

process.env.NODE_ENV ||= "test";
process.env.PORT ||= "0";
process.env.MONGODB_URI ||= "mongodb://127.0.0.1:27017/jervix_campaign_test";
process.env.JWT_SECRET ||= "test-jwt-secret";
process.env.JWT_EXPIRES_IN ||= "15m";
process.env.JWT_REFRESH_SECRET ||= "test-refresh-secret";
process.env.JWT_REFRESH_EXPIRES_IN ||= "7d";

const { default: app } = await import("../src/app.js");
const { User } = await import("../src/models/user.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");

AuditLog.create = async () => ({});

const invokeApp = ({ method = "POST", url = "/", remoteAddress = "127.0.0.1", body } = {}) =>
  new Promise((resolve, reject) => {
    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = remoteAddress;
    const resSocket = new PassThrough();

    const payload = body !== undefined ? JSON.stringify(body) : "";
    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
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

test("loginRateLimiter blocks after 5 failed attempts with HTTP 429", async () => {
  const originalFindOne = User.findOne;
  User.findOne = () => ({
    async select() {
      return null;
    },
  });

  try {
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      const res = await invokeApp({
        method: "POST",
        url: "/api/v1/auth/login",
        remoteAddress: "10.0.0.55",
        body: { email: "ratelimit@example.com", password: "wrong-password" },
      });
      assert.equal(res.status, 401, `Attempt ${attempt} should return 401`);
    }

    const blocked = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/login",
      remoteAddress: "10.0.0.55",
      body: { email: "ratelimit@example.com", password: "wrong-password" },
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json?.success, false);
    assert.match(blocked.json?.message || "", /Too many login attempts/i);
  } finally {
    User.findOne = originalFindOne;
  }
});

test("registerRateLimiter blocks after 5 attempts with HTTP 429", async () => {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/auth/register",
      remoteAddress: "10.0.0.66",
      body: { name: "Test", companyName: "Acme", email: "bad-email", password: "short" },
    });
    assert.equal(res.status, 400, `Attempt ${attempt} should return 400`);
  }

  const blocked = await invokeApp({
    method: "POST",
    url: "/api/v1/auth/register",
    remoteAddress: "10.0.0.66",
    body: { name: "Test", companyName: "Acme", email: "bad-email", password: "short" },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json?.success, false);
  assert.match(blocked.json?.message || "", /Too many registration attempts/i);
});
