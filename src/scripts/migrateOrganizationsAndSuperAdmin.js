import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { env } from "../config/env.js";
import { Organization } from "../models/organization.model.js";
import { User } from "../models/user.model.js";
import { CampaignLead } from "../models/campaignLead.model.js";
import { ContactGroup } from "../models/contactGroup.model.js";
import { EmailTemplate } from "../models/emailTemplate.model.js";
import { EmailCampaign } from "../models/emailCampaign.model.js";
import { ClientFollowUp } from "../models/clientFollowUp.model.js";
import { AuditLog } from "../models/auditLog.model.js";

const run = async () => {
  await connectDatabase();

  const superAdminEmail = env.superAdminEmail;
  const users = await User.find({}).lean();
  let orgsCreated = 0;

  for (const user of users) {
    let organizationId = user.organizationId;

    if (!organizationId) {
      const org = await Organization.create({
        name: user.companyName || user.name || user.email,
        ownerId: user._id,
        isActive: true,
      });
      organizationId = org._id;
      orgsCreated += 1;
    }

    const isSuper = String(user.email || "").trim().toLowerCase() === superAdminEmail;
    const setFields = {
      organizationId,
      isSuperAdmin: isSuper,
    };

    if (isSuper) {
      setFields.role = "admin";
      setFields.approvalStatus = "approved";
      if (!user.approvedAt) setFields.approvedAt = new Date();
    } else if (!user.approvalStatus) {
      setFields.approvalStatus = "approved";
      setFields.approvedAt = new Date();
    }

    await User.updateOne({ _id: user._id }, { $set: setFields });

    const [leadsRes, groupsRes, templatesRes, campaignsRes, followUpsRes, auditsRes] =
      await Promise.all([
        CampaignLead.updateMany(
          { ownerId: user._id, $or: [{ organizationId: null }, { organizationId: { $exists: false } }] },
          { $set: { organizationId } },
        ),
        ContactGroup.updateMany(
          { ownerId: user._id, $or: [{ organizationId: null }, { organizationId: { $exists: false } }] },
          { $set: { organizationId } },
        ),
        EmailTemplate.updateMany(
          { ownerId: user._id, $or: [{ organizationId: null }, { organizationId: { $exists: false } }] },
          { $set: { organizationId } },
        ),
        EmailCampaign.updateMany(
          { ownerId: user._id, $or: [{ organizationId: null }, { organizationId: { $exists: false } }] },
          { $set: { organizationId } },
        ),
        ClientFollowUp.updateMany(
          { user: user._id, $or: [{ organizationId: null }, { organizationId: { $exists: false } }] },
          { $set: { organizationId } },
        ),
        AuditLog.updateMany(
          { user: user._id, $or: [{ organizationId: null }, { organizationId: { $exists: false } }] },
          { $set: { organizationId } },
        ),
      ]);

    const updatedDocs =
      leadsRes.modifiedCount
      + groupsRes.modifiedCount
      + templatesRes.modifiedCount
      + campaignsRes.modifiedCount
      + followUpsRes.modifiedCount
      + auditsRes.modifiedCount;

    console.log(
      `✅ ${user.email} -> org=${organizationId} isSuperAdmin=${isSuper} backfilledDocs=${updatedDocs}`,
    );
  }

  console.log(`✅ Migration complete: users=${users.length}, newOrganizations=${orgsCreated}`);
  await mongoose.disconnect();
};

run().catch((error) => {
  console.error("❌ Migration failed:", error.message);
  process.exit(1);
});
