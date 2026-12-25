import express from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import { env } from "./config/env.js";
import authRoutes from "./routes/auth.routes.js";
import campaignRoutes from "./routes/campaign.routes.js";
import followUpRoutes from "./routes/followUp.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import paymentRoutes from "./routes/payment.routes.js";
import { errorMiddleware } from "./middlewares/error.middleware.js";
import { globalRateLimiter } from "./middlewares/globalRateLimit.middleware.js";
import { requestIdMiddleware } from "./middlewares/requestId.middleware.js";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }),
);

app.use((req, res, next) => {
  res.setHeader("X-Powered-By", "Jervix");
  next();
});

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (env.corsOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-razorpay-signature", "x-razorpay-event-id"],
    credentials: true,
  }),
);

app.use(compression());

app.get("/", (req, res) => {
  res.send("🚀 Jervix Campaign API is running");
});

app.get("/health", (req, res) => {
  res.status(200).json({
    brand: "Jervix",
    service: "Jervix Campaign API",
    status: "OK",
    uptime: process.uptime(),
    timestamp: new Date(),
  });
});

app.use(globalRateLimiter);
app.use(requestIdMiddleware);

const defaultJsonParser = express.json({ limit: "10kb" });
const campaignJsonParser = express.json({ limit: "2mb" });
const razorpayWebhookRawParser = express.raw({ type: "application/json", limit: "1mb" });

app.use((req, res, next) => {
  if (
    req.path === "/api/v1/payments/webhook"
    || req.path === "/api/payments/webhook"
  ) {
    return razorpayWebhookRawParser(req, res, next);
  }
  if (
    req.path.startsWith("/api/v1/campaigns")
    || req.path.startsWith("/api/campaigns")
    || req.path.startsWith("/api/v1/follow-ups")
    || req.path.startsWith("/api/follow-ups")
  ) {
    return campaignJsonParser(req, res, next);
  }
  return defaultJsonParser(req, res, next);
});

app.use("/api/v1/auth", authRoutes);
app.use("/api/auth", authRoutes);

app.use("/api/v1/campaigns", campaignRoutes);
app.use("/api/campaigns", campaignRoutes);

app.use("/api/v1/follow-ups", followUpRoutes);
app.use("/api/follow-ups", followUpRoutes);

app.use("/api/v1/admin", adminRoutes);
app.use("/api/admin", adminRoutes);

app.use("/api/v1/payments", paymentRoutes);
app.use("/api/payments", paymentRoutes);

app.use("/api/v1", (req, res) => {
  res.status(404).json({ success: false, message: "API route not found." });
});
app.use("/api", (req, res) => {
  res.status(404).json({ success: false, message: "API route not found." });
});

app.use(errorMiddleware);

export default app;
