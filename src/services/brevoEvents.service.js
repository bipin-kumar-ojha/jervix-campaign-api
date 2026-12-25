import mongoose from "mongoose";
import { EmailCampaign } from "../models/emailCampaign.model.js";
import { CampaignLead } from "../models/campaignLead.model.js";
import { fetchBrevoEvents } from "./mail.service.js";

const PERMANENT_BOUNCE_REASON_REGEX =
  /unable to find mx|no mx|domain.*does not exist|host.*not found|user.*does not exist|mailbox.*unavailable|recipient.*not found|invalid.*domain|access denied/i;

export const isPermanentBounceRecipient = (recipient) => {
  if (!recipient || recipient.status !== "Bounced") return false;
  const rawEvent = String(recipient.brevoEvent || "").toLowerCase().replace(/[\s_-]+/g, "");
  if (rawEvent === "hardbounce" || rawEvent === "hardbounces") return true;
  const detail = String(recipient.detail || "").trim();
  if (/^hard\s*bounce/i.test(detail)) return true;
  return PERMANENT_BOUNCE_REASON_REGEX.test(detail);
};

export const syncBouncedLeadsFromRecipients = async (campaign, recipients = []) => {
  const canPersist =
    mongoose.connection.readyState === 1
    || CampaignLead.findOneAndUpdate !== mongoose.Model.findOneAndUpdate;
  if (!canPersist || !campaign) return 0;

  const ownerId = campaign.ownerId || null;
  const organizationId = campaign.organizationId || null;
  if (!ownerId && !organizationId) return 0;

  const seen = new Set();
  const permanentBounces = [];
  for (const r of recipients) {
    const email = String(r?.email || "").trim().toLowerCase();
    if (!email || seen.has(email) || !isPermanentBounceRecipient(r)) continue;
    seen.add(email);
    permanentBounces.push({
      email,
      name: String(r?.name || "").trim(),
      businessName: String(r?.businessName || "").trim(),
      bounceReason: String(r?.detail || "Permanent bounce").trim().slice(0, 500),
      bounceStatus: /mx/i.test(String(r?.detail || ""))
        ? "No MX"
        : "Bounced",
      bouncedAt: r?.bouncedAt ? new Date(r.bouncedAt) : r?.lastEventAt ? new Date(r.lastEventAt) : new Date(),
    });
  }

  let synced = 0;
  for (const entry of permanentBounces) {
    const matchFilter = organizationId
      ? { organizationId, email: entry.email }
      : { ownerId, email: entry.email };
    try {
      await CampaignLead.findOneAndUpdate(
        matchFilter,
        {
          $set: {
            bounced: true,
            emailStatus: "bounced",
            bounceStatus: entry.bounceStatus,
            bounceReason: entry.bounceReason,
            bouncedAt: Number.isNaN(entry.bouncedAt.getTime()) ? new Date() : entry.bouncedAt,
          },
          $setOnInsert: {
            ...(ownerId ? { ownerId } : {}),
            ...(organizationId ? { organizationId } : {}),
            email: entry.email,
            name: entry.name,
            businessName: entry.businessName,
            source: "Bounce Sync",
          },
        },
        { upsert: true },
      );
      synced += 1;
    } catch {
      // Best-effort bounce suppression sync; never fail campaign history reads
    }
  }

  return synced;
};

