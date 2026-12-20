import mongoose from "mongoose";

// Read-only view schema matching jervixOne_api's `websiteleads` collection.
// Only queried when INCLUDE_LEGACY_LEADS=true for the configured admin account.
const websiteLeadSchema = new mongoose.Schema(
  {
    organizationName: { type: String, trim: true },
    name: { type: String, trim: true },
    email: { type: String, lowercase: true, trim: true, index: true },
    leadType: { type: String, trim: true },
    source: { type: String, trim: true },
    phone: { type: String, trim: true },
    serviceInterest: { type: String, trim: true },
    projectBrief: { type: String, trim: true },
    employeeSize: { type: String, trim: true },
    status: {
      type: String,
      enum: ["new", "contacted", "converted", "closed"],
      default: "new",
    },
  },
  {
    timestamps: true,
    collection: "websiteleads",
  },
);

export const WebsiteLead = mongoose.model("WebsiteLead", websiteLeadSchema);
export default WebsiteLead;
