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
process.env.RAZORPAY_KEY_ID = "rzp_test_key123";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_abc";
process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_secret_xyz";

const { default: app } = await import("../src/app.js");
const { env } = await import("../src/config/env.js");
const { User, SUBSCRIPTION_STATUSES, PLAN_TIERS } = await import("../src/models/user.model.js");
const { Payment, PAYMENT_STATUSES } = await import("../src/models/payment.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");
const { setRazorpayClientForTesting } = await import("../src/services/razorpay.service.js");
const {
  computeNextPlanValidTill,
  hasActiveSubscription,
} = await import("../src/utils/subscription.util.js");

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

const invokeApp = ({ method = "GET", url = "/", headers = {}, body, rawBody } = {}) =>
  new Promise((resolve, reject) => {
    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = "127.0.0.1";
    const resSocket = new PassThrough();

    const payload = rawBody !== undefined
      ? (Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody)))
      : body !== undefined
        ? Buffer.from(JSON.stringify(body))
        : Buffer.alloc(0);

    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
      ...Object.fromEntries(
        Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
      ),
      ...(payload.length > 0
        ? {
            "content-type": "application/json",
            "content-length": String(payload.length),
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
      if (payload.length > 0) req.push(payload);
      req.push(null);
    });
  });

const approvedUnpaidUser = {
  _id: "665200000000000000009501",
  name: "Billing Tester",
  email: "buyer@acme.com",
  companyName: "Acme Corp",
  organizationId: "665200000000000000008501",
  role: "owner",
  isSuperAdmin: false,
  approvalStatus: "approved",
  plan: "none",
  subscriptionStatus: "none",
  planStartedAt: null,
  planValidTill: null,
  tokenVersion: 0,
};

const makeQueryChain = (doc) => ({
  select() { return this; },
  lean: async () => doc,
  then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); },
});

test("User billing fields and Payment model schemas have expected collections, enums, defaults, and sparse unique index", () => {
  assert.deepEqual(SUBSCRIPTION_STATUSES, ["none", "pending", "active", "expired", "cancelled"]);
  assert.deepEqual(PLAN_TIERS, ["none", "pro_499"]);
  assert.deepEqual(PAYMENT_STATUSES, ["created", "pending", "paid", "captured", "failed", "refunded"]);
  assert.equal(Payment.collection.name, "campaign_payments");

  const u = new User({ name: "A", email: "a@b.com", password: "Password123!", companyName: "Co" });
  assert.equal(u.plan, "none");
  assert.equal(u.subscriptionStatus, "none");
  assert.equal(u.planStartedAt, null);
  assert.equal(u.planValidTill, null);

  const p = new Payment({ userId: u._id, razorpayOrderId: "order_123" });
  assert.equal(p.amount, 49900);
  assert.equal(p.currency, "INR");
  assert.equal(p.status, "created");
  assert.equal(p.razorpayPaymentId, undefined);

  const indexes = Payment.schema.indexes();
  assert.ok(indexes.some(([keys]) => keys.userId === 1 && keys.createdAt === -1));
  assert.equal(Payment.schema.path("razorpayOrderId").options.unique, true);
  assert.equal(Payment.schema.path("razorpayPaymentId").options.unique, true);
  assert.equal(Payment.schema.path("razorpayPaymentId").options.sparse, true);
});

test("hasActiveSubscription and computeNextPlanValidTill handle active, expired, and early renewal dates", () => {
  const now = new Date("2026-12-25T10:00:00.000Z");
  const future = new Date("2027-01-10T10:00:00.000Z");
  const past = new Date("2026-12-01T10:00:00.000Z");

  assert.equal(hasActiveSubscription({ subscriptionStatus: "active", planValidTill: future }, now), true);
  assert.equal(hasActiveSubscription({ subscriptionStatus: "active", planValidTill: past }, now), false);
  assert.equal(hasActiveSubscription({ subscriptionStatus: "pending", planValidTill: future }, now), false);

  const freshNext = computeNextPlanValidTill(past, now, 30);
  assert.equal(freshNext.toISOString(), "2027-01-24T10:00:00.000Z");

  const extendedNext = computeNextPlanValidTill(future, now, 30);
  assert.equal(extendedNext.toISOString(), "2027-02-09T10:00:00.000Z");
});