const EVENT_STATUS_MAP = {
  request: { status: "Sent", label: "Sent", rank: 1 },
  requests: { status: "Sent", label: "Sent", rank: 1 },
  sent: { status: "Sent", label: "Sent", rank: 1 },
  deferred: { status: "Deferred", label: "Deferred", rank: 2 },
  delivered: { status: "Delivered", label: "Delivered", rank: 3 },
  loadedbyproxy: { status: "Delivered", label: "Delivered (loaded by proxy)", rank: 3 },
  loaded_by_proxy: { status: "Delivered", label: "Delivered (loaded by proxy)", rank: 3 },
  opened: { status: "Opened", label: "Opened", rank: 4 },
  firstopening: { status: "Opened", label: "First opening", rank: 4 },
  first_opening: { status: "Opened", label: "First opening", rank: 4 },
  uniqueopened: { status: "Opened", label: "First opening", rank: 4 },
  unique_opened: { status: "Opened", label: "First opening", rank: 4 },
  click: { status: "Clicked", label: "Clicked", rank: 5 },
  clicked: { status: "Clicked", label: "Clicked", rank: 5 },
  clicks: { status: "Clicked", label: "Clicked", rank: 5 },
  softbounce: { status: "Bounced", label: "Soft bounce", rank: 6 },
  softbounces: { status: "Bounced", label: "Soft bounce", rank: 6 },
  soft_bounce: { status: "Bounced", label: "Soft bounce", rank: 6 },
  hardbounce: { status: "Bounced", label: "Hard bounce", rank: 6 },
  hardbounces: { status: "Bounced", label: "Hard bounce", rank: 6 },
  hard_bounce: { status: "Bounced", label: "Hard bounce", rank: 6 },
  blocked: { status: "Blocked", label: "Blocked", rank: 6 },
  invalid: { status: "Failed", label: "Invalid email", rank: 6 },
  invalidemail: { status: "Failed", label: "Invalid email", rank: 6 },
  invalid_email: { status: "Failed", label: "Invalid email", rank: 6 },
  error: { status: "Failed", label: "Delivery error", rank: 6 },
  spam: { status: "Spam", label: "Marked as spam", rank: 6 },
  complaint: { status: "Spam", label: "Marked as spam", rank: 6 },
  unsubscribed: { status: "Unsubscribed", label: "Unsubscribed", rank: 6 },
  unsubscribe: { status: "Unsubscribed", label: "Unsubscribed", rank: 6 },
};

const STATUS_RANK = {
  Queued: 0,
  Skipped: -1,
  Sent: 1,
  Deferred: 2,
  Delivered: 3,
  Opened: 4,
  Clicked: 5,
  Bounced: 6,
  Blocked: 6,
  Failed: 6,
  Spam: 6,
  Unsubscribed: 6,
};

const normalizeMessageId = (value = "") => String(value || "").trim();
const normalizeEmail = (value = "") => String(value || "").trim().toLowerCase();
const normalizeSubject = (value = "") => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

const mergeSubjectForRecipient = (subject = "", recipient = {}) => {
  const safeName = String(recipient?.name || "").trim() || "Partner";
  const safeBusinessName = String(recipient?.businessName || "").trim() || "Your Business";
  return String(subject)
    .replace(/\{\{\s*name\s*\}\}/gi, () => safeName)
    .replace(/\{\{\s*business_name\s*\}\}/gi, () => safeBusinessName);
};

const formatDateISO = (date) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
};

// Brevo rejects endDate > current date with HTTP 400 ("End date should not be greater than current date")
export const buildSafeBrevoDateRange = (earliestSentAt) => {
  const todayIso = formatDateISO(Date.now());
  const startMs = earliestSentAt ? new Date(earliestSentAt).getTime() : Date.now() - 30 * 24 * 60 * 60 * 1000;
  const startIso = formatDateISO(Number.isNaN(startMs) ? Date.now() - 30 * 24 * 60 * 60 * 1000 : startMs);
  return {
    startDate: startIso > todayIso ? todayIso : startIso,
    endDate: todayIso,
  };
};

