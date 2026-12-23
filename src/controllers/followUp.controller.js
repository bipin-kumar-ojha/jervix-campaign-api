import mongoose from "mongoose";
import ClientFollowUp, {
  FOLLOW_UP_CHANNELS,
  FOLLOW_UP_OUTCOMES,
} from "../models/clientFollowUp.model.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { logAudit } from "../services/audit.service.js";
import {
  buildTenantFilter,
  tenantCreateFields,
} from "../utils/tenantScope.util.js";

const trimString = (value) => (typeof value === "string" ? value.trim() : "");
const getTodayISO = () => new Date().toISOString().slice(0, 10);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const serializeLog = (log) => ({
  id: log?._id ? String(log._id) : log?.id ? String(log.id) : "",
  ...(log?._id ? { _id: log._id } : {}),
  date: log?.date || null,
  note: trimString(log?.note),
  ...(log?.channel ? { channel: log.channel } : {}),
  ...(log?.outcome ? { outcome: log.outcome } : {}),
  ...(log?.nextFollowUpDate ? { nextFollowUpDate: trimString(log.nextFollowUpDate) } : {}),
  ...(log?.addedBy ? { addedBy: trimString(log.addedBy) } : {}),
});

const serializeFollowUp = (doc) => ({
  id: String(doc._id),
  _id: doc._id,
  user: doc.user,
  organizationId: doc.organizationId ? String(doc.organizationId) : null,
  businessName: trimString(doc.businessName),
  contactPerson: trimString(doc.contactPerson),
  channel: doc.channel || "Phone Call",
  socialLink: trimString(doc.socialLink),
  phone: trimString(doc.phone),
  email: trimString(doc.email).toLowerCase(),
  location: trimString(doc.location),
  category: trimString(doc.category),
  website: trimString(doc.website),
  visitDate: trimString(doc.visitDate),
  visitedBy: trimString(doc.visitedBy),
  outcome: doc.outcome || "Follow-Up Needed",
  remarks: trimString(doc.remarks),
  followUpDate: trimString(doc.followUpDate),
  followUpNote: trimString(doc.followUpNote),
  followUpCompleted: Boolean(doc.followUpCompleted),
  movedToContacts: Boolean(doc.movedToContacts),
  movedAt: doc.movedAt || null,
  movedLeadId: trimString(doc.movedLeadId),
  logs: Array.isArray(doc.logs) ? doc.logs.map(serializeLog) : [],
  createdAt: doc.createdAt || null,
  updatedAt: doc.updatedAt || null,
});

const sanitizeLogInput = (entry) => {
  const note = trimString(entry?.note);
  if (!note) return null;

  const log = {
    date: entry?.date ? new Date(entry.date) : new Date(),
    note,
    nextFollowUpDate: trimString(entry?.nextFollowUpDate),
    addedBy: trimString(entry?.addedBy),
  };

  if (Number.isNaN(log.date.getTime())) {
    log.date = new Date();
  }
  if (entry?._id && mongoose.Types.ObjectId.isValid(entry._id)) {
    log._id = entry._id;
  } else if (entry?.id && mongoose.Types.ObjectId.isValid(entry.id)) {
    log._id = entry.id;
  }
  if (entry?.channel && FOLLOW_UP_CHANNELS.includes(entry.channel)) {
    log.channel = entry.channel;
  }
  if (entry?.outcome && FOLLOW_UP_OUTCOMES.includes(entry.outcome)) {
    log.outcome = entry.outcome;
  }

  return log;
};

export const getFollowUps = asyncHandler(async (req, res) => {
  const records = await ClientFollowUp.find(buildTenantFilter(req.user, "user"))
    .sort({ visitDate: -1, createdAt: -1 })
    .lean();

  res.status(200).json({
    success: true,
    data: records.map(serializeFollowUp),
  });
});

export const createFollowUp = asyncHandler(async (req, res) => {
  const businessName = trimString(req.body.businessName);
  const contactPerson = trimString(req.body.contactPerson);
  const remarks = trimString(req.body.remarks);

  if (!businessName || !contactPerson || !remarks) {
    throw new ApiError(400, "businessName, contactPerson, and remarks are required");
  }

  const channel = req.body.channel || "Phone Call";
  const outcome = req.body.outcome || "Follow-Up Needed";
  const visitDate = trimString(req.body.visitDate) || getTodayISO();
  const visitedBy = trimString(req.body.visitedBy);
  const followUpDate = trimString(req.body.followUpDate);

  const initialLog = {
    date: new Date(),
    note: remarks,
    channel,
    outcome,
    ...(followUpDate ? { nextFollowUpDate: followUpDate } : {}),
    ...(visitedBy ? { addedBy: visitedBy } : {}),
  };

  const created = await ClientFollowUp.create({
    user: req.user._id,
    ...tenantCreateFields(req.user),
    businessName,
    contactPerson,
    channel,
    socialLink: trimString(req.body.socialLink),
    phone: trimString(req.body.phone),
    email: trimString(req.body.email).toLowerCase(),
    location: trimString(req.body.location),
    category: trimString(req.body.category),
    website: trimString(req.body.website),
    visitDate,
    visitedBy,
    outcome,
    remarks,
    followUpDate,
    followUpNote: trimString(req.body.followUpNote),
    followUpCompleted: Boolean(req.body.followUpCompleted),
    logs: [initialLog],
  });

  await logAudit({
    userId: req.user._id,
    action: "FOLLOW_UP_CREATED",
    category: "follow_up",
    status: "success",
    statusCode: 201,
    resource: "ClientFollowUp",
    resourceId: created._id,
    description: `Created follow-up for "${businessName}" (${channel})`,
    metadata: { businessName, channel, outcome },
    req,
  });

  res.status(201).json({
    success: true,
    data: serializeFollowUp(created),
  });
});

