import mongoose from "mongoose";

export const CAMPAIGN_STATUSES = ["Draft", "Sending", "Completed"];
export const CAMPAIGN_RECIPIENT_STATUSES = ["Sent", "Failed", "Queued", "Skipped"];

const campaignRecipientSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      trim: true,
      default: "",
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      required: true,
    },
    businessName: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: CAMPAIGN_RECIPIENT_STATUSES,
      default: "Queued",
    },
    detail: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { _id: false },
);

const emailCampaignSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },

    campaignTitle: {
      type: String,
      required: true,
      trim: true,
    },

    senderName: {
      type: String,
      default: "Jervix Technologies",
      trim: true,
    },

    senderEmail: {
      type: String,
      default: "info@jervix.com",
      lowercase: true,
      trim: true,
    },

    subject: {
      type: String,
      required: true,
      trim: true,
    },

    htmlContent: {
      type: String,
      required: true,
    },

    total: {
      type: Number,
      default: 0,
    },

    sent: {
      type: Number,
      default: 0,
    },

    failed: {
      type: Number,
      default: 0,
    },

    skipped: {
      type: Number,
      default: 0,
    },

    status: {
      type: String,
      enum: CAMPAIGN_STATUSES,
      default: "Sending",
    },

    recipients: {
      type: [campaignRecipientSchema],
      default: [],
    },

    sentAt: {
      type: Date,
      default: Date.now,
    },

    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

emailCampaignSchema.index({ ownerId: 1, createdAt: -1 });
emailCampaignSchema.index({ createdAt: -1 });

export const EmailCampaign = mongoose.model("EmailCampaign", emailCampaignSchema);
export default EmailCampaign;
