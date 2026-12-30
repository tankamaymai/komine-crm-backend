/**
 * 霊園の地図: 取り込み（架空の小さな霊園）
 */
import {
  CemeteryMapConflictError,
  importCemeteryMap,
} from '../../../src/plots/services/cemeteryMapImportService';
import { cemeteryMapFileSchema } from '../../../src/validations/cemeteryMapValidation';
import { clone, createFakeCemeteryDb } from '../../helpers/fakeCemeteryDb';

const square = (x: number, y: number) => [
  [x, y],
  [x + 10, y],
  [x + 10, y + 10],
  [x, y + 10],
];
const rawFile = () => ({
  version: 1,
  name: '見本霊園',
  width: 200,
  height: 100,
  base: [
    {
      kind: 'path',
      points: [
        [0, 50],
        [200, 50],
      ],
      width: 8,
    },
  ],
  landmarks: [{ label: '入口', at: [10, 50] }],
  sections: [
    {
      key: '1-A',
      period: '第1期',
      title: 'A',
      labelAt: [50, 20],
      plotMapIds: ['1-A'],
      areas: ['A'],
      outline: [square(0, 0)],
    },
    {
      key: '施設-見本堂',
      period: '施設',
      title: '見本堂',
      labelAt: null,
      plotMapIds: ['4-RURI'],
      areas: ['見本堂'],
      outline: [],
    },
  ],
  frames: [
    { sourceKey: 'a1', kind: 'grave', sectionKey: '1-A', label: '1', corners: square(0, 0) },
    {
      sourceKey: 'a2',
      kind: 'grave',
      sectionKey: '1-A',
      label: '2',
      corners: square(20, 0),
      unsellable: true,
    },
    {
      sourceKey: 'h',
      kind: 'facility',
      sectionKey: '施設-見本堂',
      label: null,
      corners: [...square(50, 50), [45, 55]],
    },
  ],
});
const file = (change: (raw: ReturnType<typeof rawFile>) => void = () => undefined) => {
  const raw = rawFile();
  change(raw);
  return cemeteryMapFileSchema.parse(raw);
};
const PLOTS = [
  { id: 'p1', area_name: 'A', display_number: '1', plot_number: 'x1', deleted_at: null },
  { id: 'p2', area_name: '見本堂', display_number: '1', plot_number: 'x2', deleted_at: null },
];
const APPLY = { dryRun: false };

describe('cemeteryMapFileSchema', () => {
  const broken = (change: (raw: any) => void) => {
    const raw = rawFile();
    change(raw);
    return cemeteryMapFileSchema.safeParse(raw).success;
  };
  it('正しいファイルを通す', () => expect(broken(() => undefined)).toBe(true));
  it('お墓の角が4つでなければ断る', () =>
    expect(broken((raw) => raw.frames[0].corners.pop())).toBe(false));
  it('座標が数でなければ断る', () =>
    expect(broken((raw) => (raw.frames[0].corners[0][0] = null))).toBe(false));
  it('枠の目印が重なっていれば断る', () =>
    expect(broken((raw) => (raw.frames[1].sourceKey = 'a1'))).toBe(false));
  it('知らない区の枠があれば断る', () =>
    expect(broken((raw) => (raw.frames[0].sectionKey = 'なし'))).toBe(false));
  it('区の目印が重なっていれば断る', () =>
    expect(broken((raw) => (raw.sections[1].key = '1-A'))).toBe(false));
});

