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
const { PaymentEvent } = await import("../src/models/paymentEvent.model.js");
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
  assert.deepEqual(PAYMENT_STATUSES, [
    "created",
    "pending",
    "authorized",
    "paid",
    "captured",
    "failed",
    "refunded",
    "disputed",
  ]);
  assert.equal(Payment.collection.name, "campaign_payments");

  const u = new User({ name: "A", email: "a@b.com", password: "Password123!", companyName: "Co" });
  assert.equal(u.plan, "none");
  assert.equal(u.subscriptionStatus, "none");
  assert.equal(u.planStartedAt, null);
  assert.equal(u.planValidTill, null);

  const p = new Payment({ userId: u._id, razorpayOrderId: "order_123" });
  assert.equal(p.amount, 58882);
  assert.equal(p.baseAmount, 49900);
  assert.equal(p.gstRatePercent, 18);
  assert.equal(p.gstAmount, 8982);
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

test("POST /api/v1/payments/create-order creates ₹499 + 18% GST (₹588.82) Razorpay order and sets subscriptionStatus pending", async () => {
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
        return { id: "order_test_001", amount: 58882, currency: "INR", receipt: args.receipt };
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
    assert.equal(res.json.amount, 58882);
    assert.equal(res.json.baseAmount, 49900);
    assert.equal(res.json.gstRatePercent, 18);
    assert.equal(res.json.gstAmount, 8982);
    assert.equal(res.json.currency, "INR");
    assert.equal(res.json.keyId, "rzp_test_key123");
    assert.equal(res.json.pricing.baseAmountINR, 499);
    assert.equal(res.json.pricing.gstAmountINR, 89.82);
    assert.equal(res.json.pricing.totalAmountINR, 588.82);

    assert.equal(createdOrderArgs.amount, 58882);
    assert.equal(createdOrderArgs.currency, "INR");
    assert.equal(createdPayment.status, "created");
    assert.equal(createdPayment.amount, 58882);
    assert.equal(createdPayment.baseAmount, 49900);
    assert.equal(createdPayment.gstRatePercent, 18);
    assert.equal(createdPayment.gstAmount, 8982);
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
    assert.equal(allRes.json.payments[0].amount, 49900);
    assert.equal(allRes.json.payments[0].baseAmount, 49900);
    assert.equal(allRes.json.payments[0].gstRatePercent, 0);
    assert.equal(allRes.json.payments[0].gstAmount, 0);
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

test("Payment security: rejects amount mismatch, hijack attempt, paymentId reuse, and PaymentEvent mutation", async () => {
  const origUserFindOne = User.findOne;
  const origPaymentFindOne = Payment.findOne;
  const origPaymentUpdateOne = Payment.updateOne;
  const origUserUpdate = User.findByIdAndUpdate;
  const origEventCreate = PaymentEvent.create;

  const events = [];
  PaymentEvent.create = async (doc) => {
    events.push(doc);
    return doc;
  };
  Payment.updateOne = async () => ({ acknowledged: true });
  let activations = 0;
  User.findByIdAndUpdate = async () => {
    activations += 1;
    return approvedUnpaidUser;
  };

  // Immutable audit model must reject updateOne/deleteOne
  await assert.rejects(
    () => PaymentEvent.updateOne({ _id: "665200000000000000000001" }, { $set: { message: "tamper" } }),
    /immutable/i,
  );
  await assert.rejects(
    () => PaymentEvent.deleteOne({ _id: "665200000000000000000001" }),
    /immutable/i,
  );

  const ownerOrder = {
    _id: "665200000000000000007201",
    userId: approvedUnpaidUser._id,
    organizationId: approvedUnpaidUser.organizationId,
    razorpayOrderId: "order_sec_001",
    amount: 58882,
    currency: "INR",
    status: "created",
  };

  try {
    // 1. Ownership hijack attempt by another user
    const attacker = { ...approvedUnpaidUser, _id: "665200000000000000009999", email: "evil@attacker.com" };
    User.findOne = () => makeQueryChain(attacker);
    Payment.findOne = () => makeQueryChain(ownerOrder);

    const hijackSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update("order_sec_001|pay_sec_001")
      .digest("hex");

    const hijackRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/verify",
      headers: { Authorization: `Bearer ${signAccessToken(attacker._id)}` },
      body: {
        razorpay_order_id: "order_sec_001",
        razorpay_payment_id: "pay_sec_001",
        razorpay_signature: hijackSig,
      },
    });
    assert.equal(hijackRes.status, 403);
    assert.equal(activations, 0);
    assert.ok(events.some((e) => e.eventType === "PAYMENT_HIJACK_ATTEMPT" && e.severity === "critical"));

    // 2. Amount mismatch detected from Razorpay server-to-server fetch
    User.findOne = () => makeQueryChain(approvedUnpaidUser);
    Payment.findOne = (q) => makeQueryChain(q.razorpayPaymentId ? null : ownerOrder);
    setRazorpayClientForTesting({
      payments: {
        fetch: async () => ({
          id: "pay_sec_001",
          order_id: "order_sec_001",
          amount: 100, // tampered! Expected 58882
          currency: "INR",
          status: "captured",
        }),
      },
    });
    const mismatchRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/verify",
      headers: { Authorization: `Bearer ${signAccessToken(approvedUnpaidUser._id)}` },
      body: {
        razorpay_order_id: "order_sec_001",
        razorpay_payment_id: "pay_sec_001",
        razorpay_signature: hijackSig,
      },
    });
    assert.equal(mismatchRes.status, 400);
    assert.equal(mismatchRes.json.code, "PAYMENT_AMOUNT_MISMATCH");
    assert.equal(activations, 0);

    // 3. Payment ID reuse across different order
    Payment.findOne = (q) => {
      if (q.razorpayPaymentId) return makeQueryChain({ razorpayOrderId: "order_other_999" });
      return makeQueryChain(ownerOrder);
    };
    setRazorpayClientForTesting({
      payments: {
        fetch: async () => ({
          id: "pay_reused_001",
          order_id: "order_sec_001",
          amount: 58882,
          currency: "INR",
          status: "captured",
        }),
      },
    });
    const reuseSig = crypto
      .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update("order_sec_001|pay_reused_001")
      .digest("hex");
    const reuseRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/verify",
      headers: { Authorization: `Bearer ${signAccessToken(approvedUnpaidUser._id)}` },
      body: {
        razorpay_order_id: "order_sec_001",
        razorpay_payment_id: "pay_reused_001",
        razorpay_signature: reuseSig,
      },
    });
    assert.equal(reuseRes.status, 409);
    assert.equal(reuseRes.json.code, "PAYMENT_ID_REUSE");
    assert.equal(activations, 0);
  } finally {
    setRazorpayClientForTesting(null);
    User.findOne = origUserFindOne;
    Payment.findOne = origPaymentFindOne;
    Payment.updateOne = origPaymentUpdateOne;
    User.findByIdAndUpdate = origUserUpdate;
    PaymentEvent.create = origEventCreate;
  }
});

