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
process.env.RAZORPAY_KEY_ID = "rzp_test_key123";
process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_abc";
process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_secret_xyz";

const { default: app } = await import("../src/app.js");
const { env } = await import("../src/config/env.js");
const { User } = await import("../src/models/user.model.js");
const { Payment } = await import("../src/models/payment.model.js");
const { PaymentEvent } = await import("../src/models/paymentEvent.model.js");
const { AuditLog } = await import("../src/models/auditLog.model.js");
const { ActivityLog } = await import("../src/models/activityLog.model.js");
const { setRazorpayClientForTesting } = await import("../src/services/razorpay.service.js");
const {
  SUPPLIER_ADDRESS_LINE,
  SUPPLIER_GSTIN,
  SUPPLIER_STATE_CODE,
  amountPaiseToWords,
  calculateGstBreakdown,
  validateBillingProfile,
} = await import("../src/utils/billing.util.js");
const {
  buildInvoiceDataFromPayment,
  generateGstInvoicePdfBuffer,
} = await import("../src/services/invoicePdf.service.js");

AuditLog.create = async () => ({});
ActivityLog.create = async () => ({});
PaymentEvent.create = async () => ({});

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

    const payload = body !== undefined
      ? Buffer.from(JSON.stringify(body))
      : Buffer.alloc(0);

    const req = new http.IncomingMessage(reqSocket);
    req.method = method;
    req.url = url;
    req.headers = {
      ...Object.fromEntries(
        Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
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
      const rawBuf = Buffer.concat(chunks);
      const separator = Buffer.from("\r\n\r\n");
      const idx = rawBuf.indexOf(separator);
      const bodyBuf = idx >= 0 ? rawBuf.subarray(idx + 4) : rawBuf;
      let json = null;
      try {
        json = bodyBuf.length ? JSON.parse(bodyBuf.toString("utf8")) : null;
      } catch {
        json = null;
      }
      resolve({ status: res.statusCode, headers: res.getHeaders(), bodyBuf, json });
    });

    res.on("error", reject);
    app(req, res, reject);
    setImmediate(() => {
      if (payload.length > 0) req.push(payload);
      req.push(null);
    });
  });

const makeQueryChain = (doc) => ({
  select() { return this; },
  lean: async () => doc,
  then(resolve, reject) { return Promise.resolve(doc).then(resolve, reject); },
});

const delhiUser = {
  _id: "665300000000000000001001",
  name: "Aarav Mehta",
  email: "aarav@delhibiz.in",
  companyName: "Delhi Biz Pvt Ltd",
  organizationId: "665300000000000000002001",
  role: "owner",
  isSuperAdmin: false,
  approvalStatus: "approved",
  plan: "pro_499",
  subscriptionStatus: "active",
  planStartedAt: new Date("2026-12-01T00:00:00.000Z"),
  planValidTill: new Date("2026-12-31T00:00:00.000Z"),
  billingAddress: {
    line1: "Plot 12, Connaught Place",
    city: "New Delhi",
    state: "Delhi",
    stateCode: "07",
    pincode: "110001",
  },
  customerGstin: "07AAACD1234F1Z5",
  tokenVersion: 0,
};

const biharUser = {
  _id: "665300000000000000001002",
  name: "Ravi Kumar",
  email: "ravi@patnatraders.in",
  companyName: "Patna Traders",
  organizationId: "665300000000000000002002",
  role: "owner",
  isSuperAdmin: false,
  approvalStatus: "approved",
  plan: "pro_499",
  subscriptionStatus: "active",
  planStartedAt: new Date("2026-12-01T00:00:00.000Z"),
  planValidTill: new Date("2026-12-31T00:00:00.000Z"),
  billingAddress: {
    line1: "Fraser Road, Dakbunglow Crossing",
    city: "Patna",
    state: "Bihar",
    stateCode: "10",
    pincode: "800001",
  },
  customerGstin: "",
  tokenVersion: 0,
};

