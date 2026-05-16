-- AlterTable
ALTER TABLE "environment" ADD COLUMN "maxAppInstances" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "environment" ADD COLUMN "maxWorkspaces" INTEGER NOT NULL DEFAULT 5;
