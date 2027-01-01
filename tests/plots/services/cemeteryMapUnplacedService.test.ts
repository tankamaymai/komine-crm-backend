/**
 * 霊園の地図: 場所が未登録の区画の一覧（番号・名前はすべて架空）
 */
import { linkedAs } from '../../../src/plots/services/cemeteryMapLinkService';
import { listUnplacedPlots } from '../../../src/plots/services/cemeteryMapUnplacedService';
import { createFakeCemeteryDb } from '../../helpers/fakeCemeteryDb';

const MAP = {
  id: 'map',
  base: {
    shapes: [],
    landmarks: [],
    sections: [
      { key: '2-B', period: '第2期', title: 'B区', areas: ['B'] },
      { key: '1-A', period: '第1期', title: 'A区', areas: ['A'] },
    ],
  },
};
const frame = (id: string, label: string, extra = {}) => ({
  id,
  map_id: 'map',
  kind: 'grave',
  section_key: '1-A',
  label,
  deleted_at: null,
  ...extra,
});
const contract = (contract_status: string, name: string, reservation_date: Date | null = null) => ({
  id: `contract-${name}`,
  contract_status,
  reservation_date,
  saleContractRoles: [{ customer: { name } }],
});
const plot = (id: string, number: string, contractPlots: unknown[] = [], extra = {}) => ({
  id,
  area_name: 'A',
  display_number: number,
  plot_number: `legacy-${id}`,
  area_sqm: 3.6,
  deleted_at: null,
  contractPlots,
  ...extra,
});

function setup(tables: Parameters<typeof createFakeCemeteryDb>[0]) {
  const { prisma } = createFakeCemeteryDb({ cemeteryMap: [MAP], ...tables });
  Object.assign(prisma, { sectionNameMaster: { findMany: async () => [] } });
  return prisma;
}

describe('listUnplacedPlots', () => {
  it('地図がまだない時は空', async () => {
    const prisma = setup({ cemeteryMap: [], physicalPlot: [plot('p', '1')] });
    await expect(listUnplacedPlots(prisma)).resolves.toEqual([]);
  });

  it('場所の決まった区画と、消された区画は出さない', async () => {
    const prisma = setup({
      cemeteryMapFrame: [frame('f1', '1')],
      physicalPlot: [
        plot('p1', '1'),
        plot('p2', '2'),
        plot('p3', '3', [], { deleted_at: new Date() }),
      ],
      cemeteryMapFramePlot: [{ frame_id: 'f1', physical_plot_id: 'p1', source: 'auto' }],
    });
    const groups = await listUnplacedPlots(prisma);
    expect(groups.flatMap((group) => group.plots.map((item) => item.physicalPlotId))).toEqual([
      'p2',
    ]);
  });

  it('使わない印の枠につながっているだけの区画は、未登録として出す', async () => {
    const prisma = setup({
      cemeteryMapFrame: [frame('old', '1', { deleted_at: new Date() })],
      physicalPlot: [plot('p1', '1')],
      cemeteryMapFramePlot: [{ frame_id: 'old', physical_plot_id: 'p1', source: 'staff' }],
    });
    expect((await listUnplacedPlots(prisma))[0]?.plots).toHaveLength(1);
  });

  it('候補の枠と、契約している方の名前を付けて返す', async () => {
    const prisma = setup({
      cemeteryMapFrame: [frame('f1', '25')],
      physicalPlot: [plot('p1', '25/2', [contract('active', '見本 花子')])],
    });
    await expect(listUnplacedPlots(prisma)).resolves.toEqual([
      {
        key: '1-A',
        sectionKey: '1-A',
        title: 'A区',
        period: '第1期',
        plots: [
          {
            physicalPlotId: 'p1',
            plotNumber: 'legacy-p1',
            displayNumber: '25/2',
            areaName: 'A',
            status: 'contracted',
            contractPlotId: 'contract-見本 花子',
            contractorName: '見本 花子',
            reason: 'unplaced',
            frameIds: ['f1'],
          },
        ],
      },
    ]);
  });

  it('区は地図の順に並べ、地図にない区は最後に台帳の区名で出す', async () => {
    const prisma = setup({
      physicalPlot: [
        plot('p1', '1', [], { area_name: '新しい区' }),
        plot('p2', '1'),
        plot('p3', '1', [], { area_name: 'B' }),
      ],
    });
    const groups = await listUnplacedPlots(prisma);
    expect(groups.map(({ title, sectionKey }) => [title, sectionKey])).toEqual([
      ['B区', '2-B'],
      ['A区', '1-A'],
      ['新しい区', null],
    ]);
  });

  it('契約中・予約・空きの順に、その中は番号の順に並べる', async () => {
    const reserved = contract('draft', '見本 次郎', new Date('2026-12-01'));
    const prisma = setup({
      physicalPlot: [
        plot('vacant', '1'),
        plot('reserved', '2', [reserved]),
        plot('ten', '10', [contract('active', '見本 一郎')]),
        plot('nine', '9', [contract('active', '見本 花子')]),
      ],
    });
    const [group] = await listUnplacedPlots(prisma);
    expect(group?.plots.map((item) => item.physicalPlotId)).toEqual([
      'nine',
      'ten',
      'reserved',
      'vacant',
    ]);
  });

  it('職員が場所を決めた後に番号が変わった区画は、確かめる物として今の枠と一緒に出す', async () => {
    const before = plot('p1', '1');
    const row = {
      frame_id: 'f9',
      physical_plot_id: 'p1',
      source: 'staff',
      linked_as: linkedAs(before),
    };
    const same = setup({
      cemeteryMapFrame: [frame('f9', '9')],
      physicalPlot: [before],
      cemeteryMapFramePlot: [row],
    });
    await expect(listUnplacedPlots(same)).resolves.toEqual([]);

    const renamed = setup({
      cemeteryMapFrame: [frame('f9', '9')],
      physicalPlot: [plot('p1', '2')],
      cemeteryMapFramePlot: [row],
    });
    expect((await listUnplacedPlots(renamed))[0]?.plots[0]).toMatchObject({
      reason: 'check',
      frameIds: ['f9'],
    });
  });
});
