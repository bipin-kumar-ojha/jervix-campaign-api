import {
  DEFAULT_SAC_CODE,
  SUPPLIER_ADDRESS_LINE,
  SUPPLIER_EMAIL,
  SUPPLIER_GSTIN,
  SUPPLIER_NAME,
  SUPPLIER_STATE,
  SUPPLIER_STATE_CODE,
  SUPPLIER_WEBSITE,
  amountPaiseToWords,
  calculateGstBreakdown,
  formatBillingAddressSingleLine,
  generateInvoiceNumber,
  normalizeBillingAddress,
  normalizeGstin,
} from "../utils/billing.util.js";
import { computeNextPlanValidTill, resolvePaymentBreakdown } from "../utils/subscription.util.js";

const formatMoneyAscii = (paise) => {
  const value = (Number.isFinite(Number(paise)) ? Number(paise) : 0) / 100;
  return `Rs. ${value.toFixed(2)}`;
};

const formatDate = (iso) => {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
};

const formatRate = (rate) => {
  const n = Number(rate || 0);
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.?0+$/, "");
};

const toPdfAscii = (input) =>
  String(input ?? "")
    .replace(/₹/g, "Rs. ")
    .replace(/[–—]/g, "-")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/·/g, "|")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const escapePdfString = (input) =>
  toPdfAscii(input)
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");

const wrapText = (text, maxChars = 48) => {
  const clean = toPdfAscii(text);
  if (!clean) return [];
  const words = clean.split(" ");
  const lines = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
};

export const buildInvoiceDataFromPayment = (payment = {}, fallbackUser = null) => {
  const baseBreakdown = resolvePaymentBreakdown(payment);
  const frozenAddress = normalizeBillingAddress(payment.billingAddress);
  const userAddress = normalizeBillingAddress(fallbackUser?.billingAddress);
  const billingAddress = frozenAddress.line1 && frozenAddress.stateCode
    ? frozenAddress
    : userAddress;

  const customerGstin = payment.customerGstin
    ? normalizeGstin(payment.customerGstin)
    : normalizeGstin(fallbackUser?.customerGstin);

  const computedTax = calculateGstBreakdown({
    baseAmountPaise: baseBreakdown.baseAmount,
    gstRatePercent: baseBreakdown.gstRatePercent,
    billingStateCode: billingAddress.stateCode,
    billingState: billingAddress.state,
  });

  const hasStoredTaxSplit =
    payment.taxType
    && payment.taxType !== "UNSPECIFIED"
    && (Number(payment.cgstAmount || 0) + Number(payment.sgstAmount || 0) + Number(payment.igstAmount || 0) === baseBreakdown.gstAmount);

  const tax = hasStoredTaxSplit
    ? {
        baseAmount: baseBreakdown.baseAmount,
        gstRatePercent: baseBreakdown.gstRatePercent,
        gstAmount: baseBreakdown.gstAmount,
        totalAmount: baseBreakdown.amount,
        taxType: payment.taxType,
        supplierStateCode: payment.supplierStateCode || SUPPLIER_STATE_CODE,
        billingStateCode: billingAddress.stateCode,
        placeOfSupply: payment.placeOfSupply || computedTax.placeOfSupply,
        cgstRatePercent: Number(payment.cgstRatePercent || 0),
        cgstAmount: Number(payment.cgstAmount || 0),
        sgstRatePercent: Number(payment.sgstRatePercent || 0),
        sgstAmount: Number(payment.sgstAmount || 0),
        igstRatePercent: Number(payment.igstRatePercent || 0),
        igstAmount: Number(payment.igstAmount || 0),
      }
    : {
        ...computedTax,
        totalAmount: baseBreakdown.amount,
      };

  const paidAt = payment.paidAt || null;
  const createdAt = payment.createdAt || new Date();
  const isPaidLike = payment.status === "paid" || payment.status === "captured";
  const validPaidAt = paidAt && !Number.isNaN(new Date(paidAt).getTime()) ? new Date(paidAt) : null;
  const planStartedAt = payment.planStartedAt || (isPaidLike && validPaidAt ? validPaidAt : null);
  const planValidTill =
    payment.planValidTill
    || (isPaidLike && validPaidAt ? computeNextPlanValidTill(null, validPaidAt) : null);

  const invoiceNumber =
    payment.invoiceNumber
    || generateInvoiceNumber({
      orderId: payment.razorpayOrderId || payment.orderId,
      paidAt,
      createdAt,
    });

  const hasGst = tax.gstAmount > 0;
  const documentTitle = hasGst ? "TAX INVOICE" : "PAYMENT RECEIPT";

  return {
    documentTitle,
    invoiceNumber,
    invoiceDate: formatDate(paidAt || createdAt),
    orderId: payment.razorpayOrderId || payment.orderId || "",
    paymentId: payment.razorpayPaymentId || payment.paymentId || "-",
    status: String(payment.status || "paid").toUpperCase(),
    method: String(payment.method || "RAZORPAY").toUpperCase(),
    currency: String(payment.currency || "INR").toUpperCase(),
    plan: payment.plan || "pro_499",
    planLabel:
      !payment.plan || payment.plan === "pro_499"
        ? "JervixMail Pro Plan (pro_499)"
        : payment.plan,
    sacCode: payment.sacCode || DEFAULT_SAC_CODE,
    paidAt,
    planStartedAt,
    planValidTill,
    validity:
      planStartedAt || planValidTill
        ? `${formatDate(planStartedAt)} to ${formatDate(planValidTill)}`
        : "30 Days Subscription Access",
    supplier: {
      name: SUPPLIER_NAME,
      gstin: payment.supplierGstin || SUPPLIER_GSTIN,
      address: payment.supplierAddress || SUPPLIER_ADDRESS_LINE,
      state: SUPPLIER_STATE,
      stateCode: payment.supplierStateCode || SUPPLIER_STATE_CODE,
      email: SUPPLIER_EMAIL,
      website: SUPPLIER_WEBSITE,
    },
    buyer: {
      name: payment.buyerName || fallbackUser?.name || "",
      companyName: payment.buyerCompany || fallbackUser?.companyName || "",
      email: payment.buyerEmail || fallbackUser?.email || "",
      customerGstin: customerGstin || "",
      billingAddress,
      addressLine: formatBillingAddressSingleLine(billingAddress),
      stateCode: billingAddress.stateCode,
      state: billingAddress.state,
    },
    tax,
    amountInWords: amountPaiseToWords(tax.totalAmount),
  };
};