test("POST /api/v1/payments/create-order creates ₹499 Razorpay order and sets subscriptionStatus pending", async () => {
  const origUserFindOne = User.findOne;
  const origUserUpdate = User.findByIdAndUpdate;
  const origPaymentCreate = Payment.create;

  let createdPayment = null;
  let updatedUserPayload = null;
  let createdOrderArgs = null;

  setRazorpayClientForTesting({
    orders: {
      create: async (args) => {
        createdOrderArgs = args;
        return { id: "order_test_001", amount: 49900, currency: "INR", receipt: args.receipt };
      },
    },
  });

  User.findOne = () => makeQueryChain(approvedUnpaidUser);
  Payment.create = async (doc) => {
    createdPayment = doc;
    return doc;
  };
  User.findByIdAndUpdate = async (id, update) => {
    updatedUserPayload = { id, update };
    return { ...approvedUnpaidUser, ...update.$set };
  };

  try {
    const token = signAccessToken(approvedUnpaidUser._id);
    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/create-order",
      headers: { Authorization: `Bearer ${token}` },
      body: {},
    });

    assert.equal(res.status, 201);
    assert.equal(res.json.success, true);
    assert.equal(res.json.orderId, "order_test_001");
    assert.equal(res.json.amount, 49900);
    assert.equal(res.json.currency, "INR");
    assert.equal(res.json.keyId, "rzp_test_key123");

    assert.equal(createdOrderArgs.amount, 49900);
    assert.equal(createdOrderArgs.currency, "INR");
    assert.equal(createdPayment.status, "created");
    assert.equal(createdPayment.razorpayOrderId, "order_test_001");
    assert.equal(updatedUserPayload.update.$set.razorpayOrderId, "order_test_001");
    assert.equal(updatedUserPayload.update.$set.subscriptionStatus, "pending");
  } finally {
    setRazorpayClientForTesting(null);
    User.findOne = origUserFindOne;
    User.findByIdAndUpdate = origUserUpdate;
    Payment.create = origPaymentCreate;
  }
});

test("POST /api/v1/payments/verify validates HMAC signature, activates Pro plan, and is idempotent", async () => {
  const origUserFindOne = User.findOne;
  const origUserFindById = User.findById;
  const origUserUpdate = User.findByIdAndUpdate;
  const origPaymentFindOne = Payment.findOne;
  const origPaymentUpdate = Payment.findOneAndUpdate;

  const orderId = "order_verify_001";
  const paymentId = "pay_verify_001";
  const validSig = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");

  const paymentStore = {
    _id: "665200000000000000007001",
    userId: approvedUnpaidUser._id,
    organizationId: approvedUnpaidUser.organizationId,
    razorpayOrderId: orderId,
    amount: 49900,
    currency: "INR",
    status: "created",
    metadata: {},
  };
  let userStore = { ...approvedUnpaidUser };
  let userUpdateCount = 0;

  User.findOne = () => makeQueryChain(userStore);
  User.findById = () => makeQueryChain(userStore);
  User.findByIdAndUpdate = (id, update) => {
    userUpdateCount += 1;
    userStore = { ...userStore, ...update.$set };
    return makeQueryChain(userStore);
  };
  Payment.findOne = () => makeQueryChain(paymentStore);
  Payment.findOneAndUpdate = (filter, update) => {
    if (paymentStore.status === "paid") return makeQueryChain(null);
    Object.assign(paymentStore, update.$set);
    return makeQueryChain(paymentStore);
  };

  try {
    const token = signAccessToken(approvedUnpaidUser._id);

    const badSigRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/verify",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: "0".repeat(64),
      },
    });
    assert.equal(badSigRes.status, 400);
    assert.equal(userUpdateCount, 0);

    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/verify",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.alreadyProcessed, false);
    assert.equal(okRes.json.plan, "pro_499");
    assert.equal(okRes.json.subscriptionStatus, "active");
    assert.equal(okRes.json.hasActiveSubscription, true);
    assert.ok(okRes.json.planStartedAt);
    assert.ok(okRes.json.planValidTill);
    assert.equal(okRes.json.subscription.plan, "pro_499");
    assert.equal(okRes.json.subscription.subscriptionStatus, "active");
    assert.equal(okRes.json.subscription.hasActiveSubscription, true);
    assert.ok(okRes.json.payment.planValidTill);
    assert.equal(paymentStore.status, "paid");
    assert.equal(userUpdateCount, 1);

    // Second call must be idempotent (no second extension)
    const repeatRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/verify",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        razorpay_order_id: orderId,
        razorpay_payment_id: paymentId,
        razorpay_signature: validSig,
      },
    });
    assert.equal(repeatRes.status, 200);
    assert.equal(repeatRes.json.alreadyProcessed, true);
    assert.equal(userUpdateCount, 1);
  } finally {
    User.findOne = origUserFindOne;
    User.findById = origUserFindById;
    User.findByIdAndUpdate = origUserUpdate;
    Payment.findOne = origPaymentFindOne;
    Payment.findOneAndUpdate = origPaymentUpdate;
  }
});

