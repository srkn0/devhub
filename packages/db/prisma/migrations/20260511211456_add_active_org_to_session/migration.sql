-- AlterTable
ALTER TABLE "session" ADD COLUMN     "activeOrganizationId" TEXT;

-- CreateIndex
CREATE INDEX "invitation_email_idx" ON "invitation"("email");
