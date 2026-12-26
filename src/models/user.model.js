import mongoose from "mongoose";
import bcrypt from "bcrypt";
import { ApiError } from "../utils/ApiError.js";
import {
  GSTIN_REGEX,
  PINCODE_REGEX,
  isValidStateCode,
} from "../utils/billing.util.js";

const SALT_ROUNDS = 12;

export const APPROVAL_STATUSES = ["pending", "approved", "rejected"];
export const SUBSCRIPTION_STATUSES = ["none", "pending", "active", "expired", "cancelled"];
export const PLAN_TIERS = ["none", "pro_499"];

const PROTECTED_SUPERADMIN_FIELDS = new Set([
  "name",
  "email",
  "companyName",
  "role",
  "organizationId",
  "isSuperAdmin",
  "approvalStatus",
  "approvedAt",
  "approvedBy",
  "isActive",
  "isDeleted",
  "password",
  "defaultSenderName",
  "defaultSenderEmail",
]);

const getSuperAdminEmail = () =>
  String(process.env.SUPER_ADMIN_EMAIL || "info@jervix.com").trim().toLowerCase();

export const isProtectedSuperAdmin = (user) => {
  if (!user) return false;
  return (
    user.isSuperAdmin === true
    || String(user.email || "").trim().toLowerCase() === getSuperAdminEmail()
  );
};

const extractUpdatedFieldNames = (update = {}) => {
  const fields = new Set();
  if (!update || typeof update !== "object") return fields;

  for (const [key, value] of Object.entries(update)) {
    if (key.startsWith("$")) {
      if (value && typeof value === "object") {
        for (const subKey of Object.keys(value)) {
          fields.add(subKey.split(".")[0]);
        }
      }
    } else {
      fields.add(key.split(".")[0]);
    }
  }
  return fields;
};

const queryMatchesSuperAdmin = async (query) => {
  const filter = query.getFilter?.() || {};
  const superAdminEmail = getSuperAdminEmail();

  if (filter.isSuperAdmin === true) return true;
  if (String(filter.email || "").trim().toLowerCase() === superAdminEmail) return true;

  if (mongoose.connection.readyState === 1 && query.model?.collection) {
    const existing = await query.model.collection.findOne(
      {
        $and: [
          filter,
          { $or: [{ isSuperAdmin: true }, { email: superAdminEmail }] },
        ],
      },
      { projection: { _id: 1, isSuperAdmin: 1, email: 1 } },
    );
    return Boolean(existing);
  }

  return false;
};

const sessionSchema = new mongoose.Schema(
  {
    token: {
      type: String,
      required: true,
      select: false,
    },
    ip: {
      type: String,
      default: "",
    },
    userAgent: {
      type: String,
      default: "",
    },
    rememberMe: {
      type: Boolean,
      default: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: true },
);




const billingAddressSchema = new mongoose.Schema(
  {
    line1: {
      type: String,
      trim: true,
      maxlength: 250,
      default: "",
    },
    city: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    state: {
      type: String,
      trim: true,
      maxlength: 100,
      default: "",
    },
    stateCode: {
      type: String,
      trim: true,
      maxlength: 2,
      default: "",
      validate: {
        validator: (v) => !v || isValidStateCode(v),
        message: "Invalid GST state code (e.g., 07 for Delhi, 10 for Bihar).",
      },
    },
    pincode: {
      type: String,
      trim: true,
      maxlength: 6,
      default: "",
      validate: {
        validator: (v) => !v || PINCODE_REGEX.test(v),
        message: "Pincode must be a valid 6-digit Indian pincode.",
      },
    },
  },
  { _id: false },
);

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 150,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },

    password: {
      type: String,
      required: true,
      select: false,
    },

    companyName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },

    role: {
      type: String,
      enum: ["owner", "admin"],
      default: "owner",
    },

    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Organization",
      default: null,
      index: true,
    },

    isSuperAdmin: {
      type: Boolean,
      default: false,
    },

    approvalStatus: {
      type: String,
      enum: APPROVAL_STATUSES,
      default: "pending",
      index: true,
    },

    approvedAt: {
      type: Date,
      default: null,
    },

    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    defaultSenderName: {
      type: String,
      trim: true,
      default: "",
    },

    defaultSenderEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: "",
    },
    plan: {
      type: String,
      enum: PLAN_TIERS,
      default: "none",
      index: true,
    },

    subscriptionStatus: {
      type: String,
      enum: SUBSCRIPTION_STATUSES,
      default: "none",
      index: true,
    },

    planStartedAt: {
      type: Date,
      default: null,
    },

    planValidTill: {
      type: Date,
      default: null,
      index: true,
    },

    razorpayCustomerId: {
      type: String,
      default: null,
    },

    razorpayOrderId: {
      type: String,
      default: null,
    },

    razorpayPaymentId: {
      type: String,
      default: null,
    },

    billingAddress: {
      type: billingAddressSchema,
      default: () => ({
        line1: "",
        city: "",
        state: "",
        stateCode: "",
        pincode: "",
      }),
    },

    customerGstin: {
      type: String,
      uppercase: true,
      trim: true,
      maxlength: 15,
      default: "",
      validate: {
        validator: (v) => !v || GSTIN_REGEX.test(v),
        message: "customerGstin must be a valid 15-character GSTIN.",
      },
    },
    isActive: {
      type: Boolean,
      default: true,
    },

    isDeleted: {
      type: Boolean,
      default: false,
    },

    tokenVersion: {
      type: Number,
      default: 0,
    },

    sessions: {
      type: [sessionSchema],
      default: [],
    },

    lastLoginAt: {
      type: Date,
      default: null,
    },

    loginAttempts: {
      type: Number,
      default: 0,
    },

    lockUntil: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    collection: "campaign_users",
  },
);