test("Reconcile recovers deducted captured payment and superadmin payment ledger returns full details", async () => {
  const origUserFindOne = User.findOne;
  const origUserFind = User.find;
  const origUserFindById = User.findById;
  const origUserUpdate = User.findByIdAndUpdate;
  const origPaymentFindOne = Payment.findOne;
  const origPaymentFind = Payment.find;
  const origPaymentCount = Payment.countDocuments;
  const origPaymentUpdate = Payment.findOneAndUpdate;
  const origPaymentUpdateOne = Payment.updateOne;
  const origEventFind = PaymentEvent.find;

  const stuckOrder = {
    _id: "665200000000000000007301",
    userId: approvedUnpaidUser._id,
    organizationId: approvedUnpaidUser.organizationId,
    razorpayOrderId: "order_stuck_001",
    amount: 58882,
    baseAmount: 49900,
    gstRatePercent: 18,
    gstAmount: 8982,
    currency: "INR",
    status: "created",
    securityFlags: [],
    metadata: {},
  };
  let userStore = { ...approvedUnpaidUser };

  Payment.findOne = (q) => makeQueryChain(q.razorpayPaymentId ? null : stuckOrder);
  Payment.findOneAndUpdate = (f, u) => {
    Object.assign(stuckOrder, u.$set);
    return makeQueryChain(stuckOrder);
  };
  Payment.updateOne = async () => ({ acknowledged: true });
  User.findById = () => makeQueryChain(userStore);
  User.findByIdAndUpdate = (id, u) => {
    userStore = { ...userStore, ...u.$set };
    return makeQueryChain(userStore);
  };
  setRazorpayClientForTesting({
    orders: {
      fetchPayments: async () => ({
        items: [
          {
            id: "pay_stuck_captured",
            order_id: "order_stuck_001",
            amount: 58882,
            currency: "INR",
            status: "captured",
            method: "upi",
            vpa: "buyer@okaxis",
            fee: 1388,
            tax: 212,
          },
        ],
      }),
    },
  });

  try {
    // 1. User self-reconciles stuck order and gets activated
    User.findOne = () => makeQueryChain(userStore);
    const recRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/reconcile",
      headers: { Authorization: `Bearer ${signAccessToken(userStore._id)}` },
      body: { orderId: "order_stuck_001" },
    });
    assert.equal(recRes.status, 200);
    assert.equal(recRes.json.outcome, "captured");
    assert.equal(recRes.json.hasActiveSubscription, true);
    assert.equal(stuckOrder.status, "paid");
    assert.equal(stuckOrder.vpa, "buyer@okaxis");
    assert.equal(stuckOrder.fee, 1388);

    // 2. Regular user blocked from superadmin ledger (403)
    const forbidden = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/payments",
      headers: { Authorization: `Bearer ${signAccessToken(userStore._id)}` },
    });
    assert.equal(forbidden.status, 403);

    // 3. Superadmin gets full ledger + GST summary + customer + event trail
    const superAdmin = {
      ...approvedUnpaidUser,
      _id: "665200000000000000009599",
      email: "info@jervix.com",
      role: "admin",
      isSuperAdmin: true,
    };
    User.findOne = () => makeQueryChain(superAdmin);
    User.find = () => ({
      select() { return this; },
      lean: async () => [userStore],
    });
    Payment.find = () => ({
      select() { return this; },
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      lean: async () => [stuckOrder],
    });
    Payment.countDocuments = async () => 1;
    PaymentEvent.find = () => ({
      sort() { return this; },
      lean: async () => [
        {
          _id: "665200000000000000006001",
          eventType: "PAYMENT_RECONCILED",
          source: "reconcile",
          severity: "info",
          status: "captured",
          message: "Self-reconcile captured",
          createdAt: new Date(),
        },
      ],
    });

    const superToken = signAccessToken(superAdmin._id);
    const ledgerRes = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/payments",
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(ledgerRes.status, 200);
    assert.equal(ledgerRes.json.summary.paidCount, 1);
    assert.equal(ledgerRes.json.summary.revenueINR, 588.82);
    assert.equal(ledgerRes.json.summary.baseRevenueINR, 499);
    assert.equal(ledgerRes.json.summary.gstCollectedINR, 89.82);
    assert.equal(ledgerRes.json.payments[0].vpa, "buyer@okaxis");
    assert.equal(ledgerRes.json.payments[0].user.email, "buyer@acme.com");

    const evRes = await invokeApp({
      method: "GET",
      url: "/api/v1/admin/payments/order_stuck_001/events",
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(evRes.status, 200);
    assert.equal(evRes.json.events.length, 1);
    assert.equal(evRes.json.events[0].eventType, "PAYMENT_RECONCILED");
  } finally {
    setRazorpayClientForTesting(null);
    User.findOne = origUserFindOne;
    User.find = origUserFind;
    User.findById = origUserFindById;
    User.findByIdAndUpdate = origUserUpdate;
    Payment.findOne = origPaymentFindOne;
    Payment.find = origPaymentFind;
    Payment.countDocuments = origPaymentCount;
    Payment.findOneAndUpdate = origPaymentUpdate;
    Payment.updateOne = origPaymentUpdateOne;
    PaymentEvent.find = origEventFind;
  }
});