// Approximate Helvetica width estimation (in points) for clean right-alignment
const estimateTextWidth = (text, fontSize, isBold = false) => {
  const s = toPdfAscii(text);
  let width = 0;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if ("ilI.,:;!'| ".includes(ch)) width += 0.28;
    else if ("mwMW".includes(ch)) width += 0.84;
    else if (ch >= "A" && ch <= "Z") width += 0.67;
    else if (ch >= "0" && ch <= "9") width += 0.56;
    else width += 0.52;
  }
  return width * fontSize * (isBold ? 1.05 : 1.0);
};

/**
 * Generates a spec-compliant PDF 1.4 buffer for a GST Tax Invoice using
 * built-in Helvetica / Helvetica-Bold fonts (zero external dependencies).
 */
export const generateGstInvoicePdfBuffer = (invoice) => {
  const pageW = 595.28; // A4 width (pt)
  const pageH = 841.89; // A4 height (pt)
  const marginX = 40;
  const contentW = pageW - marginX * 2; // 515.28 pt
  const ops = [];

  const yPdf = (topY) => pageH - topY;
  const rgb = (hex) => {
    const h = hex.replace("#", "");
    const r = (Number.parseInt(h.slice(0, 2), 16) / 255).toFixed(3);
    const g = (Number.parseInt(h.slice(2, 4), 16) / 255).toFixed(3);
    const b = (Number.parseInt(h.slice(4, 6), 16) / 255).toFixed(3);
    return `${r} ${g} ${b}`;
  };

  const drawRect = (x, topY, w, h, { fill, stroke, lineWidth = 0.75 } = {}) => {
    const by = pageH - topY - h;
    ops.push("q");
    if (lineWidth) ops.push(`${lineWidth.toFixed(2)} w`);
    if (fill) ops.push(`${rgb(fill)} rg`);
    if (stroke) ops.push(`${rgb(stroke)} RG`);
    ops.push(`${x.toFixed(2)} ${by.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`);
    if (fill && stroke) ops.push("B");
    else if (fill) ops.push("f");
    else if (stroke) ops.push("S");
    ops.push("Q");
  };

  const drawLine = (x1, topY1, x2, topY2, { stroke = "#e2e8f0", lineWidth = 0.75 } = {}) => {
    ops.push("q");
    ops.push(`${lineWidth.toFixed(2)} w`);
    ops.push(`${rgb(stroke)} RG`);
    ops.push(`${x1.toFixed(2)} ${yPdf(topY1).toFixed(2)} m ${x2.toFixed(2)} ${yPdf(topY2).toFixed(2)} l S`);
    ops.push("Q");
  };

  const drawText = (
    text,
    x,
    topY,
    { size = 10, bold = false, color = "#0f172a", align = "left" } = {},
  ) => {
    const fontKey = bold ? "/F2" : "/F1";
    const safeText = escapePdfString(text);
    const tx = align === "right" ? x - estimateTextWidth(text, size, bold) : x;
    ops.push("BT");
    ops.push(`${fontKey} ${size.toFixed(2)} Tf`);
    ops.push(`${rgb(color)} rg`);
    ops.push(`1 0 0 1 ${tx.toFixed(2)} ${yPdf(topY).toFixed(2)} Tm`);
    ops.push(`(${safeText}) Tj`);
    ops.push("ET");
  };

  // Top brand accent strip
  drawRect(0, 0, pageW, 10, { fill: "#0d8a78" });

  // Outer card frame
  drawRect(marginX - 10, 26, contentW + 20, 780, { fill: "#ffffff", stroke: "#cbd5e1", lineWidth: 0.75 });

  // Header left: Supplier details
  let y = 52;
  drawText(invoice.supplier.name, marginX + 6, y, { size: 17, bold: true, color: "#0a2540" });
  y += 16;
  const supAddrLines = wrapText(invoice.supplier.address, 60);
  for (const line of supAddrLines) {
    drawText(line, marginX + 6, y, { size: 9, color: "#475569" });
    y += 12;
  }
  drawText(`State: ${invoice.supplier.state} (State Code: ${invoice.supplier.stateCode})`, marginX + 6, y, { size: 9, color: "#475569" });
  y += 12;
  drawText(`GSTIN: ${invoice.supplier.gstin}`, marginX + 6, y, { size: 9.5, bold: true, color: "#0f172a" });
  y += 12;
  drawText(`${invoice.supplier.email} | ${invoice.supplier.website}`, marginX + 6, y, { size: 8.5, color: "#64748b" });

  // Header right: Document Title & Invoice No
  drawText(invoice.documentTitle, marginX + contentW - 6, 56, {
    size: 19,
    bold: true,
    color: "#0a2540",
    align: "right",
  });
  drawText(`Invoice No: ${invoice.invoiceNumber}`, marginX + contentW - 6, 74, {
    size: 9.5,
    color: "#334155",
    align: "right",
  });
  drawText(`Invoice Date: ${invoice.invoiceDate}`, marginX + contentW - 6, 88, {
    size: 9,
    color: "#475569",
    align: "right",
  });
  drawRect(marginX + contentW - 72, 97, 66, 18, { fill: "#ecfdf5", stroke: "#6ee7b7", lineWidth: 0.75 });
  drawText(invoice.status, marginX + contentW - 24, 109.5, {
    size: 8.5,
    bold: true,
    color: "#047857",
    align: "right",
  });

  // Divider under header
  drawLine(marginX, 134, marginX + contentW, 134, { stroke: "#0d8a78", lineWidth: 1.5 });

  // Metadata strip (Order ID, Payment ID, Place of Supply, Payment Method)
  drawRect(marginX, 148, contentW, 44, { fill: "#f8fafc", stroke: "#e2e8f0" });
  const colW = contentW / 4;
  const metaItems = [
    ["ORDER ID", invoice.orderId || "-"],
    ["PAYMENT ID", invoice.paymentId || "-"],
    ["PLACE OF SUPPLY", invoice.tax.placeOfSupply || "-"],
    ["PAYMENT METHOD", invoice.method || "-"],
  ];
  metaItems.forEach(([label, val], i) => {
    const mx = marginX + i * colW + 8;
    drawText(label, mx, 163, { size: 7, bold: true, color: "#64748b" });
    drawText(val, mx, 179, { size: 8.5, bold: true, color: "#0f172a" });
  });

  // Two-column Buyer & Service boxes
  const boxTop = 206;
  const boxGap = 14;
  const boxW = (contentW - boxGap) / 2;
  const boxH = 114;

  // Billed To box
  drawRect(marginX, boxTop, boxW, boxH, { fill: "#f8fafc", stroke: "#e2e8f0" });
  drawText("BILLED TO (BUYER)", marginX + 10, boxTop + 16, { size: 8, bold: true, color: "#0d8a78" });
  let by = boxTop + 31;
  drawText(invoice.buyer.name || "-", marginX + 10, by, { size: 10, bold: true, color: "#0f172a" });
  by += 13;
  if (invoice.buyer.companyName) {
    drawText(invoice.buyer.companyName, marginX + 10, by, { size: 9, color: "#334155" });
    by += 12;
  }
  if (invoice.buyer.email) {
    drawText(invoice.buyer.email, marginX + 10, by, { size: 8.5, color: "#475569" });
    by += 12;
  }
  for (const addrLine of wrapText(invoice.buyer.addressLine || "-", 40).slice(0, 2)) {
    drawText(addrLine, marginX + 10, by, { size: 8.5, color: "#334155" });
    by += 11.5;
  }
  drawText(
    `State: ${invoice.buyer.state || "-"} (State Code: ${invoice.buyer.stateCode || "-"})`,
    marginX + 10,
    by,
    { size: 8.5, bold: true, color: "#334155" },
  );
  by += 11.5;
  if (invoice.buyer.customerGstin) {
    drawText(`GSTIN: ${invoice.buyer.customerGstin}`, marginX + 10, by, { size: 8.5, bold: true, color: "#0f172a" });
  }

  // Subscription / Supply Info box
  const rx = marginX + boxW + boxGap;
  drawRect(rx, boxTop, boxW, boxH, { fill: "#f8fafc", stroke: "#e2e8f0" });
  drawText("SUBSCRIPTION DETAILS", rx + 10, boxTop + 16, { size: 8, bold: true, color: "#0d8a78" });
  drawText(invoice.planLabel, rx + 10, boxTop + 32, { size: 10, bold: true, color: "#0f172a" });
  drawText(`SAC Code: ${invoice.sacCode}`, rx + 10, boxTop + 47, { size: 9, color: "#334155" });
  drawText(`Service Period: ${invoice.validity}`, rx + 10, boxTop + 61, { size: 9, color: "#334155" });
  drawText(`Currency: ${invoice.currency}`, rx + 10, boxTop + 75, { size: 9, color: "#334155" });
  const taxModeLabel =
    invoice.tax.taxType === "CGST_SGST"
      ? "Intra-State Supply (CGST + SGST)"
      : invoice.tax.taxType === "IGST"
        ? "Inter-State Supply (IGST)"
        : "Standard Supply";
  drawText(`Supply Type: ${taxModeLabel}`, rx + 10, boxTop + 89, { size: 8.5, bold: true, color: "#0a2540" });

  // Line Item & Tax Table Header
  const tblTop = 340;
  drawRect(marginX, tblTop, contentW, 24, { fill: "#0a2540" });
  drawText("DESCRIPTION", marginX + 10, tblTop + 15.5, { size: 8, bold: true, color: "#ffffff" });
  drawText("SAC", marginX + 275, tblTop + 15.5, { size: 8, bold: true, color: "#ffffff" });
  drawText("RATE", marginX + 355, tblTop + 15.5, { size: 8, bold: true, color: "#ffffff", align: "right" });
  drawText("AMOUNT", marginX + contentW - 10, tblTop + 15.5, { size: 8, bold: true, color: "#ffffff", align: "right" });

  // Primary item row
  let ry = tblTop + 24;
  drawRect(marginX, ry, contentW, 44, { fill: "#ffffff", stroke: "#e2e8f0" });
  drawText(invoice.planLabel, marginX + 10, ry + 18, { size: 9.5, bold: true, color: "#0f172a" });
  drawText(`Monthly SaaS Email Campaign Platform (${invoice.validity})`, marginX + 10, ry + 32, {
    size: 8,
    color: "#64748b",
  });
  drawText(invoice.sacCode, marginX + 275, ry + 22, { size: 9, color: "#334155" });
  drawText(formatMoneyAscii(invoice.tax.baseAmount), marginX + 355, ry + 22, {
    size: 9,
    color: "#334155",
    align: "right",
  });
  drawText(formatMoneyAscii(invoice.tax.baseAmount), marginX + contentW - 10, ry + 22, {
    size: 9.5,
    bold: true,
    color: "#0f172a",
    align: "right",
  });
  ry += 44;

  // Tax split rows
  const drawSummaryRow = (label, rateText, amountPaise, { shade = "#f8fafc", bold = false, accent = false } = {}) => {
    const rowH = bold ? 28 : 24;
    drawRect(marginX, ry, contentW, rowH, { fill: accent ? "#f0fdfa" : shade, stroke: "#e2e8f0" });
    drawText(label, marginX + 10, ry + (bold ? 18 : 15.5), {
      size: bold ? 10.5 : 9,
      bold,
      color: accent ? "#0a2540" : "#334155",
    });
    if (rateText) {
      drawText(rateText, marginX + 355, ry + (bold ? 18 : 15.5), {
        size: 8.5,
        color: "#475569",
        align: "right",
      });
    }
    drawText(formatMoneyAscii(amountPaise), marginX + contentW - 10, ry + (bold ? 18 : 15.5), {
      size: bold ? 11 : 9,
      bold,
      color: accent ? "#0d8a78" : "#0f172a",
      align: "right",
    });
    ry += rowH;
  };

  drawSummaryRow("Taxable Value (Subtotal)", "-", invoice.tax.baseAmount, { shade: "#f8fafc" });

  if (invoice.tax.taxType === "CGST_SGST") {
    drawSummaryRow(
      `CGST (${formatRate(invoice.tax.cgstRatePercent)}%)`,
      `${formatRate(invoice.tax.cgstRatePercent)}%`,
      invoice.tax.cgstAmount,
      { shade: "#ffffff" },
    );
    drawSummaryRow(
      `SGST (${formatRate(invoice.tax.sgstRatePercent)}%)`,
      `${formatRate(invoice.tax.sgstRatePercent)}%`,
      invoice.tax.sgstAmount,
      { shade: "#f8fafc" },
    );
    drawSummaryRow("IGST (0%)", "0%", 0, { shade: "#ffffff" });
  } else if (invoice.tax.taxType === "IGST") {
    drawSummaryRow("CGST (0%)", "0%", 0, { shade: "#ffffff" });
    drawSummaryRow("SGST (0%)", "0%", 0, { shade: "#f8fafc" });
    drawSummaryRow(
      `IGST (${formatRate(invoice.tax.igstRatePercent)}%)`,
      `${formatRate(invoice.tax.igstRatePercent)}%`,
      invoice.tax.igstAmount,
      { shade: "#ffffff" },
    );
  } else if (invoice.tax.gstAmount > 0) {
    drawSummaryRow(
      `GST (${formatRate(invoice.tax.gstRatePercent)}%)`,
      `${formatRate(invoice.tax.gstRatePercent)}%`,
      invoice.tax.gstAmount,
      { shade: "#ffffff" },
    );
  }

  drawSummaryRow("Total Invoice Amount", "", invoice.tax.totalAmount, { bold: true, accent: true });

  // Amount in words box
  ry += 18;
  drawRect(marginX, ry, contentW, 44, { fill: "#f8fafc", stroke: "#e2e8f0" });
  drawText("AMOUNT IN WORDS", marginX + 10, ry + 15, { size: 7.5, bold: true, color: "#0d8a78" });
  const wordLines = wrapText(invoice.amountInWords, 82);
  let wy = ry + 30;
  for (const line of wordLines.slice(0, 2)) {
    drawText(line, marginX + 10, wy, { size: 9.5, bold: true, color: "#0f172a" });
    wy += 12;
  }

  // Footer
  const footY = 740;
  drawLine(marginX, footY, marginX + contentW, footY, { stroke: "#cbd5e1", lineWidth: 0.75 });
  drawText(
    "This is a computer-generated tax invoice issued by Jervix Technologies. No signature is required.",
    marginX + 6,
    footY + 18,
    { size: 8.5, color: "#64748b" },
  );
  drawText(
    `Reverse Charge: No | Supplier GSTIN: ${invoice.supplier.gstin} | SAC: ${invoice.sacCode}`,
    marginX + 6,
    footY + 32,
    { size: 8, color: "#64748b" },
  );
  drawText("Authorized Signatory", marginX + contentW - 6, footY + 18, {
    size: 8.5,
    bold: true,
    color: "#334155",
    align: "right",
  });
  drawText(invoice.supplier.name, marginX + contentW - 6, footY + 32, {
    size: 8.5,
    color: "#64748b",
    align: "right",
  });

  // Build PDF 1.4 objects with exact byte offsets
  const contentStream = ops.join("\n");
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW.toFixed(2)} ${pageH.toFixed(2)}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n",
    `6 0 obj\n<< /Length ${Buffer.byteLength(contentStream, "latin1")} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  const header = "%PDF-1.4\n%\xFF\xFF\xFF\xFF\n";
  const chunks = [Buffer.from(header, "latin1")];
  const offsets = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, "latin1");
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, "latin1"));

  return Buffer.concat(chunks);
};
