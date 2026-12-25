import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { User } from "../models/user.model.js";
import { Organization } from "../models/organization.model.js";
import { CampaignLead } from "../models/campaignLead.model.js";
import { ContactGroup } from "../models/contactGroup.model.js";
import { ClientFollowUp } from "../models/clientFollowUp.model.js";
import { EmailTemplate } from "../models/emailTemplate.model.js";
import { EmailCampaign } from "../models/emailCampaign.model.js";
import { AuditLog } from "../models/auditLog.model.js";
import { ActivityLog } from "../models/activityLog.model.js";
import { Payment } from "../models/payment.model.js";
import { PaymentEvent } from "../models/paymentEvent.model.js";

const models = [Organization, User, CampaignLead, ContactGroup, ClientFollowUp, EmailTemplate, EmailCampaign, AuditLog, ActivityLog, Payment, PaymentEvent];

const run = async () => {
  await connectDatabase();

  for (const model of models) {
    await model.createIndexes();
    console.log(`✅ Indexes ensured for ${model.modelName} (${model.collection.name})`);
  }

  await mongoose.disconnect();
  console.log("✅ All campaign API indexes created");
};

run().catch((error) => {
  console.error("❌ Failed to create indexes:", error.message);
  process.exit(1);
});