test("POST /api/v1/payments/:orderId/invoice-downloaded tracks downloads for owner and superadmin and blocks others", async () => {
  const origUserFindOne = User.findOne;
  const origPaymentFindOne = Payment.findOne;
  const origPaymentUpdate = Payment.findOneAndUpdate;
  const origEventCreate = PaymentEvent.create;

  const doc = {
    _id: "665200000000000000007401",
    userId: approvedUnpaidUser._id,
    organizationId: approvedUnpaidUser.organizationId,
    razorpayOrderId: "order_inv_001",
    razorpayPaymentId: "pay_inv_001",
    amount: 58882,
    currency: "INR",
    status: "paid",
    invoiceDownloaded: false,
    invoiceDownloadCount: 0,
  };
  const loggedEvents = [];

  Payment.findOne = () => makeQueryChain(doc);
  Payment.findOneAndUpdate = (f, u) => {
    if (u.$set) Object.assign(doc, u.$set);
    if (u.$inc?.invoiceDownloadCount) doc.invoiceDownloadCount += u.$inc.invoiceDownloadCount;
    return makeQueryChain(doc);
  };
  PaymentEvent.create = async (ev) => {
    loggedEvents.push(ev);
    return ev;
  };

  try {
    // Unauth -> 401
    const unauth = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/order_inv_001/invoice-downloaded",
      body: { format: "pdf" },
    });
    assert.equal(unauth.status, 401);

    // Other user -> 403
    const otherUser = { ...approvedUnpaidUser, _id: "665200000000000000009998", email: "other@acme.com" };
    User.findOne = () => makeQueryChain(otherUser);
    const forbidden = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/order_inv_001/invoice-downloaded",
      headers: { Authorization: `Bearer ${signAccessToken(otherUser._id)}` },
      body: { format: "pdf" },
    });
    assert.equal(forbidden.status, 403);

    // Owner downloads PDF
    User.findOne = () => makeQueryChain(approvedUnpaidUser);
    const ownerRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/order_inv_001/invoice-downloaded",
      headers: { Authorization: `Bearer ${signAccessToken(approvedUnpaidUser._id)}` },
      body: { format: "pdf" },
    });
    assert.equal(ownerRes.status, 200);
    assert.equal(ownerRes.json.invoiceDownloaded, true);
    assert.equal(ownerRes.json.invoiceDownloadCount, 1);
    assert.equal(ownerRes.json.invoiceLastFormat, "pdf");

    // Superadmin downloads HTML
    const superAdmin = {
      ...approvedUnpaidUser,
      _id: "665200000000000000009599",
      email: "info@jervix.com",
      role: "admin",
      isSuperAdmin: true,
    };
    User.findOne = () => makeQueryChain(superAdmin);
    const adminRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/order_inv_001/invoice-downloaded",
      headers: { Authorization: `Bearer ${signAccessToken(superAdmin._id)}` },
      body: { format: "html" },
    });
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.json.invoiceDownloadCount, 2);
    assert.equal(adminRes.json.invoiceLastFormat, "html");
    assert.equal(loggedEvents.length, 2);
    assert.equal(loggedEvents[0].eventType, "INVOICE_DOWNLOADED");
    assert.equal(loggedEvents[1].source, "admin");
  } finally {
    User.findOne = origUserFindOne;
    Payment.findOne = origPaymentFindOne;
    Payment.findOneAndUpdate = origPaymentUpdate;
    PaymentEvent.create = origEventCreate;
  }
});