userSchema.pre("save", async function () {
  if (!this.isNew && isProtectedSuperAdmin(this)) {
    const modifiedProtected = this.modifiedPaths().some((p) =>
      PROTECTED_SUPERADMIN_FIELDS.has(p.split(".")[0]),
    );
    if (modifiedProtected) {
      throw new ApiError(403, "Superadmin account cannot be updated.");
    }
  }

  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, SALT_ROUNDS);
});

userSchema.pre(["deleteOne", "deleteMany", "findOneAndDelete"], { query: true, document: false }, async function () {
  if (await queryMatchesSuperAdmin(this)) {
    throw new ApiError(403, "Superadmin account cannot be deleted.");
  }
});

userSchema.pre("deleteOne", { document: true, query: false }, async function () {
  if (isProtectedSuperAdmin(this)) {
    throw new ApiError(403, "Superadmin account cannot be deleted.");
  }
});

userSchema.pre(["findOneAndUpdate", "updateOne", "updateMany"], async function () {
  const touchedFields = extractUpdatedFieldNames(this.getUpdate());
  const touchesProtected = [...touchedFields].some((field) =>
    PROTECTED_SUPERADMIN_FIELDS.has(field),
  );
  if (!touchesProtected) return;

  if (await queryMatchesSuperAdmin(this)) {
    throw new ApiError(403, "Superadmin account cannot be updated.");
  }
});

userSchema.methods.comparePassword = async function (password) {
  return bcrypt.compare(password, this.password);
};

userSchema.methods.isLocked = function () {
  return Boolean(this.lockUntil && this.lockUntil > Date.now());
};

userSchema.methods.incrementLoginAttempts = async function () {
  if (this.lockUntil && this.lockUntil < Date.now()) {
    this.loginAttempts = 1;
    this.lockUntil = null;
    return this.save();
  }

  this.loginAttempts += 1;

  if (this.loginAttempts >= 5) {
    this.lockUntil = new Date(Date.now() + 15 * 60 * 1000);
  }

  return this.save();
};

userSchema.set("toJSON", {
  transform: (doc, ret) => {
    delete ret.password;
    delete ret.sessions;
    return ret;
  },
});

userSchema.index({ isActive: 1, isDeleted: 1, createdAt: -1 });
userSchema.index({ approvalStatus: 1, createdAt: -1 });
userSchema.index(
  { isSuperAdmin: 1 },
  {
    unique: true,
    partialFilterExpression: { isSuperAdmin: true },
  },
);

export const User = mongoose.model("User", userSchema);
export default User;
