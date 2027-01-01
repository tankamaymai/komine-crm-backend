/**
 * 霊園の地図: 画面へ渡す中身（番号・名前はすべて架空）
 */
import {
  getCemeteryMap,
  getCemeteryMapFrame,
  getCemeteryMapStatuses,
} from '../../../src/plots/services/cemeteryMapService';
import { createFakeCemeteryDb } from '../../helpers/fakeCemeteryDb';

const section = { key: '1-A', period: '第1期', title: 'A区', areas: ['A'], plotMapIds: ['1-A'] };
const MAP = {
  id: 'map',
  name: '見本霊園',
  width: 200,
  height: 100,
  base: { shapes: [], landmarks: [], sections: [section] },
  updated_at: new Date('2026-12-30T00:00:00Z'),
};
const corners = [
  [0, 0],
  [10, 0],
  [10, 10],
  [0, 10],
];
const frame = (id: string, extra = {}) => ({
  id,
  map_id: 'map',
  kind: 'grave',
  section_key: '1-A',
  label: id,
  corners,
  unsellable: false,
  source_key: id,
  parent_id: null,
  updated_at: new Date('2026-12-30T00:00:00Z'),
  deleted_at: null,
  ...extra,
});
const contract = (contract_status: string, name: string, reservation_date: Date | null = null) => ({
  id: `contract-${name}`,
  contract_status,
  reservation_date,
  saleContractRoles: [{ customer: { name } }],
});
const plot = (id: string, contractPlots: unknown[] = [], deleted_at: Date | null = null) => ({
  id,
  plot_number: `legacy-${id}`,
  display_number: id,
  area_name: 'A',
  area_sqm: 3.6,
  deleted_at,
  contractPlots,
});
const link = (frameRow: { id: string }, physicalPlot: { id: string }) => ({
  frame_id: frameRow.id,
  physical_plot_id: physicalPlot.id,
  source: 'auto',
  frame: frameRow,
  physicalPlot,
});

describe('getCemeteryMap', () => {
  it('地図がまだ取り込まれていなければ null', async () => {
    await expect(getCemeteryMap(createFakeCemeteryDb().prisma)).resolves.toBeNull();
  });

  it('土台と、使っている枠だけを返す', async () => {
    const { prisma } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [frame('f1'), frame('f2', { deleted_at: new Date() })],
    });
    await expect(getCemeteryMap(prisma)).resolves.toEqual({
      id: 'map',
      name: '見本霊園',
      width: 200,
      height: 100,
      base: MAP.base,
      updatedAt: '2026-12-30T00:00:00.000Z',
      frames: [{ id: 'f1', kind: 'grave', sectionKey: '1-A', label: 'f1', corners }],
    });
  });
});

describe('getCemeteryMapStatuses', () => {
  it('地図がまだ取り込まれていなければ空', async () => {
    await expect(getCemeteryMapStatuses(createFakeCemeteryDb().prisma)).resolves.toEqual({});
  });

  it('枠ごとに、つながる区画の今の契約から状態を決める', async () => {
    const [f1, f2, f3, f4, f5, f6] = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map((id) => frame(id));
    const f7 = frame('f7', { unsellable: true });
    const { prisma } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [f1, f2, f3, f4, f5, f6, f7],
      cemeteryMapFramePlot: [
        link(f1!, plot('p1', [contract('active', '見本 花子')])),
        link(f2!, plot('p2', [contract('vacant', '見本 次郎', new Date('2026-12-01'))])),
        link(f3!, plot('p3', [contract('terminated', '見本 三郎')])),
        link(f4!, plot('p4', [contract('active', '見本 四郎')])),
        link(f4!, plot('p5')),
        // 台帳から消えた区画だけの枠は「台帳と未照合」
        link(f5!, plot('p6', [], new Date())),
      ],
    });

    const statuses = await getCemeteryMapStatuses(prisma);

    expect(statuses).toEqual({
      f1: 'contracted',
      f2: 'reserved',
      f3: 'vacant',
      f4: 'partial',
      f5: 'unlinked',
      f6: 'unlinked',
      f7: 'unsellable',
    });
    expect(JSON.stringify(statuses)).not.toContain('見本');
  });

  it('名前を読み出さず、削除された契約を入れない', async () => {
    const { prisma } = createFakeCemeteryDb({ cemeteryMap: [MAP] });
    const findMany = jest.spyOn(prisma.cemeteryMapFramePlot, 'findMany');
    await getCemeteryMapStatuses(prisma);
    const query = JSON.stringify(findMany.mock.calls[0]?.[0]);
    expect(query).not.toContain('customer');
    expect(query).toContain('"contractPlots":{"where":{"deleted_at":null}');
  });
});

describe('getCemeteryMapFrame', () => {
  const f1 = frame('f1');
  const gone = frame('gone', { deleted_at: new Date() });
  const { prisma } = createFakeCemeteryDb({
    cemeteryMap: [MAP],
    cemeteryMapFrame: [f1, gone],
    cemeteryMapFramePlot: [
      link(f1, plot('p10', [contract('active', '見本 花子')])),
      link(f1, plot('p9')),
      link(f1, plot('p8', [], new Date())),
    ],
  });

  it('枠の区・番号・状態と、つながる区画を番号の順に返す', async () => {
    await expect(getCemeteryMapFrame(prisma, 'f1')).resolves.toMatchObject({
      id: 'f1',
      kind: 'grave',
      sectionKey: '1-A',
      sectionTitle: 'A区',
      period: '第1期',
      label: 'f1',
      status: 'partial',
      plots: [
        { displayNumber: 'p9', overlayStatus: 'vacant', contractorName: null },
        {
          displayNumber: 'p10',
          overlayStatus: 'contracted',
          contractorName: '見本 花子',
          contractPlotId: 'contract-見本 花子',
        },
      ],
    });
  });

  it('直す画面のために、更新日時・元に戻せるか・区画ごとのつながり方を返す', async () => {
    const updated_at = new Date('2027-01-01T00:00:00Z');
    const original = frame('original', { source_key: 's', parent_id: null, updated_at });
    const added = frame('added', { source_key: null, parent_id: null, updated_at });
    const split = frame('split', { source_key: null, parent_id: 'original', updated_at });
    const staff = (row: { id: string }, id: string, linked_as: string | null) => ({
      ...link(row, plot(id)),
      source: 'staff',
      linked_as,
    });
    const { prisma: edited } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [original, added, split],
      cemeteryMapFramePlot: [
        link(original, plot('p1')),
        staff(original, 'p2', 'A p2'),
        staff(original, 'p3', 'A 3'),
        staff(original, 'p4', null),
      ],
    });
    await expect(getCemeteryMapFrame(edited, 'original')).resolves.toMatchObject({
      updatedAt: '2027-01-01T00:00:00.000Z',
      undo: null,
      plots: [
        { linkSource: 'auto', needsCheck: false },
        { linkSource: 'staff', needsCheck: false },
        { linkSource: 'staff', needsCheck: true },
        { linkSource: 'staff', needsCheck: false },
      ],
    });
    await expect(getCemeteryMapFrame(edited, 'added')).resolves.toMatchObject({ undo: 'added' });
    await expect(getCemeteryMapFrame(edited, 'split')).resolves.toMatchObject({ undo: 'split' });
  });

  it.each(['gone', 'nothing'])('使っていない枠・無い枠は null（%s）', async (id) => {
    await expect(getCemeteryMapFrame(prisma, id)).resolves.toBeNull();
  });
});
