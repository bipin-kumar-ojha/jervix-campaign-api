# jervix-campaign-api

Standalone backend API for **Jervix Email Campaign Studio** (`jervix-campaign-ui`), extracted from `jervixOne_api` with multi-tenant workspace isolation and full auth support (`register`, `login`, `me`, `profile`, `refresh`, `logout`).

## Quick Start

```bash
npm install
cp .env.example .env
# Fill in MONGODB_URI, JWT secrets, and Brevo / SMTP credentials in .env
npm run db:create-indexes
npm run dev
```

Default port is `4000` (`http://localhost:4000`).

## Environment Variables

See [.env.example](./.env.example).

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | Yes | `development` / `production` / `test` |
| `PORT` | Yes | HTTP port (default `4000`) |
| `MONGODB_URI` | Yes | MongoDB connection URI (recommend a dedicated DB like `jervix_campaign_db`) |
| `CORS_ORIGINS` | No | Comma-separated allowed browser origins |
| `JWT_SECRET` | Yes | Signing secret for access tokens (`HS256`) |
| `JWT_EXPIRES_IN` | Yes | Access token TTL (e.g. `24h`) |
| `JWT_REFRESH_SECRET` | Yes | Signing secret for refresh tokens (`HS256`) |
| `JWT_REFRESH_EXPIRES_IN` | Yes | Refresh token TTL when `rememberMe` is `false` (e.g. `7d`) |
| `JWT_REMEMBER_REFRESH_EXPIRES_IN` | No | Refresh token TTL when `rememberMe` is `true` (default `30d`) |
| `COOKIE_SECURE` | No | Defaults to `true` when `NODE_ENV=production` |
| `COOKIE_SAME_SITE` | No | Cookie `SameSite` policy (default `lax`) |
| `BREVO_API_KEY` | No* | Primary transactional email provider (Brevo v3 REST API) |
| `BREVO_FROM_EMAIL` | No* | Verified default Brevo sender email |
| `BREVO_FROM_NAME` | No | Default sender display name |
| `MAIL_HOST` / `MAIL_PORT` / `MAIL_USER` / `MAIL_PASS` / `MAIL_SECURE` / `MAIL_FROM` | No* | Nodemailer SMTP fallback (or primary if Brevo is unset) |
| `MAIL_REPLY_TO` | No | Default reply-to address (fallback `support@jervix.com`) |
| `INCLUDE_LEGACY_LEADS` | No | Set `true` to merge read-only `websiteleads` & `partners` from `jervixOne_api` for the admin account |
| `LEGACY_LEADS_ADMIN_EMAIL` | No | Admin email allowed to view merged legacy leads (default `admin@jervix.com`) |

\*At least one of Brevo or SMTP plus a default sender (`BREVO_FROM_EMAIL` / `MAIL_FROM`) is required to send emails.

## API Endpoints

### Health
- `GET /` — Service banner
- `GET /health` — Health check JSON

### Auth (`/api/v1/auth` and `/api/auth`)
- `POST /register` — Create a new `Organization` (`campaign_organizations`) and account linked by `organizationId` with `approvalStatus: "pending"` and `isSuperAdmin: false` (no token/cookie returned; notifies `ADMIN_NOTIFICATION_EMAIL`)
- `POST /login` — Authenticate (`email`, `password`, optional `rememberMe`); returns `403` when `pending` or `rejected`
- `POST /refresh` — Rotate access/refresh tokens (body `refreshToken` or cookie; blocked if `pending`/`rejected`)
- `GET /me` — Current authenticated user profile (includes `organizationId` and `isSuperAdmin`; blocked if `pending`/`rejected`)
- `PUT /profile` — Update `name`, `companyName`, `defaultSenderName`, `defaultSenderEmail`
- `POST /logout` — Revoke tokens & clear auth cookies
- `GET /users?status=pending|approved|rejected|all` — **Superadmin only (`info@jervix.com`)**: list all registered users (never returns `password` / `sessions`) as `{ success, users, data }`
- `PATCH /users/:id/approval` — **Superadmin only (`info@jervix.com`)**: accepts `{ approvalStatus: "approved" | "rejected" | "pending" }` (or `status` / `isApproved` boolean); emails confirmation on transition to `approved`
- `GET /logs` (alias `GET /activity-logs`) — **Superadmin only (`info@jervix.com`)**: list all activity logs with filters (`page`, `limit`, `action`, `category`, `status`, `email`, `organizationId`, `userId`, `search`, `startDate`, `endDate`), summary counts, and pagination

### Admin User Approvals & Activity Logs (`/api/v1/admin` and `/api/admin`, superadmin only)
- `GET /users?status=pending|approved|rejected|all` — Same handler as `GET /api/v1/auth/users`
- `PATCH /users/:id/approval` — Same handler as `PATCH /api/v1/auth/users/:id/approval`
- `GET /logs` (alias `GET /activity-logs`) — Same handler as `GET /api/v1/auth/logs`

