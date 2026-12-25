import app from "./app.js";
import { env } from "./config/env.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import {
  DEFAULT_PRO_PLAN_BASE_AMOUNT_PAISE,
  getProPlanPricing,
} from "./utils/subscription.util.js";

const startServer = async () => {
  await connectDatabase();

  const server = app.listen(env.port, () => {
    const pricing = getProPlanPricing();
    console.log(`🚀 Jervix Campaign API running on port ${env.port} (NODE_ENV=${env.nodeEnv})`);
    console.log(`🔗 Unsubscribe base URL: ${env.unsubscribeBaseUrl}`);
    if (pricing.baseAmount !== DEFAULT_PRO_PLAN_BASE_AMOUNT_PAISE) {
      console.warn(
        `⚠️  PLAN PRICE OVERRIDE ACTIVE: ₹${pricing.baseAmountINR.toFixed(2)} + ${pricing.gstRatePercent}% GST (₹${pricing.gstAmountINR.toFixed(2)}) = ₹${pricing.totalAmountINR.toFixed(2)} (${pricing.totalAmount} paise). Reset PRO_PLAN_BASE_AMOUNT_PAISE=49900 after live testing!`,
      );
    } else {
      console.log(
        `💳 Subscription pricing: ₹${pricing.baseAmountINR.toFixed(2)} + ${pricing.gstRatePercent}% GST (₹${pricing.gstAmountINR.toFixed(2)}) = ₹${pricing.totalAmountINR.toFixed(2)}/month`,
      );
    }
  });

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  server.requestTimeout = 120000;

  const shutdown = (signal) => {
    console.log(`Received ${signal}. Shutting down gracefully...`);
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
};

startServer();