test("POST /api/v1/payments/webhook verifies raw-body signature and handles payment.captured idempotently", async () => {
  const origPaymentFindOne = Payment.findOne;
  const origPaymentUpdate = Payment.findOneAndUpdate;
  const origUserFindById = User.findById;
  const origUserUpdate = User.findByIdAndUpdate;

  const paymentStore = {
    userId: approvedUnpaidUser._id,
    organizationId: approvedUnpaidUser.organizationId,
    razorpayOrderId: "order_wh_001",
    amount: 49900,
    currency: "INR",
    status: "created",
    metadata: {},
  };
  let userStore = { ...approvedUnpaidUser };
  let activations = 0;

  Payment.findOne = () => makeQueryChain(paymentStore);
  Payment.findOneAndUpdate = (filter, update) => {
    if (paymentStore.status === "paid") return makeQueryChain(null);
    Object.assign(paymentStore, update.$set);
    return makeQueryChain(paymentStore);
  };
  User.findById = () => makeQueryChain(userStore);
  User.findByIdAndUpdate = (id, update) => {
    activations += 1;
    userStore = { ...userStore, ...update.$set };
    return makeQueryChain(userStore);
  };

  const eventPayload = {
    event: "payment.captured",
    payload: {
      payment: {
        entity: {
          id: "pay_wh_001",
          order_id: "order_wh_001",
          method: "upi",
          notes: { userId: approvedUnpaidUser._id },
        },
      },
    },
  };
  const rawBody = Buffer.from(JSON.stringify(eventPayload));
  const goodSig = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest("hex");

  try {
    const badRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/webhook",
      headers: { "x-razorpay-signature": "invalid-sig" },
      rawBody,
    });
    assert.equal(badRes.status, 400);
    assert.equal(activations, 0);

    const okRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/webhook",
      headers: {
        "x-razorpay-signature": goodSig,
        "x-razorpay-event-id": "evt_001",
      },
      rawBody,
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.handled, true);
    assert.equal(okRes.json.alreadyProcessed, false);
    assert.equal(paymentStore.status, "paid");
    assert.equal(paymentStore.webhookEventId, "evt_001");
    assert.equal(activations, 1);

    const dupRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/webhook",
      headers: {
        "x-razorpay-signature": goodSig,
        "x-razorpay-event-id": "evt_001",
      },
      rawBody,
    });
    assert.equal(dupRes.status, 200);
    assert.equal(dupRes.json.alreadyProcessed, true);
    assert.equal(activations, 1);
  } finally {
    Payment.findOne = origPaymentFindOne;
    Payment.findOneAndUpdate = origPaymentUpdate;
    User.findById = origUserFindById;
    User.findByIdAndUpdate = origUserUpdate;
  }
});