test("PRO_PLAN_BASE_AMOUNT_PAISE=100 creates ₹1 + 18% GST (118 paise) live-test order and rejects <100", async () => {
  const origBase = process.env.PRO_PLAN_BASE_AMOUNT_PAISE;
  const origGst = process.env.PRO_PLAN_GST_RATE_PERCENT;
  const origUserFindOne = User.findOne;
  const origUserUpdate = User.findByIdAndUpdate;
  const origPaymentCreate = Payment.create;
  const origEventCreate = PaymentEvent.create;

  let razorpayPayload = null;
  let storedPayment = null;

  setRazorpayClientForTesting({
    orders: {
      create: async (payload) => {
        razorpayPayload = payload;
        return {
          id: "order_live_1rs_test",
          amount: payload.amount,
          currency: payload.currency,
          receipt: payload.receipt,
        };
      },
    },
  });

  User.findOne = () => makeQueryChain(approvedUnpaidUser);
  User.findByIdAndUpdate = async () => approvedUnpaidUser;
  Payment.create = async (doc) => {
    storedPayment = doc;
    return { _id: "665200000000000000009777", ...doc };
  };
  PaymentEvent.create = async () => ({});

  try {
    process.env.PRO_PLAN_BASE_AMOUNT_PAISE = "100";
    process.env.PRO_PLAN_GST_RATE_PERCENT = "18";

    const res = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/create-order",
      headers: { Authorization: `Bearer ${signAccessToken(approvedUnpaidUser._id)}` },
    });

    assert.equal(res.status, 201);
    assert.equal(razorpayPayload.amount, 118);
    assert.equal(razorpayPayload.notes.baseAmount, "100");
    assert.equal(razorpayPayload.notes.gstAmount, "18");
    assert.equal(razorpayPayload.notes.totalAmount, "118");
    assert.equal(res.json.amount, 118);
    assert.equal(res.json.baseAmount, 100);
    assert.equal(res.json.gstRatePercent, 18);
    assert.equal(res.json.gstAmount, 18);
    assert.equal(res.json.pricing.baseAmountINR, 1);
    assert.equal(res.json.pricing.gstAmountINR, 0.18);
    assert.equal(res.json.pricing.totalAmountINR, 1.18);
    assert.equal(storedPayment.amount, 118);
    assert.equal(storedPayment.baseAmount, 100);
    assert.equal(storedPayment.gstAmount, 18);

    // Below ₹1 (e.g. 0 or 50 paise) safely falls back to ₹499 + 18% GST (58882)
    process.env.PRO_PLAN_BASE_AMOUNT_PAISE = "50";
    const fallbackRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/create-order",
      headers: { Authorization: `Bearer ${signAccessToken(approvedUnpaidUser._id)}` },
    });
    assert.equal(fallbackRes.status, 201);
    assert.equal(fallbackRes.json.amount, 58882);
    assert.equal(fallbackRes.json.baseAmount, 49900);
    assert.equal(fallbackRes.json.gstAmount, 8982);
  } finally {
    if (origBase === undefined) delete process.env.PRO_PLAN_BASE_AMOUNT_PAISE;
    else process.env.PRO_PLAN_BASE_AMOUNT_PAISE = origBase;
    if (origGst === undefined) delete process.env.PRO_PLAN_GST_RATE_PERCENT;
    else process.env.PRO_PLAN_GST_RATE_PERCENT = origGst;
    User.findOne = origUserFindOne;
    User.findByIdAndUpdate = origUserUpdate;
    Payment.create = origPaymentCreate;
    PaymentEvent.create = origEventCreate;
    setRazorpayClientForTesting(null);
  }
});

