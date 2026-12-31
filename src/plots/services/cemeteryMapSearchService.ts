/**
 * 霊園の地図: 案内するお墓を、名前や番号で探す
 *
 * 候補を選ぶのに要る項目だけを返す。電話や住所は探すのに使うが、返さない。
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { loadSectionPeriodMap, resolvePeriod } from './inventoryService';
import { compareLedgerOrder } from './plotListOrder';
import { overlayStatusOf } from './plotMapService';
import { plotSearchConditions } from './plotSearchCondition';

const PAGE_SIZE = 8;

export interface CemeteryMapCandidate {
  contractPlotId: string;
  contractorName: string | null;
  buriedNames: string[];
  period: string;
  areaName: string;
  plotNumber: string;
  displayNumber: string | null;
  status: 'contracted' | 'reserved';
}

export interface CemeteryMapSearchResult {
  items: CemeteryMapCandidate[];
  total: number;
  page: number;
  pageSize: number;
}

const PLOT_SELECT = {
  area_name: true,
  display_number: true,
  plot_number: true,
} satisfies Prisma.PhysicalPlotSelect;

/** 契約中と予約のお墓を、台帳と同じ条件・同じ並びで探す */
export async function searchCemeteryMap(
  prisma: PrismaClient,
  query: string,
  page: number
): Promise<CemeteryMapSearchResult> {
  const where: Prisma.ContractPlotWhereInput = {
    deleted_at: null,
    physicalPlot: { deleted_at: null },
    AND: [
      {
        OR: [
          { contract_status: 'active' },
          { contract_status: { not: 'terminated' }, reservation_date: { not: null } },
        ],
      },
      { OR: plotSearchConditions(query.trim()) },
    ],
  };

  // 期の順はデータベースでは並べられないので、軽い項目だけ取って並べてから1ページ分を読む
  const [keys, periods] = await Promise.all([
    prisma.contractPlot.findMany({
      where,
      select: { id: true, physicalPlot: { select: PLOT_SELECT } },
    }),
    loadSectionPeriodMap(prisma),
  ]);
  const orderKey = ({ id, physicalPlot }: (typeof keys)[number]) => ({
    id,
    areaName: physicalPlot.area_name,
    displayNumber: physicalPlot.display_number,
    plotNumber: physicalPlot.plot_number,
  });
  const ids = keys
    .sort((a, b) => compareLedgerOrder(orderKey(a), orderKey(b), periods))
    .slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    .map((row) => row.id);

  const rows = await prisma.contractPlot.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      contract_status: true,
      reservation_date: true,
      physicalPlot: { select: PLOT_SELECT },
      saleContractRoles: {
        where: { deleted_at: null, role: 'contractor' },
        select: { customer: { select: { name: true } } },
      },
      buriedPersons: { where: { deleted_at: null }, select: { name: true } },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));

  const items = ids.flatMap((id): CemeteryMapCandidate[] => {
    const row = byId.get(id);
    if (!row) return [];
    return [
      {
        contractPlotId: row.id,
        contractorName: row.saleContractRoles[0]?.customer.name ?? null,
        buriedNames: row.buriedPersons.map((person) => person.name),
        period: resolvePeriod(row.physicalPlot.area_name, periods),
        areaName: row.physicalPlot.area_name,
        plotNumber: row.physicalPlot.plot_number,
        displayNumber: row.physicalPlot.display_number,
        status: overlayStatusOf([row]) === 'contracted' ? 'contracted' : 'reserved',
      },
    ];
  });

  return { items, total: keys.length, page, pageSize: PAGE_SIZE };
}