test("requireActiveSubscription blocks campaign send/test with 402 SUBSCRIPTION_REQUIRED and /me exposes billing fields", async () => {
  const origUserFindOne = User.findOne;
  const expiredUser = {
    ...approvedUnpaidUser,
    plan: "pro_499",
    subscriptionStatus: "active",
    planValidTill: new Date("2020-01-01T00:00:00.000Z"),
  };

  User.findOne = () => makeQueryChain(expiredUser);

  try {
    const token = signAccessToken(expiredUser._id);

    const meRes = await invokeApp({
      method: "GET",
      url: "/api/v1/auth/me",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.json.user.approvalStatus, "approved");
    assert.equal(meRes.json.user.plan, "pro_499");
    assert.equal(meRes.json.user.subscriptionStatus, "expired");
    assert.equal(meRes.json.user.hasActiveSubscription, false);

    const sendBlocked = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/send",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        campaignTitle: "Blocked",
        subject: "Hi",
        htmlContent: "<p>Hi</p>",
        recipients: [{ name: "A", email: "a@example.com", businessName: "Co" }],
      },
    });
    assert.equal(sendBlocked.status, 402);
    assert.equal(sendBlocked.json.code, "SUBSCRIPTION_REQUIRED");

    const testBlocked = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/test",
      headers: { Authorization: `Bearer ${token}` },
      body: {
        testEmail: "a@example.com",
        subject: "Hi",
        htmlContent: "<p>Hi</p>",
      },
    });
    assert.equal(testBlocked.status, 402);
    assert.equal(testBlocked.json.code, "SUBSCRIPTION_REQUIRED");

    // Superadmin bypasses subscription gate
    const superAdmin = {
      ...approvedUnpaidUser,
      _id: "665200000000000000009599",
      email: "info@jervix.com",
      role: "admin",
      isSuperAdmin: true,
    };
    User.findOne = () => makeQueryChain(superAdmin);
    const superToken = signAccessToken(superAdmin._id);
    const superTestInvalid = await invokeApp({
      method: "POST",
      url: "/api/v1/campaigns/test",
      headers: { Authorization: `Bearer ${superToken}` },
      body: { testEmail: "not-an-email" },
    });
    // Should pass requireActiveSubscription and hit validation (400), not 402
    assert.equal(superTestInvalid.status, 400);
  } finally {
    User.findOne = origUserFindOne;
  }
});

