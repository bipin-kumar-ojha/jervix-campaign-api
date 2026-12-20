import mongoose from "mongoose";

// Read-only view schema matching jervixOne_api's `partners` collection.
// Only queried when INCLUDE_LEGACY_LEADS=true for the configured admin account.
const partnerSchema = new mongoose.Schema(
  {
    companyName: { type: String, trim: true },
    contactName: { type: String, trim: true },
    businessEmail: { type: String, lowercase: true, trim: true, index: true },
    source: { type: String, trim: true },
    status: { type: String, trim: true },
  },
  {
    timestamps: true,
    collection: "partners",
  },
);

export const Partner = mongoose.model("Partner", partnerSchema);
export default Partner;
