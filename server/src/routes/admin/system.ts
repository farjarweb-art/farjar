import { Router } from 'express';
import { Prisma } from '@prisma/client';
import { audit } from '../../lib/audit';
import { clientIp } from '../../lib/clientIp';
import { asyncHandler, forbidden } from '../../lib/http';
import { prisma } from '../../lib/prisma';

/**
 * تصدير بيانات الشركة كاملة (البند 20): ملف JSON بكل الجداول — للمالك فقط، ويُسجَّل.
 * كلمات المرور وأسرار المصادقة الثنائية ورموز التحقق لا تُصدَّر.
 */
export const systemRouter = Router();

const SECRET_FIELDS = new Set(['passwordHash', 'otpHash', 'mfaSecret', 'codeHash', 'tokenHash']);

systemRouter.get(
  '/export',
  asyncHandler(async (req, res) => {
    if (req.auth!.role !== 'ADMIN') throw forbidden('تصدير كل البيانات للمالك فقط');
    await audit({ actorType: 'admin', actorId: req.auth!.sub, action: 'export_all', entity: 'system', reason: 'تصدير كامل للبيانات', ip: clientIp(req) });
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="farjar-export-${stamp}.json"`);
    res.write(`{"exportedAt":${JSON.stringify(new Date().toISOString())},"tables":{`);
    const models = Prisma.dmmf.datamodel.models.map((m) => m.name);
    let first = true;
    for (const name of models) {
      const key = name.charAt(0).toLowerCase() + name.slice(1);
      const delegate = (prisma as unknown as Record<string, { findMany: (a: object) => Promise<Record<string, unknown>[]> }>)[key];
      if (!delegate?.findMany) continue;
      res.write(`${first ? '' : ','}${JSON.stringify(name)}:[`);
      first = false;
      let skip = 0;
      let firstRow = true;
      for (;;) {
        const rows = await delegate.findMany({ skip, take: 500 });
        for (const r of rows) {
          for (const f of SECRET_FIELDS) if (f in r) r[f] = r[f] ? '[محجوب]' : null;
          res.write(`${firstRow ? '' : ','}${JSON.stringify(r)}`);
          firstRow = false;
        }
        if (rows.length < 500) break;
        skip += 500;
      }
      res.write(']');
    }
    res.end('}}');
  }),
);