test("GET /api/v1/payments/history enforces auth, user isolation, sorting, status filter, and hides secrets", async () => {
  const unauth = await invokeApp({ method: "GET", url: "/api/v1/payments/history" });
  assert.equal(unauth.status, 401);

  const origUserFindOne = User.findOne;
  const origPaymentFind = Payment.find;

  const userA = { ...approvedUnpaidUser, _id: "665200000000000000009510", email: "usera@acme.com" };
  const otherUserId = "665200000000000000009520";

  const allRecords = [
    {
      _id: "665200000000000000007103",
      userId: userA._id,
      razorpayOrderId: "order_paid_1",
      razorpayPaymentId: "pay_paid_1",
      plan: "pro_499",
      amount: 49900,
      currency: "INR",
      status: "paid",
      method: "upi",
      createdAt: "2026-12-25T18:10:00.000Z",
      paidAt: "2026-12-25T18:10:42.000Z",
      planStartedAt: null,
      planValidTill: null,
      failureReason: null,
      razorpay_signature: "should-never-leak",
    },
    {
      _id: "665200000000000000007102",
      userId: userA._id,
      razorpayOrderId: "order_failed_1",
      razorpayPaymentId: "pay_failed_1",
      plan: "pro_499",
      amount: 49900,
      currency: "INR",
      status: "failed",
      method: "card",
      createdAt: "2026-12-24T12:00:00.000Z",
      paidAt: null,
      planStartedAt: null,
      planValidTill: null,
      failureReason: "Insufficient funds",
    },
    {
      _id: "665200000000000000007101",
      userId: userA._id,
      razorpayOrderId: "order_created_1",
      plan: "pro_499",
      amount: 49900,
      currency: "INR",
      status: "created",
      method: null,
      createdAt: "2026-12-23T09:00:00.000Z",
      paidAt: null,
      planStartedAt: null,
      planValidTill: null,
      failureReason: null,
    },
    {
      _id: "665200000000000000007999",
      userId: otherUserId,
      razorpayOrderId: "order_other_user",
      razorpayPaymentId: "pay_other_user",
      plan: "pro_499",
      amount: 49900,
      currency: "INR",
      status: "paid",
      method: "netbanking",
      createdAt: "2026-12-25T19:00:00.000Z",
    },
  ];

  let capturedFilter = null;
  let capturedSort = null;
  let capturedLimit = null;

  Payment.find = (filter = {}) => {
    capturedFilter = filter;
    return {
      select() { return this; },
      sort(s) { capturedSort = s; return this; },
      limit(n) { capturedLimit = n; return this; },
      lean: async () =>
        allRecords
          .filter((rec) => {
            if (filter.userId && String(rec.userId) !== String(filter.userId)) return false;
            if (filter.status && rec.status !== filter.status) return false;
            return true;
          })
          .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    };
  };

  try {
    User.findOne = () => makeQueryChain(userA);
    const tokenA = signAccessToken(userA._id);

    // 1. Authenticated user sees only their own records newest-first (even if passing ?scope=all)
    const allRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/history?scope=all",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.success, true);
    assert.equal(String(capturedFilter.userId), userA._id);
    assert.deepEqual(capturedSort, { createdAt: -1 });
    assert.equal(capturedLimit, 100);
    assert.equal(allRes.json.payments.length, 3);
    assert.deepEqual(
      allRes.json.payments.map((p) => p.orderId),
      ["order_paid_1", "order_failed_1", "order_created_1"],
    );
    assert.equal(allRes.json.payments[0].paymentId, "pay_paid_1");
    assert.equal(allRes.json.payments[0].method, "upi");
    assert.equal(allRes.json.payments[0].planStartedAt, "2026-12-25T18:10:42.000Z");
    assert.equal(allRes.json.payments[0].planValidTill, "2027-01-24T18:10:42.000Z");
    assert.equal(allRes.json.payments[1].failureReason, "Insufficient funds");
    assert.equal("razorpay_signature" in allRes.json.payments[0], false);

    // 2. Optional status filter works cleanly
    const failedRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/history?status=failed&limit=25",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(failedRes.status, 200);
    assert.equal(capturedFilter.status, "failed");
    assert.equal(capturedLimit, 25);
    assert.equal(failedRes.json.payments.length, 1);
    assert.equal(failedRes.json.payments[0].orderId, "order_failed_1");

    // 3. Invalid status returns 400
    const badStatus = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/history?status=unknown",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(badStatus.status, 400);

    // 4. User with zero orders gets 200 with payments: []
    const emptyUser = { ...approvedUnpaidUser, _id: "665200000000000000009590", email: "zero@acme.com" };
    User.findOne = () => makeQueryChain(emptyUser);
    const emptyToken = signAccessToken(emptyUser._id);
    const emptyRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/history",
      headers: { Authorization: `Bearer ${emptyToken}` },
    });
    assert.equal(emptyRes.status, 200);
    assert.deepEqual(emptyRes.json, { success: true, payments: [] });

    // 5. Superadmin with ?scope=all sees all users' payments
    const superAdmin = {
      ...approvedUnpaidUser,
      _id: "665200000000000000009599",
      email: "info@jervix.com",
      role: "admin",
      isSuperAdmin: true,
    };
    User.findOne = () => makeQueryChain(superAdmin);
    const superToken = signAccessToken(superAdmin._id);
    const superRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/history?scope=all",
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(superRes.status, 200);
    assert.equal(superRes.json.payments.length, 4);
    assert.equal(capturedFilter.userId, undefined);
  } finally {
    User.findOne = origUserFindOne;
    Payment.find = origPaymentFind;
  }
});
