-- حسابات عملاء محذوفة ما زالت تحجز رقم الهاتف أو البريد: تحريرهما لإتاحة التسجيل من جديد
-- (السجلات المرتبطة بها تبقى كما هي باسم «عميل محذوف»)
UPDATE "Customer"
SET "phone" = 'deleted:' || "id",
    "email" = NULL,
    "passwordHash" = NULL
WHERE "deletedAt" IS NOT NULL
  AND "phone" NOT LIKE 'deleted:%'
  AND "phone" NOT LIKE 'merged:%';
