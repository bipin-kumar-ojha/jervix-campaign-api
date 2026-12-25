import mongoose from "mongoose";

const campaignLeadSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
      index: true,
    },

    name: {
      type: String,
      trim: true,
      default: "",
    },

    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
    },

    businessName: {
      type: String,
      trim: true,
      default: "",
    },

    source: {
      type: String,
      trim: true,
      default: "Manual Entry",
    },

    groups: {
      type: [String],
      default: [],
    },

    website: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },

    phone: {
      type: String,
      trim: true,
      default: "",
      maxlength: 40,
    },

    location: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },

    category: {
      type: String,
      trim: true,
      default: "",
      maxlength: 120,
    },

    unsubscribed: {
      type: Boolean,
      default: false,
      index: true,
    },

    unsubscribedAt: {
      type: Date,
      default: null,
    },

    unsubscribeReason: {
      type: String,
      trim: true,
      default: "",
    },

    bounced: {
      type: Boolean,
      default: false,
      index: true,
    },

    bouncedAt: {
      type: Date,
      default: null,
    },

    bounceReason: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },

    bounceStatus: {
      type: String,
      trim: true,
      default: "",
      maxlength: 60,
    },

    emailStatus: {
      type: String,
      trim: true,
      default: "active",
      maxlength: 40,
    },

    isRoleAddress: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  },
);

campaignLeadSchema.index({ ownerId: 1, email: 1 }, { unique: true });
campaignLeadSchema.index({ ownerId: 1, createdAt: -1 });
campaignLeadSchema.index({ ownerId: 1, groups: 1 });
campaignLeadSchema.index(
  { organizationId: 1, email: 1 },
  {
    unique: true,
    partialFilterExpression: { organizationId: { $type: "objectId" } },
  },
);
campaignLeadSchema.index({ organizationId: 1, createdAt: -1 });
campaignLeadSchema.index({ organizationId: 1, groups: 1 });

export const CampaignLead = mongoose.model("CampaignLead", campaignLeadSchema);
export default CampaignLead;