export const normalizeBrevoEvent = (raw = {}) => {
  const rawEventName = String(raw.event || "").trim();
  const key = rawEventName.toLowerCase().replace(/[\s-]+/g, "");
  const mapping = EVENT_STATUS_MAP[key];
  if (!mapping) return null;

  const reason = String(raw.reason || "").trim();
  const link = String(raw.link || "").trim();
  const detail = reason
    ? `${mapping.label}: ${reason}`
    : link && mapping.status === "Clicked"
      ? `Clicked (${link})`
      : mapping.label;

  const parsedDate = raw.date
    ? new Date(raw.date)
    : raw.ts_event
      ? new Date(Number(raw.ts_event) * 1000)
      : raw.ts
        ? new Date(Number(raw.ts) * 1000)
        : new Date();

  const eventDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

  return {
    rawEvent: rawEventName,
    status: mapping.status,
    label: mapping.label,
    rank: mapping.rank,
    detail,
    email: normalizeEmail(raw.email),
    messageId: normalizeMessageId(raw.messageId || raw["message-id"]),
    subject: normalizeSubject(raw.subject),
    tag: String(raw.tag || (Array.isArray(raw.tags) ? raw.tags[0] : "") || "").trim(),
    eventDate,
  };
};

export const recalculateCampaignCounters = (recipients = []) => {
  const counts = {
    total: recipients.length,
    sent: 0,
    failed: 0,
    skipped: 0,
    delivered: 0,
    opened: 0,
    clicked: 0,
    bounced: 0,
    blocked: 0,
    deferred: 0,
    spam: 0,
    unsubscribed: 0,
  };

  for (const r of recipients) {
    const status = r?.status || "Queued";
    if (status === "Skipped") {
      counts.skipped += 1;
      continue;
    }

    const isNegativeTerminal =
      status === "Bounced" || status === "Blocked" || status === "Failed" || status === "Spam";

    if (!isNegativeTerminal && (r?.deliveredAt || status === "Delivered" || status === "Opened" || status === "Clicked")) {
      counts.delivered += 1;
    }
    if (!isNegativeTerminal && (r?.openedAt || status === "Opened" || status === "Clicked")) {
      counts.opened += 1;
    }
    if (!isNegativeTerminal && (r?.clickedAt || status === "Clicked")) {
      counts.clicked += 1;
    }

    switch (status) {
      case "Bounced":
        counts.bounced += 1;
        counts.failed += 1;
        break;
      case "Blocked":
        counts.blocked += 1;
        counts.failed += 1;
        break;
      case "Spam":
        counts.spam += 1;
        counts.failed += 1;
        break;
      case "Failed":
        counts.failed += 1;
        break;
      case "Deferred":
        counts.deferred += 1;
        counts.sent += 1;
        break;
      case "Unsubscribed":
        counts.unsubscribed += 1;
        counts.sent += 1;
        break;
      case "Sent":
      case "Delivered":
      case "Opened":
      case "Clicked":
        counts.sent += 1;
        break;
      default:
        break;
    }
  }

  return counts;
};

const applyNormalizedEventToRecipient = (recipient, event) => {
  if (!recipient || recipient.status === "Skipped") return false;

  let changed = false;
  const currentRank = STATUS_RANK[recipient.status] ?? 0;
  const isAlreadyNegative =
    recipient.status === "Bounced"
    || recipient.status === "Blocked"
    || recipient.status === "Failed"
    || recipient.status === "Spam";

  if (!isAlreadyNegative && event.status === "Delivered" && !recipient.deliveredAt) {
    recipient.deliveredAt = event.eventDate;
    changed = true;
  }
  if (!isAlreadyNegative && event.status === "Opened") {
    if (!recipient.deliveredAt) recipient.deliveredAt = event.eventDate;
    if (!recipient.openedAt) {
      recipient.openedAt = event.eventDate;
      changed = true;
    }
  }
  if (!isAlreadyNegative && event.status === "Clicked") {
    if (!recipient.deliveredAt) recipient.deliveredAt = event.eventDate;
    if (!recipient.openedAt) recipient.openedAt = event.eventDate;
    if (!recipient.clickedAt) {
      recipient.clickedAt = event.eventDate;
      changed = true;
    }
  }
  if (event.status === "Bounced" && !recipient.bouncedAt) {
    recipient.bouncedAt = event.eventDate;
    changed = true;
  }
  if (event.messageId && !recipient.messageId) {
    recipient.messageId = event.messageId;
    changed = true;
  }

  const prevEventTime = recipient.lastEventAt ? new Date(recipient.lastEventAt).getTime() : 0;
  const nextEventTime = event.eventDate.getTime();

  // Promote status if higher rank, refresh detail if same rank & newer timestamp,
  // or fix legacy placeholder detail ("Delivered" saved when status was still "Sent").
  const isUpgrade = event.rank > currentRank;
  const isSameRankNewer = event.rank === currentRank && nextEventTime >= prevEventTime;
  const isStalePlaceholderDetail =
    event.rank === currentRank
    && recipient.status === "Sent"
    && recipient.detail === "Delivered"
    && event.detail !== "Delivered";

  if (isUpgrade || isSameRankNewer || isStalePlaceholderDetail) {
    recipient.status = event.status;
    recipient.detail = event.detail;
    recipient.brevoEvent = event.rawEvent;
    recipient.lastEventAt = event.eventDate;
    changed = true;
  } else if (nextEventTime > prevEventTime) {
    recipient.lastEventAt = event.eventDate;
    changed = true;
  }

  return changed;
};

