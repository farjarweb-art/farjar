import type { NextFunction, Request, Response } from 'express';
import { HttpError } from './http';

/**
 * المتجر الإلكتروني والسوق الصناعي والتوصيل: أُلغيت في FARJAR OS (البند الثاني من الوثيقة).
 * الواجهات العامة لا تقبل طلبات جديدة، والبيانات القديمة تبقى مؤرشفة للمراجعة من لوحة التحكم.
 * FEATURE_STORE=true يعيد تفعيلها (للاختبارات أو إن قررت الإدارة إعادتها).
 */
export const storeEnabled = () => process.env.FEATURE_STORE === 'true';

export function requireStore(_req: Request, _res: Response, next: NextFunction) {
  if (storeEnabled()) return next();
  next(new HttpError(410, 'المتجر الإلكتروني متوقف — FARJAR تقدّم خدمات الفحص والصيانة والتنفيذ', 'STORE_DISABLED'));
}