const incompleteUser = {
  _id: "665300000000000000001003",
  name: "Incomplete User",
  email: "incomplete@example.com",
  companyName: "Incomplete Co",
  organizationId: "665300000000000000002003",
  role: "owner",
  isSuperAdmin: false,
  approvalStatus: "approved",
  plan: "pro_499",
  subscriptionStatus: "active",
  planStartedAt: new Date("2026-12-01T00:00:00.000Z"),
  planValidTill: new Date("2026-12-31T00:00:00.000Z"),
  billingAddress: { line1: "", city: "", state: "", stateCode: "", pincode: "" },
  customerGstin: "",
  tokenVersion: 0,
};

test("User schema validates billingAddress and optional customerGstin", () => {
  const validDelhi = new User({
    name: "Delhi User",
    email: "delhi@test.in",
    password: "password123",
    companyName: "Delhi Co",
    billingAddress: delhiUser.billingAddress,
    customerGstin: "07AAACD1234F1Z5",
  });
  assert.equal(validDelhi.validateSync(), undefined);

  const validBiharNoGstin = new User({
    name: "Bihar User",
    email: "bihar@test.in",
    password: "password123",
    companyName: "Bihar Co",
    billingAddress: biharUser.billingAddress,
    customerGstin: "",
  });
  assert.equal(validBiharNoGstin.validateSync(), undefined);

  const badStateCode = new User({
    name: "Bad State",
    email: "badstate@test.in",
    password: "password123",
    companyName: "Bad Co",
    billingAddress: { ...delhiUser.billingAddress, stateCode: "99" },
  });
  assert.ok(badStateCode.validateSync()?.errors?.["billingAddress.stateCode"]);

  const badPincode = new User({
    name: "Bad Pin",
    email: "badpin@test.in",
    password: "password123",
    companyName: "Bad Co",
    billingAddress: { ...delhiUser.billingAddress, pincode: "123" },
  });
  assert.ok(badPincode.validateSync()?.errors?.["billingAddress.pincode"]);

  const badGstin = new User({
    name: "Bad GSTIN",
    email: "badgstin@test.in",
    password: "password123",
    companyName: "Bad Co",
    customerGstin: "INVALIDGSTIN",
  });
  assert.ok(badGstin.validateSync()?.errors?.customerGstin);

  assert.equal(validateBillingProfile(incompleteUser).complete, false);
  assert.deepEqual(validateBillingProfile(incompleteUser).missingFields, [
    "billingAddress.line1",
    "billingAddress.city",
    "billingAddress.state",
    "billingAddress.stateCode",
    "billingAddress.pincode",
  ]);
});

test("calculateGstBreakdown splits CGST 9% + SGST 9% for Delhi (07) and IGST 18% for Bihar (10)", () => {
  assert.equal(SUPPLIER_STATE_CODE, "07");

  const delhi = calculateGstBreakdown({
    baseAmountPaise: 49900,
    gstRatePercent: 18,
    billingStateCode: "07",
  });
  assert.equal(delhi.taxType, "CGST_SGST");
  assert.equal(delhi.gstAmount, 8982);
  assert.equal(delhi.totalAmount, 58882);
  assert.equal(delhi.cgstRatePercent, 9);
  assert.equal(delhi.cgstAmount, 4491);
  assert.equal(delhi.sgstRatePercent, 9);
  assert.equal(delhi.sgstAmount, 4491);
  assert.equal(delhi.igstRatePercent, 0);
  assert.equal(delhi.igstAmount, 0);
  assert.equal(delhi.placeOfSupply, "Delhi (07)");

  const bihar = calculateGstBreakdown({
    baseAmountPaise: 49900,
    gstRatePercent: 18,
    billingStateCode: "10",
  });
  assert.equal(bihar.taxType, "IGST");
  assert.equal(bihar.gstAmount, 8982);
  assert.equal(bihar.totalAmount, 58882);
  assert.equal(bihar.cgstRatePercent, 0);
  assert.equal(bihar.cgstAmount, 0);
  assert.equal(bihar.sgstRatePercent, 0);
  assert.equal(bihar.sgstAmount, 0);
  assert.equal(bihar.igstRatePercent, 18);
  assert.equal(bihar.igstAmount, 8982);
  assert.equal(bihar.placeOfSupply, "Bihar (10)");

  assert.equal(
    amountPaiseToWords(58882),
    "Five Hundred Eighty Eight Rupees and Eighty Two Paise Only",
  );
});

