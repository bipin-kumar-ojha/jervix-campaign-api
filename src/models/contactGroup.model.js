import mongoose from "mongoose";

const contactGroupSchema = new mongoose.Schema(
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
      required: true,
      trim: true,
      maxlength: 100,
    },

    normalizedName: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      default() {
        return typeof this.name === "string" ? this.name.trim().toLowerCase() : "";
      },
    },

    description: {
      type: String,
      trim: true,
      default: "",
      maxlength: 300,
    },
  },
  {
    timestamps: true,
  },
);

contactGroupSchema.pre("validate", function () {
  if (typeof this.name === "string") {
    this.normalizedName = this.name.trim().toLowerCase();
  }
});

contactGroupSchema.index({ ownerId: 1, normalizedName: 1 }, { unique: true });
contactGroupSchema.index({ ownerId: 1, createdAt: -1 });
contactGroupSchema.index(
  { organizationId: 1, normalizedName: 1 },
  {
    unique: true,
    partialFilterExpression: { organizationId: { $type: "objectId" } },
  },
);
contactGroupSchema.index({ organizationId: 1, createdAt: -1 });

export const ContactGroup = mongoose.model("ContactGroup", contactGroupSchema);
export default ContactGroup;
