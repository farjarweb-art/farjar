-- AlterTable
ALTER TABLE "InspectionReport" ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedById" TEXT;


-- التقارير المرسلة سابقًا: وقت الإرسال من سجل التدقيق (آخر إرسال)
UPDATE "InspectionReport" r
SET "submittedAt" = a."createdAt", "submittedById" = a."actorId"
FROM (
  SELECT DISTINCT ON ("entityId") "entityId", "createdAt", "actorId"
  FROM "AuditLog"
  WHERE "entity" = 'inspection_report' AND "action" = 'submit'
  ORDER BY "entityId", "createdAt" DESC
) a
WHERE a."entityId" = r."id" AND r."submittedAt" IS NULL;