export const updateFollowUp = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid follow-up ID");
  }

  const updates = {};
  const stringFields = [
    "businessName",
    "contactPerson",
    "socialLink",
    "phone",
    "location",
    "category",
    "website",
    "visitDate",
    "visitedBy",
    "remarks",
    "followUpDate",
    "followUpNote",
    "movedLeadId",
  ];

  for (const field of stringFields) {
    if (hasOwn(req.body, field) && req.body[field] !== undefined) {
      updates[field] = trimString(req.body[field]);
    }
  }

  if (hasOwn(req.body, "email") && req.body.email !== undefined) {
    updates.email = trimString(req.body.email).toLowerCase();
  }
  if (hasOwn(req.body, "channel") && req.body.channel !== undefined) {
    updates.channel = req.body.channel;
  }
  if (hasOwn(req.body, "outcome") && req.body.outcome !== undefined) {
    updates.outcome = req.body.outcome;
  }
  if (hasOwn(req.body, "followUpCompleted") && typeof req.body.followUpCompleted === "boolean") {
    updates.followUpCompleted = req.body.followUpCompleted;
  }
  if (hasOwn(req.body, "movedToContacts") && typeof req.body.movedToContacts === "boolean") {
    updates.movedToContacts = req.body.movedToContacts;
  }
  if (hasOwn(req.body, "movedAt") && req.body.movedAt !== undefined) {
    if (!req.body.movedAt) {
      updates.movedAt = null;
    } else {
      const parsedDate = new Date(req.body.movedAt);
      if (Number.isNaN(parsedDate.getTime())) {
        throw new ApiError(400, "Invalid movedAt date");
      }
      updates.movedAt = parsedDate;
    }
  }
  if (hasOwn(req.body, "logs") && Array.isArray(req.body.logs)) {
    updates.logs = req.body.logs.map(sanitizeLogInput).filter(Boolean);
  }

  if (Object.keys(updates).length === 0) {
    throw new ApiError(400, "At least one field to update is required");
  }

  const updated = await ClientFollowUp.findOneAndUpdate(
    { _id: id, ...buildTenantFilter(req.user, "user") },
    { $set: updates },
    { new: true, runValidators: true },
  );

  if (!updated) {
    throw new ApiError(404, "Follow-up record not found");
  }

  await logAudit({
    userId: req.user._id,
    action: "FOLLOW_UP_UPDATED",
    category: "follow_up",
    status: "success",
    statusCode: 200,
    resource: "ClientFollowUp",
    resourceId: updated._id,
    description: `Updated follow-up for "${updated.businessName}"`,
    metadata: { updatedFields: Object.keys(updates) },
    req,
  });

  res.status(200).json({
    success: true,
    data: serializeFollowUp(updated),
  });
});

export const addFollowUpLog = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid follow-up ID");
  }

  const note = trimString(req.body.note);
  if (!note) {
    throw new ApiError(400, "note is required");
  }

  const doc = await ClientFollowUp.findOne({ _id: id, ...buildTenantFilter(req.user, "user") });
  if (!doc) {
    throw new ApiError(404, "Follow-up record not found");
  }

  const channel = trimString(req.body.channel);
  const outcome = trimString(req.body.outcome);
  const addedBy = trimString(req.body.addedBy);
  const hasNextDate = hasOwn(req.body, "nextFollowUpDate") && req.body.nextFollowUpDate !== undefined;
  const nextFollowUpDate = hasNextDate ? trimString(req.body.nextFollowUpDate) : undefined;

  const newLog = {
    date: new Date(),
    note,
    ...(channel ? { channel } : {}),
    ...(outcome ? { outcome } : {}),
    ...(nextFollowUpDate ? { nextFollowUpDate } : {}),
    ...(addedBy ? { addedBy } : {}),
  };

  doc.logs.unshift(newLog);
  doc.channel = channel || doc.channel;
  doc.outcome = outcome || doc.outcome;
  doc.followUpNote = note;

  if (hasNextDate) {
    doc.followUpDate = nextFollowUpDate;
  }

  if (typeof req.body.followUpCompleted === "boolean") {
    doc.followUpCompleted = req.body.followUpCompleted;
  } else if (nextFollowUpDate) {
    doc.followUpCompleted = false;
  }

  await doc.save();

  await logAudit({
    userId: req.user._id,
    action: "FOLLOW_UP_LOG_ADDED",
    category: "follow_up",
    status: "success",
    statusCode: 200,
    resource: "ClientFollowUp",
    resourceId: doc._id,
    description: `Added follow-up log for "${doc.businessName}"`,
    metadata: { channel: doc.channel, outcome: doc.outcome, followUpDate: doc.followUpDate || null },
    req,
  });

  res.status(200).json({
    success: true,
    data: serializeFollowUp(doc),
  });
});

export const deleteFollowUp = asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!mongoose.Types.ObjectId.isValid(id)) {
    throw new ApiError(400, "Invalid follow-up ID");
  }

  const deleted = await ClientFollowUp.findOneAndDelete({
    _id: id,
    ...buildTenantFilter(req.user, "user"),
  });

  if (!deleted) {
    throw new ApiError(404, "Follow-up record not found");
  }

  await logAudit({
    userId: req.user._id,
    action: "FOLLOW_UP_DELETED",
    category: "follow_up",
    status: "success",
    statusCode: 200,
    resource: "ClientFollowUp",
    resourceId: deleted._id,
    description: `Deleted follow-up for "${deleted.businessName || id}"`,
    req,
  });

  res.status(200).json({
    success: true,
    message: "Follow-up record deleted",
  });
});
