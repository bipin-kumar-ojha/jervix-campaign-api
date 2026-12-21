import mongoose from "mongoose";
import { connectDatabase } from "../config/database.js";
import { User } from "../models/user.model.js";

const run = async () => {
  await connectDatabase();

  const result = await User.updateMany(
    {
      $or: [
        { approvalStatus: { $exists: false } },
        { approvalStatus: null },
      ],
    },
    {
      $set: {
        approvalStatus: "approved",
        approvedAt: new Date(),
      },
    },
  );

  console.log(
    `✅ Migrated existing users to approved status: matched=${result.matchedCount}, modified=${result.modifiedCount}`,
  );

  await mongoose.disconnect();
};

run().catch((error) => {
  console.error("❌ Failed to migrate existing users:", error.message);
  process.exit(1);
});
