import type { Request, Response, NextFunction } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env } from '../config/env';
import { clientIp } from '../lib/clientIp';

/** مفتاح حد المحاولات: IP الزائر الحقيقي (وليس عنوان وسيط الاستضافة)، وشبكة /56 لعناوين IPv6 */
const byClient = (req: Request) => ipKeyGenerator(clientIp(req));

function limiter(windowMs: number, limit: number, message: string, skipSuccessfulRequests = false) {
  return rateLimit({
    windowMs,
    keyGenerator: byClient,
    skipSuccessfulRequests,
    // في الاختبارات نرفع الحد حتى لا تتأثر الاختبارات المتتالية
    limit: env.isTest ? 100_000 : limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { ok: false, data: null, error: { code: 'RATE_LIMIT', message } },
  });
}

/** نماذج الحجز والطلب: 20 طلبًا كل 15 دقيقة لكل IP */
export const formLimiter = limiter(15 * 60_000, 20, 'طلبات كثيرة خلال وقت قصير، حاول بعد قليل');

/** عدّاد الزوار: 5 زيارات محسوبة كل ساعة لكل IP (يمنع تضخيم العدد بالتحديث المتكرر) */
export const visitLimiter = limiter(60 * 60_000, 5, 'تم تسجيل زيارتك');

/**
 * تسجيل الدخول والتسجيل واستعادة كلمة المرور: 10 محاولات فاشلة كل 15 دقيقة لكل IP.
 * المحاولات الناجحة لا تُحسب، فالزائر الذي يدخل بشكل صحيح لا يُحجب أبدًا.
 */
export const authLimiter = limiter(15 * 60_000, 10, 'محاولات كثيرة، حاول بعد 15 دقيقة', true);

/** حد عام للـ API */
export const loginTrafficLimiter = limiter(60_000, 300, 'طلبات دخول كثيرة، حاول بعد دقيقة');
export const apiLimiter = limiter(60_000, 300, 'طلبات كثيرة، حاول بعد دقيقة');

/**
 * حد لكل حساب (وليس لكل IP): 10 محاولات فاشلة كل 15 دقيقة على نفس الهاتف/البريد.
 * يحمي من تخمين كلمة مرور حساب معيّن من عناوين IP متعددة. المحاولات الناجحة لا تُحسب.
 */
export function accountLimiter(field: string) {
  const keyOf = (req: Request) => {
    const v = (req.body as Record<string, unknown> | undefined)?.[field];
    if (typeof v !== 'string' || !v.trim()) return null;
    // توحيد بسيط: أحرف صغيرة، بدون مسافات، الأرقام العربية → لاتينية، آخر 9 أرقام للهاتف
    const s = v.trim().toLowerCase().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[\s\-()+]/g, '');
    return s.includes('@') ? s : s.replace(/\D/g, '').slice(-9) || s;
  };
  return rateLimit({
    windowMs: 15 * 60_000,
    limit: env.isTest ? 100_000 : 10,
    skipSuccessfulRequests: true,
    skip: (req) => keyOf(req) === null,
    keyGenerator: (req) => `${req.path}:${keyOf(req)}`,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      ok: false,
      data: null,
      error: { code: 'RATE_LIMIT', message: 'محاولات كثيرة على هذا الحساب، حاول بعد 15 دقيقة' },
    },
  });
}

export function limitApiTraffic(req: Request, res: Response, next: NextFunction) {
  const login = req.method === 'POST' && /^\/auth\/(admin\/)?login\/?$/i.test(req.path);
  const started = Date.now();
  res.on('finish', () => {
    if (login || res.statusCode === 429 || res.statusCode >= 500) {
      console.info(JSON.stringify({ event: 'api_response', login, status: res.statusCode,
        durationMs: Date.now() - started, policy: res.getHeader('RateLimit-Policy') }));
    }
  });
  return (login ? loginTrafficLimiter : apiLimiter)(req, res, next);
}
