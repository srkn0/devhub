-- AlterTable: make userId nullable so SetNull cascade works.
ALTER TABLE "audit_log" ALTER COLUMN "userId" DROP NOT NULL;

-- AddForeignKey: SetNull on user delete (audit rows are kept; actor shows
-- as Unknown in the UI).
ALTER TABLE "audit_log"
  ADD CONSTRAINT "audit_log_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "user"("id")
  ON DELETE SET NULL
  ON UPDATE CASCADE;
