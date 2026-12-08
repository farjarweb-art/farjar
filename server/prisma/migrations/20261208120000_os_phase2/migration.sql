-- CreateEnum
CREATE TYPE "InspectionReportStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'CHANGES_REQUESTED', 'TECH_APPROVED', 'APPROVED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "CauseCertainty" AS ENUM ('CONFIRMED', 'LIKELY', 'NEEDS_TESTING');

-- CreateEnum
CREATE TYPE "IssueSeverity" AS ENUM ('CRITICAL', 'HIGH', 'MEDIUM', 'LOW');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ServiceQuoteStatus" ADD VALUE 'PENDING_REVIEW';
ALTER TYPE "ServiceQuoteStatus" ADD VALUE 'APPROVED_TO_SEND';
ALTER TYPE "ServiceQuoteStatus" ADD VALUE 'VIEWED';
ALTER TYPE "ServiceQuoteStatus" ADD VALUE 'EXPIRED';
ALTER TYPE "ServiceQuoteStatus" ADD VALUE 'REVISED';
ALTER TYPE "ServiceQuoteStatus" ADD VALUE 'CANCELLED';

-- DropIndex
DROP INDEX "ServiceQuote_requestId_number_key";

-- AlterTable
ALTER TABLE "ServiceQuote" ADD COLUMN     "createdById" TEXT,
ADD COLUMN     "discount" DECIMAL(12,3) NOT NULL DEFAULT 0,
ADD COLUMN     "durationDays" INTEGER,
ADD COLUMN     "exclusions" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "paymentTerms" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "reportId" TEXT,
ADD COLUMN     "reviewedById" TEXT,
ADD COLUMN     "rootId" TEXT,
ADD COLUMN     "sentSnapshot" JSONB,
ADD COLUMN     "taxPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "viewedAt" TIMESTAMP(3),
ADD COLUMN     "warranty" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "InspectionTemplate" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InspectionTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateSection" (
    "id" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "weight" DECIMAL(6,2) NOT NULL,
    "critical" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TemplateSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplateItem" (
    "id" TEXT NOT NULL,
    "sectionId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL DEFAULT '',
    "essential" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "TemplateItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InspectionReport" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "requestId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "status" "InspectionReportStatus" NOT NULL DEFAULT 'DRAFT',
    "snapshot" JSONB NOT NULL,
    "arrivedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "team" JSONB NOT NULL DEFAULT '[]',
    "devicesUsed" JSONB NOT NULL DEFAULT '[]',
    "gpsLat" DOUBLE PRECISION,
    "gpsLng" DOUBLE PRECISION,
    "summary" TEXT NOT NULL DEFAULT '',
    "recommendations" TEXT NOT NULL DEFAULT '',
    "limitations" TEXT NOT NULL DEFAULT '',
    "inaccessible" TEXT NOT NULL DEFAULT '',
    "score" DECIMAL(5,2),
    "completion" DECIMAL(5,2),
    "hasCritical" BOOLEAN NOT NULL DEFAULT false,
    "grade" TEXT,
    "sectionScores" JSONB NOT NULL DEFAULT '[]',
    "exceptionNote" TEXT,
    "preparedById" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "changeReason" TEXT,
    "previousId" TEXT,
    "verifyToken" TEXT,
    "rev" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InspectionReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportResult" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "sectionCode" TEXT NOT NULL,
    "itemName" TEXT NOT NULL,
    "score" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "reason" TEXT NOT NULL DEFAULT '',
    "device" TEXT NOT NULL DEFAULT '',
    "photoIds" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "ReportResult_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportMeasurement" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "sectionCode" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "location" TEXT NOT NULL DEFAULT '',
    "value" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '',
    "device" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ReportMeasurement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportIssue" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "no" INTEGER NOT NULL,
    "sectionCode" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "cause" TEXT NOT NULL DEFAULT '',
    "certainty" "CauseCertainty" NOT NULL DEFAULT 'LIKELY',
    "severity" "IssueSeverity" NOT NULL DEFAULT 'MEDIUM',
    "action" TEXT NOT NULL DEFAULT '',
    "priority" INTEGER NOT NULL DEFAULT 2,
    "estCost" DECIMAL(12,3),
    "device" TEXT NOT NULL DEFAULT '',
    "measurements" TEXT NOT NULL DEFAULT '',
    "treatmentStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "recheckResult" TEXT NOT NULL DEFAULT '',
    "photoIds" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "ReportIssue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportPhoto" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "publicId" TEXT,
    "caption" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReportPhoto_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QuoteApproval" (
    "id" TEXT NOT NULL,
    "quoteId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "customerId" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "total" DECIMAL(12,3) NOT NULL,
    "terms" JSONB NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'online',
    "note" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QuoteApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InspectionTemplate_slug_key" ON "InspectionTemplate"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "TemplateSection_templateId_code_key" ON "TemplateSection"("templateId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionReport_verifyToken_key" ON "InspectionReport"("verifyToken");

-- CreateIndex
CREATE INDEX "InspectionReport_requestId_idx" ON "InspectionReport"("requestId");

-- CreateIndex
CREATE INDEX "InspectionReport_status_idx" ON "InspectionReport"("status");

-- CreateIndex
CREATE UNIQUE INDEX "InspectionReport_number_version_key" ON "InspectionReport"("number", "version");

-- CreateIndex
CREATE UNIQUE INDEX "ReportResult_reportId_itemId_key" ON "ReportResult"("reportId", "itemId");

-- CreateIndex
CREATE INDEX "QuoteApproval_quoteId_idx" ON "QuoteApproval"("quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceQuote_requestId_number_version_key" ON "ServiceQuote"("requestId", "number", "version");

-- AddForeignKey
ALTER TABLE "TemplateSection" ADD CONSTRAINT "TemplateSection_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "InspectionTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplateItem" ADD CONSTRAINT "TemplateItem_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "TemplateSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionReport" ADD CONSTRAINT "InspectionReport_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "ServiceRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InspectionReport" ADD CONSTRAINT "InspectionReport_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "InspectionTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportResult" ADD CONSTRAINT "ReportResult_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "InspectionReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportMeasurement" ADD CONSTRAINT "ReportMeasurement_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "InspectionReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportIssue" ADD CONSTRAINT "ReportIssue_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "InspectionReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportPhoto" ADD CONSTRAINT "ReportPhoto_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "InspectionReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteApproval" ADD CONSTRAINT "QuoteApproval_quoteId_fkey" FOREIGN KEY ("quoteId") REFERENCES "ServiceQuote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