export const applyEventsToCampaign = (campaign, rawEvents = []) => {
  const recipients = (campaign.recipients || []).map((r) =>
    typeof r?.toObject === "function" ? r.toObject() : { ...r },
  );

  const byMessageId = new Map();
  const byEmail = new Map();
  const mergedSubjects = new Map();

  recipients.forEach((recipient, idx) => {
    const mid = normalizeMessageId(recipient.messageId);
    if (mid) byMessageId.set(mid, idx);
    const email = normalizeEmail(recipient.email);
    if (email) byEmail.set(email, idx);
    if (campaign.subject) {
      mergedSubjects.set(idx, normalizeSubject(mergeSubjectForRecipient(campaign.subject, recipient)));
    }
  });

  const sentTimeMs = campaign.sentAt
    ? new Date(campaign.sentAt).getTime()
    : campaign.createdAt
      ? new Date(campaign.createdAt).getTime()
      : 0;
  const minMatchTimeMs = sentTimeMs > 0 ? sentTimeMs - 5 * 60 * 1000 : 0;
  const campaignTag = `campaign:${campaign._id}`;

  // Sort oldest-first so upgrades and timestamps evolve naturally
  const normalizedEvents = rawEvents
    .map(normalizeBrevoEvent)
    .filter(Boolean)
    .sort((a, b) => a.eventDate.getTime() - b.eventDate.getTime());

  let updatedEventsCount = 0;

  for (const event of normalizedEvents) {
    let idx;

    if (event.messageId && byMessageId.has(event.messageId)) {
      idx = byMessageId.get(event.messageId);
    } else if (event.tag === campaignTag && event.email && byEmail.has(event.email)) {
      idx = byEmail.get(event.email);
    } else if (event.email && byEmail.has(event.email)) {
      const candidateIdx = byEmail.get(event.email);
      const candidate = recipients[candidateIdx];
      // Fallback for legacy campaigns sent before messageId/tags were saved:
      // only match events after the campaign was sent, without a conflicting messageId,
      // and matching the merged subject line when both are available (prevents cross-campaign leaks).
      const hasConflictingMessageId = Boolean(
        candidate.messageId && event.messageId && candidate.messageId !== event.messageId,
      );
      const expectedSubject = mergedSubjects.get(candidateIdx) || "";
      const hasConflictingSubject = Boolean(
        expectedSubject && event.subject && expectedSubject !== event.subject,
      );
      if (
        !hasConflictingMessageId
        && !hasConflictingSubject
        && event.eventDate.getTime() >= minMatchTimeMs
      ) {
        idx = candidateIdx;
      }
    }

    if (idx === undefined) continue;
    if (applyNormalizedEventToRecipient(recipients[idx], event)) {
      updatedEventsCount += 1;
    }
  }

  const counters = recalculateCampaignCounters(recipients);
  return { recipients, counters, updatedEventsCount };
};

