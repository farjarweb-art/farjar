import { Prisma } from '@prisma/client';
import { prisma } from './prisma';

export async function audit(params: {
  actorId?: string | null;
  actorType: 'admin' | 'customer' | 'vendor' | 'system' | 'public';
  action: string;
  entity: string;
  entityId?: string | null;
  meta?: Prisma.InputJsonValue;
  /** القيمة قبل التعديل وبعده (الحقول المتغيرة فقط عند استخدام changes) */
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  reason?: string | null;
  ip?: string | null;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: params.actorType === 'admin' ? params.actorId ?? null : null,
        actorType: params.actorType,
        action: params.action,
        entity: params.entity,
        entityId: params.entityId ?? null,
        meta: params.meta,
        before: params.before,
        after: params.after,
        reason: params.reason ?? null,
        ip: params.ip ?? null,
      },
    });
  } catch (e) {
    // سجل التدقيق لا يجب أن يوقف العملية الأساسية
    console.error('audit failed', e);
  }
}

/** الحقول التي تغيّرت فقط: { before, after } — لسجل التدقيق */
export function changes(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    if (after[k] === undefined) continue;
    const x = JSON.stringify(before[k] ?? null);
    const y = JSON.stringify(after[k] ?? null);
    if (x !== y) {
      b[k] = before[k] ?? null;
      a[k] = after[k] ?? null;
    }
  }
  return { before: JSON.parse(JSON.stringify(b)) as Prisma.InputJsonValue, after: JSON.parse(JSON.stringify(a)) as Prisma.InputJsonValue, changed: Object.keys(a).length > 0 };
}
