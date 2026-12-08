-- عهدة مفتوحة واحدة فقط لكل جهاز (حماية على مستوى قاعدة البيانات ضد التسليم المتزامن)
CREATE UNIQUE INDEX "EquipmentCustody_open_unique" ON "EquipmentCustody"("equipmentId") WHERE "returnedAt" IS NULL;
