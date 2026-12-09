import { prisma } from '../lib/prisma';

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * تكلفة وربحية المشروع (البند 12/3): المواد المصروفة من المخزون (بعد المرتجعات)، إعادة العمل،
 * وتُضاف في المرحلة المالية المصروفات المباشرة والأجور والمبالغ المحصلة.
 */
export async function projectCosts(projectId: string) {
  const p = await prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { contractValue: true, estimatedCost: true } });
  const moves = await prisma.stockMovement.findMany({ where: { projectId, type: { in: ['ISSUE', 'RETURN'] } }, select: { qty: true, unitCost: true } });
  // الصرف سالب والمرتجع موجب: التكلفة = −Σ(الكمية × تكلفة الوحدة)
  const materials = r3(-moves.reduce((a, m) => a + Number(m.qty) * Number(m.unitCost), 0));
  const rework = r3(Number((await prisma.rework.aggregate({ where: { projectId }, _sum: { cost: true } }))._sum.cost ?? 0));
  const extra = await projectFinanceExtras(projectId);
  const actual = r3(materials + rework + extra.expenses + extra.labor);
  const value = Number(p.contractValue);
  return {
    contractValue: value,
    estimatedCost: Number(p.estimatedCost),
    materials,
    rework,
    expenses: extra.expenses,
    labor: extra.labor,
    actualCost: actual,
    margin: r3(value - actual),
    marginPercent: value > 0 ? Math.round(((value - actual) / value) * 1000) / 10 : null,
    invoiced: extra.invoiced,
    collected: extra.collected,
    outstanding: r3(extra.invoiced - extra.collected),
  };
}

/** المصروفات المباشرة والأجور (سندات صرف معتمدة) والفوترة والتحصيل — الربح المحاسبي منفصل عن التدفق النقدي */
async function projectFinanceExtras(projectId: string) {
  const [vouchers, invoices] = await Promise.all([
    prisma.voucher.findMany({ where: { projectId, status: 'APPROVED', category: { not: 'REFUND' } }, select: { category: true, amount: true } }),
    prisma.invoice.findMany({ where: { projectId, status: { in: ['ISSUED', 'PARTIAL', 'PAID'] } }, select: { id: true, total: true } }),
  ]);
  const labor = r3(vouchers.filter((v) => v.category === 'WAGES' || v.category === 'SALARIES').reduce((a, v) => a + Number(v.amount), 0));
  const expenses = r3(vouchers.filter((v) => v.category !== 'WAGES' && v.category !== 'SALARIES').reduce((a, v) => a + Number(v.amount), 0));
  const ids = invoices.map((i) => i.id);
  const [credits, paid] = await Promise.all([
    prisma.creditNote.aggregate({ where: { invoiceId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
    prisma.receipt.aggregate({ where: { invoiceId: { in: ids }, status: 'APPROVED' }, _sum: { amount: true } }),
  ]);
  const invoiced = r3(invoices.reduce((a, i) => a + Number(i.total), 0) - Number(credits._sum.amount ?? 0));
  return { expenses, labor, invoiced, collected: r3(Number(paid._sum.amount ?? 0)) };
}
