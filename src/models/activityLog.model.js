import mongoose from "mongoose";

export const ACTIVITY_LOG_STATUSES = ["success", "failure", "blocked"];
export const ACTIVITY_LOG_CATEGORIES = [
  "auth",
  "admin",
  "campaign",
  "lead",
  "group",
  "template",
  "follow_up",
  "payment",
  "webhook",
  "system",
];

const activityLogSchema = new mongoose.Schema(
  {
    user: {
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

    userEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: "",
      index: true,
    },

    userName: {
      type: String,
      trim: true,
      default: "",
    },

    userRole: {
      type: String,
      trim: true,
      default: "",
    },

    isSuperAdmin: {
      type: Boolean,
      default: false,
    },

    action: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },

    category: {
      type: String,
      enum: ACTIVITY_LOG_CATEGORIES,
      default: "system",
      index: true,
    },

    status: {
      type: String,
      enum: ACTIVITY_LOG_STATUSES,
      default: "success",
      index: true,
    },

    resource: {
      type: String,
      trim: true,
      default: "",
    },

    resourceId: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },

    description: {
      type: String,
      trim: true,
      default: "",
    },

    method: {
      type: String,
      trim: true,
      default: "",
    },

    path: {
      type: String,
      trim: true,
      default: "",
    },

    statusCode: {
      type: Number,
      default: null,
    },

    requestId: {
      type: String,
      trim: true,
      default: "",
    },

    metadata: {
      type: Object,
      default: null,
    },

    ip: {
      type: String,
      trim: true,
      default: "",
    },

    userAgent: {
      type: String,
      trim: true,
      default: "",
    },
  },
  {
    timestamps: true,
    collection: "campaign_activity_logs",
  },
);

activityLogSchema.index({ createdAt: -1 });
activityLogSchema.index({ category: 1, createdAt: -1 });
activityLogSchema.index({ status: 1, createdAt: -1 });
activityLogSchema.index({ action: 1, createdAt: -1 });
activityLogSchema.index({ organizationId: 1, createdAt: -1 });
activityLogSchema.index({ user: 1, createdAt: -1 });

export const ActivityLog = mongoose.model("ActivityLog", activityLogSchema);
export default ActivityLog;