test("GET /api/v1/payments/pricing?stateCode=... returns live tax split preview", async () => {
  const delhiRes = await invokeApp({ method: "GET", url: "/api/v1/payments/pricing?stateCode=07" });
  assert.equal(delhiRes.status, 200);
  assert.equal(delhiRes.json.tax.taxType, "CGST_SGST");
  assert.equal(delhiRes.json.tax.cgstAmount, 4491);
  assert.equal(delhiRes.json.tax.sgstAmount, 4491);
  assert.equal(delhiRes.json.tax.igstAmount, 0);

  const biharRes = await invokeApp({ method: "GET", url: "/api/v1/payments/pricing?stateCode=10" });
  assert.equal(biharRes.status, 200);
  assert.equal(biharRes.json.tax.taxType, "IGST");
  assert.equal(biharRes.json.tax.igstAmount, 8982);
  assert.equal(biharRes.json.tax.cgstAmount, 0);
  assert.equal(biharRes.json.tax.sgstAmount, 0);
});

test("PUT /api/v1/auth/profile updates billingAddress and customerGstin and validates completeness", async () => {
  const origFindOne = User.findOne;
  const origFindOneAndUpdate = User.findOneAndUpdate;
  let capturedUpdate = null;

  User.findOne = () => makeQueryChain(incompleteUser);
  User.findOneAndUpdate = (f, u) => {
    capturedUpdate = u.$set;
    return makeQueryChain({ ...incompleteUser, ...u.$set });
  };

  try {
    const badRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/auth/profile",
      headers: { Authorization: `Bearer ${signAccessToken(incompleteUser._id)}` },
      body: {
        billingAddress: { line1: "Only Line 1" },
      },
    });
    assert.equal(badRes.status, 400);

    const okRes = await invokeApp({
      method: "PUT",
      url: "/api/v1/auth/profile",
      headers: { Authorization: `Bearer ${signAccessToken(incompleteUser._id)}` },
      body: {
        billingAddress: biharUser.billingAddress,
        customerGstin: "10AAACR1234F1Z2",
      },
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.json.user.billingProfileComplete, true);
    assert.equal(okRes.json.user.billingAddress.stateCode, "10");
    assert.equal(okRes.json.user.customerGstin, "10AAACR1234F1Z2");
    assert.equal(capturedUpdate.billingAddress.city, "Patna");
  } finally {
    User.findOne = origFindOne;
    User.findOneAndUpdate = origFindOneAndUpdate;
  }
});

