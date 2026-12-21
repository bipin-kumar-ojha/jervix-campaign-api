import { env } from "../config/env.js";

const escapeHtml = (value = "") =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

export const newRegistrationAdminTemplate = ({ name, email, companyName, createdAt }) => {
  const safeName = escapeHtml(name);
  const safeEmail = escapeHtml(email);
  const safeCompany = escapeHtml(companyName);
  const safeDate = escapeHtml(createdAt || new Date().toISOString());

  return `
<div style="margin:0;padding:24px;background:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#0a2540;padding:20px 24px;color:#ffffff;">
        <h2 style="margin:0;font-size:18px;">New JervixMail Registration Pending Approval</h2>
      </td>
    </tr>
    <tr>
      <td style="padding:24px;font-size:14px;line-height:1.65;">
        <p style="margin:0 0 14px;">A new user has registered and is awaiting manual admin approval:</p>
        <table width="100%" cellpadding="6" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:14px;">
          <tr><td style="color:#64748b;width:130px;"><strong>Name</strong></td><td>${safeName}</td></tr>
          <tr><td style="color:#64748b;"><strong>Email</strong></td><td>${safeEmail}</td></tr>
          <tr><td style="color:#64748b;"><strong>Company</strong></td><td>${safeCompany}</td></tr>
          <tr><td style="color:#64748b;"><strong>Status</strong></td><td>Pending Review</td></tr>
          <tr><td style="color:#64748b;"><strong>Submitted</strong></td><td>${safeDate}</td></tr>
        </table>
      </td>
    </tr>
  </table>
</div>
  `.trim();
};

export const accountApprovedTemplate = ({ name, companyName }) => {
  const safeName = escapeHtml(name || "there");
  const safeCompany = escapeHtml(companyName || "your workspace");
  const loginUrl = `${env.frontendOrigin}/login`;

  return `
<div style="margin:0;padding:24px;background:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <tr>
      <td style="background:#0a2540;padding:22px 28px;color:#ffffff;">
        <h2 style="margin:0;font-size:20px;">Your JervixMail Workspace Is Approved</h2>
      </td>
    </tr>
    <tr>
      <td style="padding:26px 28px;font-size:15px;line-height:1.65;">
        <p style="margin:0 0 14px;">Hi ${safeName},</p>
        <p style="margin:0 0 18px;">
          Good news! Your registration for <strong>${safeCompany}</strong> has been approved. You can now sign in and start managing your email campaigns, contacts, and follow-ups.
        </p>
        <p style="margin:24px 0;">
          <a href="${escapeHtml(loginUrl)}" style="display:inline-block;padding:12px 24px;background:#0d8a78;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:14px;">
            Log In to JervixMail
          </a>
        </p>
        <p style="margin:0;font-size:13px;color:#64748b;">
          If the button does not work, open: ${escapeHtml(loginUrl)}
        </p>
      </td>
    </tr>
  </table>
</div>
  `.trim();
};
