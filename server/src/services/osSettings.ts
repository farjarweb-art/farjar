import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma';

/** إعدادات FARJAR OS المستقلة (حدود التصنيف، سياسة المراجعة…) — جدول الإعدادات بمفاتيح os.* */
export async function getSettingValue<T>(key: string): Promise<T | null> {
  const row = await prisma.setting.findUnique({ where: { key } });
  return row ? (row.value as unknown as T) : null;
}

export async function setSettingValue(key: string, value: unknown) {
  const v = JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  await prisma.setting.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
}