All auth endpoints support both `Authorization: Bearer <token>` and HTTP-only cookies.

### Campaigns (`/api/v1/campaigns` and `/api/campaigns`)
- `POST /unsubscribe` — **Public (no auth)**. Accepts `{ email, token?, campaignId?, reason? }`, marks matching contact(s) as `unsubscribed: true`
- `GET /leads` — List workspace contacts including `groups`, `group`, `website`, `phone`, `location`, `category`, `unsubscribed`, `unsubscribedAt`, `unsubscribeReason` (optionally merges legacy `WebsiteLead` & `Partner` for configured admin when `INCLUDE_LEGACY_LEADS=true`)
- `POST /leads` — Create contact (`name`, `email`, `businessName`, `source`, `groups`, `group`, optional `website`, `phone`, `location`, `category` + common aliases); rejects invalid syntax, disposable domains, and dead/no-MX domains, and sets `isRoleAddress`
- `POST /leads/import` — Bulk import contacts (`leads` / `contacts` / `rows`, max 2000) with pre-import deduplication, syntax check, disposable domain blocking, batched cached DNS/MX lookup (`BATCH_SIZE = 15`), and `isRoleAddress` flagging; returns `{ success, totalReceived, importedCount, rejectedCount, rejectedPreview, rejectedTruncated, data }`
- `PUT /leads/:id` (alias `PATCH /leads/:id`) — Update contact details and/or group assignment (`groups`, `group`, optional `name`, `businessName`, `source`, `website`, `phone`, `location`, `category` + common aliases)
- `DELETE /leads/:id` — Delete contact
- `GET /groups` — List workspace contact groups
- `POST /groups` — Create contact group (`name`, optional `description`)
- `DELETE /groups/:id` — Delete contact group and remove it from matching contacts
- `GET /templates` — Super Admin sees all templates (with populated `assignedTo`); regular users see only `isDefault`, `assignToAll`, or templates assigned to them.
- `GET /templates/:id` — Super Admin sees any template; regular users get `403` for unassigned private templates.
- `POST /templates` — **Super Admin only (`info@jervix.com`)**: create template (`name`, `subject`, `htmlContent`, optional `assignToAll`, `assignedTo`).
- `PUT /templates/:id` — **Super Admin only (`info@jervix.com`)**: update template (and optionally `assignToAll` / `assignedTo`).
- `PUT /templates/:id/assign` — **Super Admin only (`info@jervix.com`)**: assign template to specific users (`{ assignedTo: [...] }`) or globally (`{ assignToAll: true }`).
- `DELETE /templates/:id` — **Super Admin only (`info@jervix.com`)**: delete template (protects `isDefault: true`).
- `POST /validate-emails` — Pre-check recipient emails (syntax + cached DNS/MX lookup) and return `{ success, summary, valid, invalid }` before sending
- `POST /test` — Send test email with sample merge tags (`Rohan Verma`, `FinScale Labs`, sample `{{unsubscribe_url}}`) and `List-Unsubscribe` header
- `POST /send` — Send campaign (concurrency `3` default to avoid Brevo `429`s, pacing delay, skips `unsubscribed: true`, `bounced: true`, and dead/no-MX domains automatically, merges per-recipient `{{unsubscribe_url}}`, sends `List-Unsubscribe` / `List-Unsubscribe-Post` headers, flushes progress every 10 sends, 2 MB JSON limit)
- `POST /webhooks/brevo` — **Public** Brevo transactional webhook receiver (optional `BREVO_WEBHOOK_SECRET` via `x-brevo-webhook-secret` header or `?secret=` query param). Updates recipient status live (`Delivered`, `Opened`, `First opening`, `Clicked`, `Bounced`, `Blocked`, `Deferred`, `Spam`, `Unsubscribed`) and syncs unsubscribes to `CampaignLead`.
- `GET /quota` — Superadmin (`info@jervix.com`) sees actual Brevo daily credits (`source: "brevo"` or `"history"`); regular users never see global Brevo credits and instead see their own workspace usage (`source: "workspace"`, or `"warmup"` with `20/day` limit during their first 2 days after first payment).
- `GET /history` — List campaign history newest-first with real Brevo engagement/delivery counters
- `POST /history/sync` — Pull latest real statuses from Brevo's Events API for recent campaigns (max 20)
- `GET /history/:id` — Get single campaign record with recipient delivery logs
- `POST /history/:id/sync` — Pull latest real statuses from Brevo's Events API for a single campaign

