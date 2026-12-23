import mongoose from "mongoose";

export const CAMPAIGN_STATUSES = ["Draft", "Sending", "Completed"];
export const CAMPAIGN_RECIPIENT_STATUSES = [
  "Queued",
  "Skipped",
  "Sent",
  "Deferred",
  "Delivered",
  "Opened",
  "Clicked",
  "Bounced",
  "Blocked",
  "Failed",
  "Spam",
  "Unsubscribed",
];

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
    messageId: {
      type: String,
      trim: true,
      default: "",
    },
    brevoEvent: {
      type: String,
      trim: true,
      default: "",
    },
    lastEventAt: {
      type: Date,
      default: null,
    },
    deliveredAt: {
      type: Date,
      default: null,
    },
    openedAt: {
      type: Date,
      default: null,
    },
    clickedAt: {
      type: Date,
      default: null,
    },
    bouncedAt: {
      type: Date,
      default: null,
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

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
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

    delivered: {
      type: Number,
      default: 0,
    },

    opened: {
      type: Number,
      default: 0,
    },

    clicked: {
      type: Number,
      default: 0,
    },

    bounced: {
      type: Number,
      default: 0,
    },

    blocked: {
      type: Number,
      default: 0,
    },

    deferred: {
      type: Number,
      default: 0,
    },

    spam: {
      type: Number,
      default: 0,
    },

    unsubscribed: {
      type: Number,
      default: 0,
    },

    lastSyncedAt: {
      type: Date,
      default: null,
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
emailCampaignSchema.index({ organizationId: 1, createdAt: -1 });
emailCampaignSchema.index({ createdAt: -1 });
emailCampaignSchema.index({ "recipients.messageId": 1 }, { sparse: true });

export const EmailCampaign = mongoose.model("EmailCampaign", emailCampaignSchema);
export default EmailCampaign;