test("GET /api/v1/payments/pricing returns public read-only pricing synced with env and create-order", async () => {
  const origBase = process.env.PRO_PLAN_BASE_AMOUNT_PAISE;
  const origGst = process.env.PRO_PLAN_GST_RATE_PERCENT;

  try {
    delete process.env.PRO_PLAN_BASE_AMOUNT_PAISE;
    delete process.env.PRO_PLAN_GST_RATE_PERCENT;

    const defaultRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/pricing",
    });

    assert.equal(defaultRes.status, 200);
    assert.deepEqual(defaultRes.json, {
      success: true,
      plan: "pro_499",
      currency: "INR",
      amount: 58882,
      baseAmount: 49900,
      gstRatePercent: 18,
      gstAmount: 8982,
      pricing: {
        baseAmount: 49900,
        baseAmountINR: 499,
        gstRatePercent: 18,
        gstAmount: 8982,
        gstAmountINR: 89.82,
        totalAmount: 58882,
        totalAmountINR: 588.82,
      },
    });

    process.env.PRO_PLAN_BASE_AMOUNT_PAISE = "100";
    process.env.PRO_PLAN_GST_RATE_PERCENT = "18";

    const overrideRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/pricing",
    });

    assert.equal(overrideRes.status, 200);
    assert.deepEqual(overrideRes.json, {
      success: true,
      plan: "pro_499",
      currency: "INR",
      amount: 118,
      baseAmount: 100,
      gstRatePercent: 18,
      gstAmount: 18,
      pricing: {
        baseAmount: 100,
        baseAmountINR: 1,
        gstRatePercent: 18,
        gstAmount: 18,
        gstAmountINR: 0.18,
        totalAmount: 118,
        totalAmountINR: 1.18,
      },
    });
  } finally {
    if (origBase === undefined) delete process.env.PRO_PLAN_BASE_AMOUNT_PAISE;
    else process.env.PRO_PLAN_BASE_AMOUNT_PAISE = origBase;
    if (origGst === undefined) delete process.env.PRO_PLAN_GST_RATE_PERCENT;
    else process.env.PRO_PLAN_GST_RATE_PERCENT = origGst;
  }
});
