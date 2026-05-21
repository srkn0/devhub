-- CreateUniqueIndex: enforce one membership record per (user, organization).
-- Assumption: no duplicate (userId, organizationId) rows exist before this
-- migration runs. If duplicates are present, remove them first.
CREATE UNIQUE INDEX "member_userId_organizationId_key" ON "member"("userId", "organizationId");
