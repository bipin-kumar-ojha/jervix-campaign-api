import mongoose from "mongoose";

export const FOLLOW_UP_CHANNELS = [
  "Phone Call",
  "WhatsApp",
  "Email",
  "Instagram",
  "LinkedIn",
  "In-Person Visit",
  "Other",
];

export const FOLLOW_UP_OUTCOMES = [
  "Interested",
  "Follow-Up Needed",
  "Proposal Sent",
  "Converted",
  "Not Interested",
];

const followUpLogSchema = new mongoose.Schema(
  {
    date: {
      type: Date,
      default: Date.now,
    },
    note: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    channel: {
      type: String,
      enum: FOLLOW_UP_CHANNELS,
      required: false,
    },
    outcome: {
      type: String,
      enum: FOLLOW_UP_OUTCOMES,
      required: false,
    },
    nextFollowUpDate: {
      type: String,
      trim: true,
      default: "",
    },
    addedBy: {
      type: String,
      trim: true,
      default: "",
      maxlength: 150,
    },
  },
  { _id: true },
);

const clientFollowUpSchema = new mongoose.Schema(
  {
    user: {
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

    businessName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 200,
    },

    contactPerson: {
      type: String,
      required: true,
      trim: true,
      maxlength: 150,
    },

    channel: {
      type: String,
      enum: FOLLOW_UP_CHANNELS,
      default: "Phone Call",
    },

    socialLink: {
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

    email: {
      type: String,
      lowercase: true,
      trim: true,
      default: "",
      maxlength: 254,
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

    website: {
      type: String,
      trim: true,
      default: "",
      maxlength: 500,
    },

    visitDate: {
      type: String,
      required: true,
      trim: true,
    },

    visitedBy: {
      type: String,
      trim: true,
      default: "",
      maxlength: 150,
    },

    outcome: {
      type: String,
      enum: FOLLOW_UP_OUTCOMES,
      default: "Follow-Up Needed",
    },

    remarks: {
      type: String,
      required: true,
      trim: true,
      maxlength: 5000,
    },

    followUpDate: {
      type: String,
      trim: true,
      default: "",
    },

    followUpNote: {
      type: String,
      trim: true,
      default: "",
      maxlength: 2000,
    },

    followUpCompleted: {
      type: Boolean,
      default: false,
    },

    movedToContacts: {
      type: Boolean,
      default: false,
    },

    movedAt: {
      type: Date,
      default: null,
    },

    movedLeadId: {
      type: String,
      trim: true,
      default: "",
    },

    logs: {
      type: [followUpLogSchema],
      default: [],
    },
  },
  {
    timestamps: true,
    collection: "client_follow_ups",
  },
);

clientFollowUpSchema.index({ user: 1, visitDate: -1 });
clientFollowUpSchema.index({ user: 1, followUpDate: 1 });
clientFollowUpSchema.index({ organizationId: 1, visitDate: -1 });
clientFollowUpSchema.index({ organizationId: 1, followUpDate: 1 });

export const ClientFollowUp = mongoose.model("ClientFollowUp", clientFollowUpSchema);
export default ClientFollowUp;