describe('importCemeteryMap', () => {
  it('はじめての取り込みで、土台・枠・結びつきを作る', async () => {
    const { prisma, db } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    const result = await importCemeteryMap(prisma, file(), APPLY);

    expect(result).toMatchObject({ created: 3, updated: 0, retired: 0, kept: 0, linkedPlots: 2 });
    expect(db.cemeteryMap[0]).toMatchObject({ name: '見本霊園', width: 200, height: 100 });
    expect(
      db.cemeteryMapFrame.map((row) => [row['source_key'], row['plot_map_id'], row['unsellable']])
    ).toEqual([
      ['a1', null, false],
      ['a2', null, true],
      ['h', '4-RURI', false],
    ]);
  });

  it('同じファイルをもう一度取り込んでも何も変わらない', async () => {
    const { prisma, db, writes } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    await importCemeteryMap(prisma, file(), APPLY);
    const before = clone(db);
    writes.length = 0;

    const result = await importCemeteryMap(prisma, file(), APPLY);
    expect(result).toMatchObject({ created: 0, updated: 0, retired: 0, added: 0, removed: 0 });
    expect(writes).toEqual([]);
    expect(db).toEqual(before);
  });

  it('お試しでは何も保存せず、件数だけ返す', async () => {
    const { prisma, db } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    const result = await importCemeteryMap(prisma, file(), { dryRun: true });
    expect(result).toMatchObject({ created: 3, linkedPlots: 2 });
    expect(db.cemeteryMap).toEqual([]);
    expect(db.cemeteryMapFrame).toEqual([]);
  });

  it('変わった枠だけ直す。枠の番号（id）は変えない', async () => {
    const { prisma, db } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    await importCemeteryMap(prisma, file(), APPLY);
    const id = db.cemeteryMapFrame[0]?.['id'];

    const result = await importCemeteryMap(
      prisma,
      file((raw) => (raw.frames[0]!.label = '5')),
      APPLY
    );
    expect(result).toMatchObject({ created: 0, updated: 1, removed: 1 });
    expect(db.cemeteryMapFrame[0]).toMatchObject({ id, label: '5' });
  });

  it('ファイルから無くなった枠には使わない印を付け、戻れば復活させる', async () => {
    const { prisma, db } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    await importCemeteryMap(prisma, file(), APPLY);

    const less = await importCemeteryMap(
      prisma,
      file((raw) => raw.frames.shift()),
      APPLY
    );
    expect(less).toMatchObject({ retired: 1, removed: 1 });
    expect(db.cemeteryMapFrame).toHaveLength(3);
    expect(db.cemeteryMapFrame[0]?.['deleted_at']).toBeInstanceOf(Date);

    const back = await importCemeteryMap(prisma, file(), APPLY);
    expect(back).toMatchObject({ created: 0, updated: 1, added: 1 });
    expect(db.cemeteryMapFrame[0]?.['deleted_at']).toBeNull();
  });

  it('無くなる枠を職員が区画と結んでいれば、何も変えずに止めて一覧を出す', async () => {
    const { prisma, db } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    await importCemeteryMap(prisma, file(), APPLY);
    const link = db.cemeteryMapFramePlot.find((row) => row['physical_plot_id'] === 'p1');
    link!['source'] = 'staff';
    const before = clone(db);

    const run = importCemeteryMap(
      prisma,
      file((raw) => {
        raw.name = '別の名前';
        raw.frames.shift();
      }),
      APPLY
    );
    await expect(run).rejects.toThrow(CemeteryMapConflictError);
    await expect(run).rejects.toMatchObject({
      conflicts: [{ sourceKey: 'a1', sectionKey: '1-A', label: '1' }],
    });
    expect(db).toEqual(before);
  });

  it('職員が直した枠と、職員が作った枠には触れない', async () => {
    const { prisma, db } = createFakeCemeteryDb({ physicalPlot: PLOTS });
    await importCemeteryMap(prisma, file(), APPLY);
    db.cemeteryMapFrame[1]!['edited_by'] = 7;
    db.cemeteryMapFrame[1]!['label'] = '2-東';
    db.cemeteryMapFrame.push({
      ...db.cemeteryMapFrame[1],
      id: 'made-by-staff',
      source_key: null,
      label: '3',
    });

    const result = await importCemeteryMap(prisma, file(), APPLY);
    expect(result).toMatchObject({ created: 0, updated: 0, retired: 0, kept: 1 });
    expect(db.cemeteryMapFrame.map((row) => row['label'])).toEqual(['1', '2-東', null, '3']);
  });
});
