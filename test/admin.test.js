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
const { Payment } = await import("../src/models/payment.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");
const { buildTenantFilter, tenantCreateFields } = await import("../src/utils/tenantScope.util.js");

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
  _id: "665200000000000000009001",
  name: "Jervix Super Admin",
  email: "info@jervix.com",
  companyName: "Jervix Technologies",
  organizationId: "665200000000000000008001",
  role: "admin",
  isSuperAdmin: true,
  approvalStatus: "approved",
  tokenVersion: 0,
};

const regularAdminUser = {
  ...superAdminUser,
  _id: "665200000000000000009003",
  email: "other-admin@acme.com",
  role: "admin",
  isSuperAdmin: false,
};

const ownerUser = {
  ...superAdminUser,
  _id: "665200000000000000009002",
  email: "owner@acme.com",
  role: "owner",
  isSuperAdmin: false,
};

test("buildTenantFilter scopes strictly by organizationId and falls back to owner field for legacy records", () => {
  assert.deepEqual(
    buildTenantFilter({ _id: "u1", organizationId: "org1" }, "ownerId"),
    { organizationId: "org1" },
  );
  assert.deepEqual(
    buildTenantFilter({ _id: "u1", organizationId: null }, "ownerId"),
    { ownerId: "u1" },
  );
  assert.deepEqual(
    buildTenantFilter({ _id: "u1", organizationId: null }, "user"),
    { user: "u1" },
  );
  assert.deepEqual(tenantCreateFields({ organizationId: "org1" }), { organizationId: "org1" });
  assert.deepEqual(tenantCreateFields({ organizationId: null }), { organizationId: null });
});

test("User list and approval endpoints allow ONLY the single info@jervix.com superadmin", async () => {
  const originalFindOne = User.findOne;
  const endpoints = [
    { method: "GET", url: "/api/v1/admin/users?status=pending" },
    { method: "GET", url: "/api/v1/auth/users" },
    {
      method: "PATCH",
      url: "/api/v1/admin/users/665200000000000000009100/approval",
      body: { approvalStatus: "approved" },
    },
    {
      method: "PATCH",
      url: "/api/v1/auth/users/665200000000000000009100/approval",
      body: { approvalStatus: "approved" },
    },
  ];

  try {
    for (const ep of endpoints) {
      const res = await invokeApp(ep);
      assert.equal(res.status, 401);
    }

    for (const deniedUser of [ownerUser, regularAdminUser]) {
      User.findOne = () => ({
        select() { return this; },
        async lean() { return deniedUser; },
      });

      const token = signAccessToken(deniedUser._id, 0);
      for (const ep of endpoints) {
        const res = await invokeApp({
          ...ep,
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(res.status, 403, `Expected 403 for ${deniedUser.email} on ${ep.url}`);
      }
    }

    // Even if another email somehow had isSuperAdmin: true, it must be denied
    User.findOne = () => ({
      select() { return this; },
      async lean() { return { ...regularAdminUser, isSuperAdmin: true }; },
    });
    const fakeToken = signAccessToken(regularAdminUser._id, 0);
    const fakeRes = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/users",
      headers: { Authorization: `Bearer ${fakeToken}` },
    });
    assert.equal(fakeRes.status, 403);
  } finally {
    User.findOne = originalFindOne;
  }
});

test("GET /api/v1/auth/users and /api/v1/admin/users return users array (no password) for superadmin", async () => {
  const originals = {
    findOne: User.findOne,
    find: User.find,
    paymentFind: Payment.find,
  };

  let capturedFilter = null;
  User.findOne = () => ({
    select() { return this; },
    async lean() { return superAdminUser; },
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
            organizationId: "665200000000000000008100",
            role: "owner",
            isSuperAdmin: false,
            approvalStatus: "approved",
            plan: "pro_499",
            subscriptionStatus: "active",
            planStartedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
            planValidTill: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000).toISOString(),
            razorpayOrderId: "order_adm_1",
            razorpayPaymentId: "pay_adm_1",
            isActive: true,
            createdAt: "2026-12-23T10:00:00.000Z",
          },
        ];
      },
    };
  };
  Payment.find = () => ({
    select() { return this; },
    sort() { return this; },
    async lean() {
      return [
        {
          _id: "665200000000000000007501",
          userId: "665200000000000000009100",
          razorpayOrderId: "order_adm_1",
          razorpayPaymentId: "pay_adm_1",
          plan: "pro_499",
          amount: 49900,
          currency: "INR",
          status: "paid",
          method: "upi",
          paidAt: "2026-12-25T18:00:00.000Z",
          createdAt: "2026-12-25T17:59:00.000Z",
        },
      ];
    },
  });

  try {
    const token = signAccessToken(superAdminUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    const allRes = await invokeApp({ method: "GET", url: "/api/v1/auth/users", headers });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json?.users?.length, 1);
    assert.equal(allRes.json?.data?.length, 1);
    assert.equal(allRes.json?.users?.[0]?.organizationId, "665200000000000000008100");
    assert.equal(allRes.json?.users?.[0]?.password, undefined);
    assert.equal(allRes.json?.users?.[0]?.approvalStatus, "approved");
    assert.equal(allRes.json?.users?.[0]?.hasActiveSubscription, true);
    assert.equal(allRes.json?.users?.[0]?.isWarmup, true);
    assert.equal(allRes.json?.users?.[0]?.razorpayPaymentId, "pay_adm_1");
    assert.equal(allRes.json?.users?.[0]?.paymentSummary?.totalPayments, 1);
    assert.equal(allRes.json?.users?.[0]?.paymentSummary?.totalAmountPaidINR, 499);
    assert.equal(allRes.json?.users?.[0]?.payments?.[0]?.orderId, "order_adm_1");
    assert.equal(allRes.json?.users?.[0]?.payments?.[0]?.method, "upi");
    assert.ok(allRes.json?.users?.[0]?.payments?.[0]?.planValidTill);
    assert.equal(allRes.json?.summary?.totalUsers, 1);
    assert.equal(allRes.json?.summary?.activeSubscriptions, 1);
    assert.equal(allRes.json?.summary?.totalRevenueINR, 499);

    const pendingRes = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/users?status=pending",
      headers,
    });
    assert.equal(pendingRes.status, 200);
    assert.equal(capturedFilter?.isDeleted, false);
    assert.equal(capturedFilter?.approvalStatus, "pending");

    const approvedRes = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/users?status=approved",
      headers,
    });
    assert.equal(approvedRes.status, 200);
    assert.ok(Array.isArray(capturedFilter?.$or));
  } finally {
    User.findOne = originals.findOne;
    User.find = originals.find;
    Payment.find = originals.paymentFind;
  }
});

