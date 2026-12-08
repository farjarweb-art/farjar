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

/** المصروفات المباشرة والأجور والفوترة والتحصيل (تكتمل مع النظام المالي) */
async function projectFinanceExtras(_projectId: string) {
  return { expenses: 0, labor: 0, invoiced: 0, collected: 0 };
}
