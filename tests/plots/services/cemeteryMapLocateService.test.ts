/**
 * 霊園の地図: 契約のお墓がどこにあるか（番号・名前はすべて架空）
 */
import { locateContractPlot } from '../../../src/plots/services/cemeteryMapLocateService';

const TODAY = new Date('2026-12-31T00:00:00Z');
const sections = [
  { key: '1-A', period: '第1期', title: 'A区', areas: ['A'], plotMapIds: ['1-A'] },
  { key: '4-1', period: '第4期', title: '一の区', areas: ['共通'], plotMapIds: [] },
  { key: '4-2', period: '第4期', title: '二の区', areas: ['共通'], plotMapIds: [] },
];
const frame = (id: string, extra = {}) => ({
  id,
  map_id: 'map',
  kind: 'grave',
  section_key: '1-A',
  plot_map_id: null,
  ...extra,
});
const contract = (extra: Record<string, unknown> = {}, areaName = 'A') => ({
  id: 'contract',
  contract_status: 'active',
  reservation_date: null,
  saleContractRoles: [{ customer: { name: '見本 花子' } }],
  collectiveBurial: null,
  physicalPlot: { id: 'plot', area_name: areaName, plot_number: 'legacy-1', display_number: '1' },
  ...extra,
});

function setup(row: unknown, frames: unknown[] = []) {
  const findLinks = jest.fn(async () => frames.map((item) => ({ frame: item })));
  const findContract = jest.fn(async () => row);
  const prisma = {
    contractPlot: { findFirst: findContract },
    cemeteryMap: { findFirst: jest.fn(async () => ({ id: 'map', base: { sections } })) },
    cemeteryMapFramePlot: { findMany: findLinks },
    sectionNameMaster: { findMany: jest.fn(async () => [{ name: 'A', period: '第1期' }]) },
  };
  return {
    locate: () => locateContractPlot(prisma as any, 'contract', TODAY),
    findLinks,
    findContract,
  };
}

describe('locateContractPlot', () => {
  it('結びついた枠と、案内に使う名前・番号を返す', async () => {
    const { locate, findLinks } = setup(contract(), [frame('f1')]);
    expect(await locate()).toEqual({
      contractPlotId: 'contract',
      physicalPlotId: 'plot',
      state: 'placed',
      status: 'contracted',
      contractorName: '見本 花子',
      period: '第1期',
      sectionTitle: 'A区',
      plotNumber: 'legacy-1',
      displayNumber: '1',
      frameIds: ['f1'],
      sectionKey: '1-A',
      facility: false,
      plotMapId: null,
      burialDue: false,
    });
    expect(findLinks).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { physical_plot_id: 'plot', frame: { deleted_at: null, map_id: 'map' } },
      })
    );
  });

  it('複数の枠を使うお墓は、枠をすべて返す', async () => {
    const { locate } = setup(contract(), [frame('f1'), frame('f2')]);
    expect((await locate())?.frameIds).toEqual(['f1', 'f2']);
  });

  it('施設の中なら、施設の区画図も返す', async () => {
    const { locate } = setup(contract(), [frame('hall', { kind: 'facility', plot_map_id: '4-X' })]);
    expect(await locate()).toMatchObject({ facility: true, plotMapId: '4-X', frameIds: ['hall'] });
  });

  it('場所が未登録なら枠を返さず、区が一つに決まる時だけ区を返す', async () => {
    expect(await setup(contract()).locate()).toMatchObject({
      state: 'unplaced',
      frameIds: [],
      sectionKey: '1-A',
      sectionTitle: 'A区',
    });
    expect(await setup(contract({}, '共通')).locate()).toMatchObject({
      state: 'unplaced',
      sectionKey: null,
      sectionTitle: '共通',
      period: 'その他',
    });
  });

  it('解約済みのお墓は、枠があっても場所を返さない', async () => {
    const { locate } = setup(contract({ contract_status: 'terminated' }), [frame('f1')]);
    expect(await locate()).toMatchObject({ state: 'terminated', frameIds: [], sectionKey: null });
  });

  it('予約と空きを見分ける', async () => {
    const reserved = contract({ contract_status: 'vacant', reservation_date: TODAY });
    expect((await setup(reserved, [frame('f1')]).locate())?.status).toBe('reserved');
    const vacant = contract({ contract_status: 'vacant', saleContractRoles: [] });
    expect(await setup(vacant, [frame('f1')]).locate()).toMatchObject({
      status: 'vacant',
      contractorName: null,
    });
  });

  it.each([
    ['2026-12-30', null, true],
    ['2026-12-31', null, true],
    ['2027-01-01', null, false],
    ['2026-12-30', TODAY, false],
  ])('合祀の予定日 %s（削除 %s）→ 過ぎた %s', async (date, deleted_at, expected) => {
    const row = contract({
      collectiveBurial: { billing_scheduled_date: new Date(`${date}T00:00:00Z`), deleted_at },
    });
    expect((await setup(row, [frame('f1')]).locate())?.burialDue).toBe(expected);
  });

  it('契約が無い、または削除済みなら null', async () => {
    const { locate, findContract } = setup(null);
    expect(await locate()).toBeNull();
    expect(findContract).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'contract', deleted_at: null, physicalPlot: { deleted_at: null } },
      })
    );
  });

  it('枠の区に台帳の区が含まれない時は、台帳の区名で案内する', async () => {
    const { locate } = setup(contract({}, '別の区'), [frame('f1')]);
    expect(await locate()).toMatchObject({
      state: 'placed',
      sectionTitle: '別の区',
      sectionKey: '1-A',
      frameIds: ['f1'],
    });
  });
});