const fetchEventsForDateRange = async ({ startDate, endDate, maxPages = 5 }) => {
  const collected = [];
  for (let page = 0; page < maxPages; page += 1) {
    const batch = await fetchBrevoEvents({
      startDate,
      endDate,
      limit: 1000,
      offset: page * 1000,
    });
    collected.push(...batch);
    if (batch.length < 1000) break;
  }
  return collected;
};

export const syncCampaignWithBrevo = async (campaign) => {
  const sentAt = campaign.sentAt ? new Date(campaign.sentAt) : new Date(campaign.createdAt || Date.now());
  const { startDate, endDate } = buildSafeBrevoDateRange(sentAt.getTime() - 24 * 60 * 60 * 1000);
  const campaignTag = `campaign:${campaign._id}`;

  const hasAnyMessageId = (campaign.recipients || []).some((r) => Boolean(r?.messageId));

  let events = [];
  if (hasAnyMessageId) {
    events = await fetchBrevoEvents({ tag: campaignTag, startDate, endDate, limit: 1000 });
  }

  // Fallback / legacy campaigns: fetch by valid date window (never future endDate)
  if (events.length === 0) {
    events = await fetchEventsForDateRange({ startDate, endDate, maxPages: 5 });
  }

  const { recipients, counters, updatedEventsCount } = applyEventsToCampaign(campaign, events);
  const lastSyncedAt = new Date();

  const updated = await EmailCampaign.findByIdAndUpdate(
    campaign._id,
    {
      $set: {
        recipients,
        ...counters,
        lastSyncedAt,
      },
    },
    { new: true },
  );

  await syncBouncedLeadsFromRecipients(campaign, recipients);

  return {
    campaign: updated || {
      ...(typeof campaign.toObject === "function" ? campaign.toObject() : campaign),
      recipients,
      ...counters,
      lastSyncedAt,
    },
    eventsProcessed: events.length,
    updatedEventsCount,
  };
};

export const syncCampaignsBatchWithBrevo = async (campaigns = []) => {
  if (!Array.isArray(campaigns) || campaigns.length === 0) {
    return { campaigns: [], updatedCampaigns: 0, totalUpdatedEvents: 0, eventsProcessed: 0 };
  }

  const earliestSentMs = campaigns.reduce((min, c) => {
    const t = new Date(c.sentAt || c.createdAt || Date.now()).getTime();
    return Number.isNaN(t) ? min : Math.min(min, t);
  }, Date.now());

  const { startDate, endDate } = buildSafeBrevoDateRange(earliestSentMs - 24 * 60 * 60 * 1000);
  const events = await fetchEventsForDateRange({ startDate, endDate, maxPages: 5 });
  const lastSyncedAt = new Date();

  let updatedCampaigns = 0;
  let totalUpdatedEvents = 0;
  const synced = [];

  for (const campaign of campaigns) {
    const { recipients, counters, updatedEventsCount } = applyEventsToCampaign(campaign, events);
    totalUpdatedEvents += updatedEventsCount;
    if (updatedEventsCount > 0) updatedCampaigns += 1;

    await EmailCampaign.findByIdAndUpdate(
      campaign._id,
      {
        $set: {
          recipients,
          ...counters,
          lastSyncedAt,
        },
      },
      { new: false },
    );

    if (updatedEventsCount > 0) {
      await syncBouncedLeadsFromRecipients(campaign, recipients);
    }

    const baseObj = typeof campaign.toObject === "function" ? campaign.toObject() : campaign;
    synced.push({
      ...baseObj,
      recipients,
      ...counters,
      lastSyncedAt,
    });
  }

  return {
    campaigns: synced,
    updatedCampaigns,
    totalUpdatedEvents,
    eventsProcessed: events.length,
  };
};
