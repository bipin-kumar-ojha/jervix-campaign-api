export const APPROVAL_MESSAGES = {
  PENDING_REGISTER:
    "Your account is under review. Please check your email later for confirmation, then come back and log in once approved.",
  PENDING_LOGIN:
    "Your account is under review. Please check your email later for approval confirmation, then come back and log in.",
  REJECTED:
    "Your registration was not approved. Please contact support for assistance.",
};

// Treat legacy accounts created before approvalStatus existed as approved
// so already-registered users and admins are never locked out.
export const getEffectiveApprovalStatus = (user) => {
  if (!user?.approvalStatus) return "approved";
  return user.approvalStatus;
};
