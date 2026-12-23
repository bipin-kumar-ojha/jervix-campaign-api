export const buildTenantFilter = (user, ownerField = "ownerId") => {
  if (user?.organizationId) {
    return { organizationId: user.organizationId };
  }
  return { [ownerField]: user?._id };
};

export const tenantCreateFields = (user) => ({
  organizationId: user?.organizationId || null,
});