test("PATCH /api/v1/auth/users/:id/approval supports approvalStatus, status, and isApproved boolean", async () => {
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
    organizationId: "665200000000000000008100",
    role: "owner",
    isSuperAdmin: false,
    approvalStatus: "pending",
    isActive: true,
  };

  let capturedUpdate = null;
  const emailRequests = [];

  User.findOne = (filter) => ({
    select() { return this; },
    async lean() {
      if (filter._id === superAdminUser._id) return superAdminUser;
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
    const token = signAccessToken(superAdminUser._id, 0);
    const headers = { Authorization: `Bearer ${token}` };

    // Prevent ANY update (reject, pending, or approve) on superadmin
    const selfRejectRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/auth/users/${superAdminUser._id}/approval`,
      headers,
      body: { approvalStatus: "rejected" },
    });
    assert.equal(selfRejectRes.status, 403);
    assert.match(selfRejectRes.json?.message || "", /superadmin/i);

    const selfApproveRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/auth/users/${superAdminUser._id}/approval`,
      headers,
      body: { approvalStatus: "approved" },
    });
    assert.equal(selfApproveRes.status, 403);

    // Prevent updating superadmin via PUT /api/v1/auth/profile
    const selfProfileRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/auth/profile",
      headers,
      body: { name: "Hacked Name" },
    });
    assert.equal(selfProfileRes.status, 403);
    assert.match(selfProfileRes.json?.message || "", /superadmin/i);

    // Approve via isApproved: true
    const approveRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/auth/users/${targetUser._id}/approval`,
      headers,
      body: { isApproved: true },
    });
    await new Promise((r) => setImmediate(r));

    assert.equal(approveRes.status, 200);
    assert.equal(capturedUpdate?.$set?.approvalStatus, "approved");
    assert.equal(approveRes.json?.user?.approvalStatus, "approved");
    assert.equal(approveRes.json?.data?.approvalStatus, "approved");
    assert.equal(emailRequests.length, 1);
    assert.equal(emailRequests[0].body.to[0].email, "neha@delta.io");

    // Set back to pending via approvalStatus: "pending"
    const pendingRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/auth/users/${targetUser._id}/approval`,
      headers,
      body: { approvalStatus: "pending" },
    });
    assert.equal(pendingRes.status, 200);
    assert.equal(capturedUpdate?.$set?.approvalStatus, "pending");
    assert.equal(capturedUpdate?.$inc?.tokenVersion, 1);
    assert.deepEqual(capturedUpdate?.$set?.sessions, []);

    // Reject via isApproved: false
    const rejectRes = await invokeApp({
      method: "PATCH",
      url: `/api/v1/admin/users/${targetUser._id}/approval`,
      headers,
      body: { isApproved: false },
    });
    assert.equal(rejectRes.status, 200);
    assert.equal(capturedUpdate?.$set?.approvalStatus, "rejected");
    assert.equal(capturedUpdate?.$set?.approvedAt, null);
  } finally {
    User.findOne = originals.findOne;
    User.findOneAndUpdate = originals.findOneAndUpdate;
    globalThis.fetch = originals.fetch;
  }
});

test("User schema hooks block deleting or mutating protected fields on superadmin", async () => {
  const superDoc = new User({
    name: "Jervix Super Admin",
    email: "info@jervix.com",
    password: "securepassword123",
    companyName: "Jervix Technologies",
    role: "admin",
    isSuperAdmin: true,
    approvalStatus: "approved",
  });
  superDoc.isNew = false;

  // Document delete blocked
  await assert.rejects(() => superDoc.deleteOne(), /Superadmin account cannot be deleted/i);

  // Query deletes blocked when filter targets superadmin
  await assert.rejects(
    () => User.deleteOne({ isSuperAdmin: true }),
    /Superadmin account cannot be deleted/i,
  );
  await assert.rejects(
    () => User.findOneAndDelete({ email: "info@jervix.com" }),
    /Superadmin account cannot be deleted/i,
  );

  // Protected field updates blocked
  await assert.rejects(
    () => User.updateOne({ email: "info@jervix.com" }, { $set: { role: "owner" } }),
    /Superadmin account cannot be updated/i,
  );
  await assert.rejects(
    () => User.findOneAndUpdate({ isSuperAdmin: true }, { $set: { isDeleted: true } }),
    /Superadmin account cannot be updated/i,
  );

  // Document save changing protected field blocked
  superDoc.name = "Changed Name";
  await assert.rejects(() => superDoc.save(), /Superadmin account cannot be updated/i);
});