### Client Follow-Ups & Outreach (`/api/v1/follow-ups` and `/api/follow-ups`, auth required)
- `GET /` — List follow-up records owned by the authenticated user (sorted by `visitDate` desc, `createdAt` desc)
- `POST /` — Create follow-up record (`businessName`, `contactPerson`, `remarks` required; `email` optional; seeds initial `logs` entry)
- `PUT /:id` — Partial update (including `followUpCompleted`, `movedToContacts`, `movedAt`, `movedLeadId`, `logs`)
- `POST /:id/logs` — Prepend a new interaction log entry and sync parent `channel`, `outcome`, `followUpNote`, `followUpDate`, and `followUpCompleted`
- `DELETE /:id` — Delete follow-up record owned by the authenticated user

Stored in its own `client_follow_ups` collection (separate from `campaignleads`).

### Billing & Razorpay Subscriptions (`/api/v1/payments` and `/api/payments`)
- `GET /history?status=&limit=&scope=` — **Auth required**. Returns the authenticated user's payment transactions newest-first (`{ success: true, payments: [...] }`, empty array when none; optional `status` filter, `limit` default `100` max `200`; superadmin `info@jervix.com` may pass `?scope=all`).
- `POST /create-order` — **Auth required** (approved users only). Creates a ₹499 + 18% GST (₹89.82) = **₹588.82** (`58882` paise, `INR`) Razorpay order, stores a `Payment` record (`campaign_payments`) with `status: "created"` plus `baseAmount`/`gstRatePercent`/`gstAmount`, sets `user.razorpayOrderId` & `subscriptionStatus: "pending"` (if not already active), returns `{ success, orderId, amount, baseAmount, gstRatePercent, gstAmount, currency, keyId, pricing }`.
- `POST /verify` — **Auth required**. Verifies HMAC-SHA256 `razorpay_order_id + "|" + razorpay_payment_id` signature, marks `Payment` as `"paid"`, and atomically activates `User` (`plan: "pro_499"`, `subscriptionStatus: "active"`, `planStartedAt`, `planValidTill: +30 days`, `razorpayPaymentId`).
- `POST /webhook` — **Public (raw body)**. Verifies `x-razorpay-signature` using `RAZORPAY_WEBHOOK_SECRET`, deduplicates replayed `x-razorpay-event-id` via `campaign_payment_events`, handles `payment.captured`, `order.paid`, `payment.authorized`, `payment.failed`, `refund.created`/`refund.processed`, and `payment.dispute.*` idempotently with amount/currency validation.
- `POST /reconcile` — **Auth required**. Self-checks a pending order live against Razorpay's API and activates if captured (recovers "money deducted but browser closed").

### Super Admin Payment Ledger & Forensics (`/api/v1/admin/payments`, superadmin only)
- `GET /` — Full cross-customer Razorpay ledger (`status`, `userId`, `organizationId`, `orderId`, `paymentId`, `flagged`, `search`, `startDate`, `endDate`, `page`, `limit`) with revenue/GST/refund/dispute/flagged KPIs, customer info, and full Razorpay forensics (`vpa`, `bank`, `wallet`, `cardLast4`, `fee`, `tax`, `errorCode`, `errorStep`, `refundId`, `disputeId`, `securityFlags`, `ip`).
- `GET /:orderId/events` — Immutable chronological `PaymentEvent` audit timeline (`campaign_payment_events`).
- `POST /:orderId/reconcile` — One-click live reconciliation against Razorpay's API for any order.

Campaign dispatch routes (`POST /api/v1/campaigns/send` and `POST /api/v1/campaigns/test`) require an active subscription via `requireActiveSubscription` (returns `402` with `code: "SUBSCRIPTION_REQUIRED"` when inactive or expired; superadmin `info@jervix.com` bypasses).

## Collection Isolation

To stay safe even if temporarily connected to the same MongoDB database as `jervixOne_api`:
- Users are stored in `campaign_users` (does not collide with `jervixOne_api`'s `users` collection).
- Audit logs are stored in `campaign_audit_logs`.
- Activity logs (all auth attempts, login/logout, rate limits, blocked superadmin access, admin actions, leads, groups, templates, campaigns, webhooks, and follow-ups) are stored in `campaign_activity_logs`.
- Contacts, templates, and campaigns are scoped by `ownerId`.

## Scripts

- `npm run dev` — Start development server with `nodemon`
- `npm start` — Start production server
- `npm run db:create-indexes` — Create MongoDB indexes (since `autoIndex: false`)
- `npm run db:approve-existing-users` — Backfill `approvalStatus: "approved"` on legacy users created before manual approval was added
- `npm run db:migrate-organizations` — Create `organizationId` for existing users, backfill `organizationId` across all collections, and promote `SUPER_ADMIN_EMAIL` (`info@jervix.com`) to `isSuperAdmin: true`
- `npm test` — Run test suite (`node --test`)
