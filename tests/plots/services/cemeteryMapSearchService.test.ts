/**
 * 霊園の地図: お墓を探す（番号・名前はすべて架空）
 */
import { searchCemeteryMap } from '../../../src/plots/services/cemeteryMapSearchService';
import { plotSearchConditions } from '../../../src/plots/services/plotSearchCondition';

const row = (id: string, areaName: string, number: string, extra = {}) => ({
  id,
  contract_status: 'active',
  reservation_date: null,
  physicalPlot: { area_name: areaName, display_number: number, plot_number: `legacy-${id}` },
  saleContractRoles: [{ customer: { name: `見本 ${id}` } }],
  buriedPersons: [{ name: `見本 故人${id}` }],
  ...extra,
});

function setup(rows: ReturnType<typeof row>[]) {
  const findMany = jest.fn(async ({ where }: any) =>
    where.id ? rows.filter((item) => where.id.in.includes(item.id)) : rows
  );
  const prisma = {
    contractPlot: { findMany },
    sectionNameMaster: {
      findMany: jest.fn(async () => [
        { name: 'A', period: '第1期' },
        { name: '1', period: '第2期' },
      ]),
    },
  };
  return { prisma: prisma as any, findMany };
}

describe('searchCemeteryMap', () => {
  it('契約中と予約だけを、台帳と同じ条件で探す', async () => {
    const { prisma, findMany } = setup([]);
    await searchCemeteryMap(prisma, '  花子　', 1);
    expect(findMany.mock.calls[0]![0].where).toEqual({
      deleted_at: null,
      physicalPlot: { deleted_at: null },
      AND: [
        {
          OR: [
            { contract_status: 'active' },
            { contract_status: { not: 'terminated' }, reservation_date: { not: null } },
          ],
        },
        { OR: plotSearchConditions('花子') },
      ],
    });
  });

  it('台帳と同じ並びで8件ずつ返し、9件目は2ページ目に出す', async () => {
    const rows = [
      row('z', '1', '1'),
      ...[8, 7, 6, 5, 4, 3, 2, 1].map((n) => row(`a${n}`, 'A', String(n))),
    ];
    const { prisma } = setup(rows);
    const first = await searchCemeteryMap(prisma, '見本', 1);
    expect(first.items.map((item) => item.contractPlotId)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `a${n}`)
    );
    expect(first).toMatchObject({ total: 9, page: 1, pageSize: 8 });
    const second = await searchCemeteryMap(prisma, '見本', 2);
    expect(second.items.map((item) => item.contractPlotId)).toEqual(['z']);
  });

  it('候補には名前と場所と状態だけを入れる（電話や住所は返さない）', async () => {
    const { prisma, findMany } = setup([
      row('a', 'A', '1', { contract_status: 'vacant', reservation_date: new Date('2026-12-01') }),
    ]);
    const { items } = await searchCemeteryMap(prisma, '見本', 1);
    expect(items).toEqual([
      {
        contractPlotId: 'a',
        contractorName: '見本 a',
        buriedNames: ['見本 故人a'],
        period: '第1期',
        areaName: 'A',
        plotNumber: 'legacy-a',
        displayNumber: '1',
        status: 'reserved',
      },
    ]);
    const selected = JSON.stringify(findMany.mock.calls.map(([arg]) => arg.select));
    expect(selected).not.toMatch(/phone|address/);
  });
});
