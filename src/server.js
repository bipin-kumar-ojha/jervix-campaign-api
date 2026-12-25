import app from "./app.js";
import { env } from "./config/env.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";

const startServer = async () => {
  await connectDatabase();

  const server = app.listen(env.port, () => {
    console.log(`🚀 Jervix Campaign API running on port ${env.port} (NODE_ENV=${env.nodeEnv})`);
    console.log(`🔗 Unsubscribe base URL: ${env.unsubscribeBaseUrl}`);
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
