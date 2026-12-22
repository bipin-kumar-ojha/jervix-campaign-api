import { EmailCampaign } from "../models/emailCampaign.model.js";
import { fetchBrevoEvents } from "./mail.service.js";

const EVENT_STATUS_MAP = {
  request: { status: "Sent", label: "Sent", rank: 1 },
  requests: { status: "Sent", label: "Sent", rank: 1 },
  sent: { status: "Sent", label: "Sent", rank: 1 },
  deferred: { status: "Deferred", label: "Deferred", rank: 2 },
  delivered: { status: "Delivered", label: "Delivered", rank: 3 },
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

const formatDateISO = (date) => {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return new Date().toISOString().slice(0, 10);
  return d.toISOString().slice(0, 10);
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

  // Promote status if higher rank, or refresh detail if same rank & newer timestamp
  const isUpgrade = event.rank > currentRank;
  const isSameRankNewer = event.rank === currentRank && nextEventTime >= prevEventTime;

  if (isUpgrade || isSameRankNewer) {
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

  recipients.forEach((recipient, idx) => {
    const mid = normalizeMessageId(recipient.messageId);
    if (mid) byMessageId.set(mid, idx);
    const email = normalizeEmail(recipient.email);
    if (email) byEmail.set(email, idx);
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
      const candidate = recipients[byEmail.get(event.email)];
      // Fallback for legacy campaigns sent before messageId/tags were saved:
      // only match events after the campaign was sent and without a conflicting messageId.
      const hasConflictingMessageId = Boolean(
        candidate.messageId && event.messageId && candidate.messageId !== event.messageId,
      );
      if (!hasConflictingMessageId && event.eventDate.getTime() >= minMatchTimeMs) {
        idx = byEmail.get(event.email);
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

export const syncCampaignWithBrevo = async (campaign) => {
  const sentAt = campaign.sentAt ? new Date(campaign.sentAt) : new Date(campaign.createdAt || Date.now());
  const startDateObj = new Date(sentAt.getTime() - 24 * 60 * 60 * 1000);
  const endDateObj = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const startDate = formatDateISO(startDateObj);
  const endDate = formatDateISO(endDateObj);
  const campaignTag = `campaign:${campaign._id}`;

  const hasAnyMessageId = (campaign.recipients || []).some((r) => Boolean(r?.messageId));

  let events = [];
  if (hasAnyMessageId) {
    // First try fast single fetch by campaign tag
    events = await fetchBrevoEvents({ tag: campaignTag, startDate, endDate, limit: 1000 });
  }

  // Fallback / legacy campaigns: fetch by date window (up to 3 pages of 1000)
  if (events.length === 0) {
    const collected = [];
    for (let page = 0; page < 3; page += 1) {
      const batch = await fetchBrevoEvents({
        startDate,
        endDate,
        limit: 1000,
        offset: page * 1000,
      });
      collected.push(...batch);
      if (batch.length < 1000) break;
    }
    events = collected;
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