test("Delhi (CGST+SGST) and Patna/Bihar (IGST) create-order snapshots stay immutable in PDF invoices", async () => {
  const origUserFindOne = User.findOne;
  const origUserUpdate = User.findByIdAndUpdate;
  const origPaymentCreate = Payment.create;
  const origPaymentFindOne = Payment.findOne;
  const origPaymentUpdate = Payment.findOneAndUpdate;

  const store = new Map();
  let orderCounter = 0;

  setRazorpayClientForTesting({
    orders: {
      create: async (payload) => {
        orderCounter += 1;
        return {
          id: `order_gst_${orderCounter}`,
          amount: payload.amount,
          currency: payload.currency,
          receipt: payload.receipt,
        };
      },
    },
  });

  User.findByIdAndUpdate = async () => ({});
  Payment.create = async (doc) => {
    const saved = { _id: `66530000000000000000900${orderCounter}`, ...doc, createdAt: new Date("2026-12-26T00:00:00.000Z") };
    store.set(doc.razorpayOrderId, saved);
    return saved;
  };
  Payment.findOne = (filter) => makeQueryChain(store.get(filter.razorpayOrderId) || null);
  Payment.findOneAndUpdate = (filter, update) => {
    const existing = store.get(filter.razorpayOrderId);
    if (!existing) return makeQueryChain(null);
    if (update.$set) Object.assign(existing, update.$set);
    if (update.$inc?.invoiceDownloadCount) {
      existing.invoiceDownloadCount = (existing.invoiceDownloadCount || 0) + update.$inc.invoiceDownloadCount;
    }
    store.set(filter.razorpayOrderId, existing);
    return makeQueryChain(existing);
  };

  try {
    // 1. Delhi checkout order snapshots CGST 9% + SGST 9%
    User.findOne = () => makeQueryChain(delhiUser);
    const delhiOrderRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/create-order",
      headers: { Authorization: `Bearer ${signAccessToken(delhiUser._id)}` },
    });
    assert.equal(delhiOrderRes.status, 201);
    assert.equal(delhiOrderRes.json.taxType, "CGST_SGST");
    assert.equal(delhiOrderRes.json.cgstRatePercent, 9);
    assert.equal(delhiOrderRes.json.cgstAmount, 4491);
    assert.equal(delhiOrderRes.json.sgstRatePercent, 9);
    assert.equal(delhiOrderRes.json.sgstAmount, 4491);
    assert.equal(delhiOrderRes.json.igstAmount, 0);

    const delhiOrderId = delhiOrderRes.json.orderId;
    store.get(delhiOrderId).status = "paid";
    store.get(delhiOrderId).razorpayPaymentId = "pay_delhi_001";
    store.get(delhiOrderId).paidAt = new Date("2026-12-26T05:00:00.000Z");

    // Mutate user's profile to Maharashtra (27) AFTER checkout to prove invoice snapshot is immutable
    const movedDelhiUser = {
      ...delhiUser,
      billingAddress: {
        line1: "99 Marine Drive",
        city: "Mumbai",
        state: "Maharashtra",
        stateCode: "27",
        pincode: "400001",
      },
      customerGstin: "27AAACM9999F1Z1",
    };
    User.findOne = () => makeQueryChain(movedDelhiUser);

    const delhiPdfRes = await invokeApp({
      method: "GET",
      url: `/api/v1/payments/${delhiOrderId}/invoice.pdf`,
      headers: { Authorization: `Bearer ${signAccessToken(delhiUser._id)}` },
    });
    assert.equal(delhiPdfRes.status, 200);
    assert.equal(delhiPdfRes.headers["content-type"], "application/pdf");
    const delhiPdfText = delhiPdfRes.bodyBuf.toString("latin1");
    assert.ok(delhiPdfText.startsWith("%PDF-1.4"));
    assert.ok(delhiPdfText.includes("TAX INVOICE"));
    assert.ok(delhiPdfText.includes("Jervix Technologies"));
    assert.ok(delhiPdfText.includes(SUPPLIER_GSTIN));
    assert.ok(delhiPdfText.includes(SUPPLIER_ADDRESS_LINE));
    assert.ok(delhiPdfText.includes("Connaught Place"));
    assert.ok(delhiPdfText.includes("07AAACD1234F1Z5"));
    assert.ok(!delhiPdfText.includes("Marine Drive"));
    assert.ok(delhiPdfText.includes("998314"));
    assert.ok(delhiPdfText.includes("CGST \\(9%\\)"));
    assert.ok(delhiPdfText.includes("SGST \\(9%\\)"));
    assert.ok(delhiPdfText.includes("Rs. 44.91"));
    assert.ok(delhiPdfText.includes("IGST \\(0%\\)"));
    assert.ok(delhiPdfText.includes("Rs. 588.82"));
    assert.ok(delhiPdfText.includes("Five Hundred Eighty Eight Rupees and Eighty Two Paise Only"));

    // 2. Patna / Bihar checkout order snapshots IGST 18% (no buyer GSTIN)
    User.findOne = () => makeQueryChain(biharUser);
    const biharOrderRes = await invokeApp({
      method: "POST",
      url: "/api/v1/payments/create-order",
      headers: { Authorization: `Bearer ${signAccessToken(biharUser._id)}` },
    });
    assert.equal(biharOrderRes.status, 201);
    assert.equal(biharOrderRes.json.taxType, "IGST");
    assert.equal(biharOrderRes.json.cgstAmount, 0);
    assert.equal(biharOrderRes.json.sgstAmount, 0);
    assert.equal(biharOrderRes.json.igstRatePercent, 18);
    assert.equal(biharOrderRes.json.igstAmount, 8982);
    assert.equal(biharOrderRes.json.placeOfSupply, "Bihar (10)");

    const biharOrderId = biharOrderRes.json.orderId;
    store.get(biharOrderId).status = "paid";
    store.get(biharOrderId).razorpayPaymentId = "pay_bihar_001";
    store.get(biharOrderId).paidAt = new Date("2026-12-26T05:10:00.000Z");

    const biharJsonRes = await invokeApp({
      method: "GET",
      url: `/api/v1/payments/${biharOrderId}/invoice`,
      headers: { Authorization: `Bearer ${signAccessToken(biharUser._id)}` },
    });
    assert.equal(biharJsonRes.status, 200);
    assert.equal(biharJsonRes.json.invoice.tax.taxType, "IGST");
    assert.equal(biharJsonRes.json.invoice.tax.igstAmount, 8982);
    assert.equal(biharJsonRes.json.invoice.buyer.customerGstin, "");

    const biharPdfRes = await invokeApp({
      method: "GET",
      url: `/api/v1/payments/${biharOrderId}/invoice.pdf`,
      headers: { Authorization: `Bearer ${signAccessToken(biharUser._id)}` },
    });
    assert.equal(biharPdfRes.status, 200);
    assert.equal(biharPdfRes.headers["content-type"], "application/pdf");
    const biharPdfText = biharPdfRes.bodyBuf.toString("latin1");
    assert.ok(biharPdfText.startsWith("%PDF-1.4"));
    assert.ok(biharPdfText.includes("TAX INVOICE"));
    assert.ok(biharPdfText.includes("Fraser Road"));
    assert.ok(biharPdfText.includes("Patna"));
    assert.ok(biharPdfText.includes("State Code: 10"));
    assert.ok(biharPdfText.includes("IGST \\(18%\\)"));
    assert.ok(biharPdfText.includes("Rs. 89.82"));
    assert.ok(biharPdfText.includes("CGST \\(0%\\)"));
    assert.ok(biharPdfText.includes("SGST \\(0%\\)"));
    assert.ok(biharPdfText.includes("Rs. 588.82"));
    assert.ok(biharPdfText.includes("Five Hundred Eighty Eight Rupees and Eighty Two Paise Only"));

    // 3. Incomplete user without snapshot is blocked from downloading GST invoice PDF
    store.set("order_incomplete_01", {
      _id: "665300000000000000009099",
      userId: incompleteUser._id,
      razorpayOrderId: "order_incomplete_01",
      razorpayPaymentId: "pay_inc_001",
      amount: 58882,
      baseAmount: 49900,
      gstRatePercent: 18,
      gstAmount: 8982,
      currency: "INR",
      status: "paid",
      paidAt: new Date("2026-12-26T05:20:00.000Z"),
      billingAddress: null,
      customerGstin: "",
    });
    User.findOne = () => makeQueryChain(incompleteUser);
    const blockedRes = await invokeApp({
      method: "GET",
      url: "/api/v1/payments/order_incomplete_01/invoice.pdf",
      headers: { Authorization: `Bearer ${signAccessToken(incompleteUser._id)}` },
    });
    assert.equal(blockedRes.status, 400);
    assert.equal(blockedRes.json.code, "BILLING_PROFILE_INCOMPLETE");

    // Direct helper smoke check
    const inv = buildInvoiceDataFromPayment(store.get(delhiOrderId), null);
    const pdf = generateGstInvoicePdfBuffer(inv);
    assert.ok(pdf.length > 1000);
    assert.ok(pdf.toString("latin1").includes("%%EOF"));
  } finally {
    User.findOne = origUserFindOne;
    User.findByIdAndUpdate = origUserUpdate;
    Payment.create = origPaymentCreate;
    Payment.findOne = origPaymentFindOne;
    Payment.findOneAndUpdate = origPaymentUpdate;
    setRazorpayClientForTesting(null);
  }
});
