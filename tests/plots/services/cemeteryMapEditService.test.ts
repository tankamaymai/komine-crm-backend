/**
 * 霊園の地図: 職員が地図を直す（番号はすべて架空）
 */
import {
  addFrame,
  setFramePlots,
  splitFrame,
  undoFrame,
} from '../../../src/plots/services/cemeteryMapEditService';
import { importCemeteryMap } from '../../../src/plots/services/cemeteryMapImportService';
import { relinkCemeteryMap } from '../../../src/plots/services/cemeteryMapLinkService';
import { createFakeCemeteryDb } from '../../helpers/fakeCemeteryDb';

const STAFF = 5;
const READ_AT = '2027-01-01T00:00:00.000Z';
const quad = (x = 0, width = 10): Array<[number, number]> => [
  [x, 0],
  [x + width, 0],
  [x + width, 10],
  [x, 10],
];
const MAP = {
  id: 'map',
  name: '見本霊園',
  width: 200,
  height: 100,
  base: {
    shapes: [],
    landmarks: [],
    sections: [
      { key: '1-A', period: '第1期', title: 'A区', areas: ['A'], plotMapIds: [] },
      { key: '1-B', period: '第1期', title: 'B区', areas: ['B'], plotMapIds: [] },
    ],
  },
};
const frame = (id: string, label: string | null, extra = {}) => ({
  id,
  map_id: 'map',
  source_key: `source-${id}`,
  kind: 'grave',
  section_key: '1-A',
  label,
  corners: quad(),
  plot_map_id: null,
  unsellable: false,
  parent_id: null,
  edited_by: null,
  updated_at: new Date(READ_AT),
  deleted_at: null,
  ...extra,
});
const plot = (id: string, display_number: string, extra = {}) => ({
  id,
  area_name: 'A',
  display_number,
  plot_number: `legacy-${id}`,
  deleted_at: null,
  ...extra,
});
type Rows = ReturnType<typeof frame>[];

/** 取り込んで、自動の結びつきまで済んだ状態から始める */
async function setup(frames: Rows, plots: ReturnType<typeof plot>[]) {
  const fake = createFakeCemeteryDb({
    cemeteryMap: [MAP],
    cemeteryMapFrame: frames,
    physicalPlot: plots,
  });
  await relinkCemeteryMap(fake.prisma);
  const { db } = fake;
  const row = (id: string) => db.cemeteryMapFrame.find((item) => item['id'] === id);
  return {
    ...fake,
    row,
    readAt: (id: string) => (row(id)?.['updated_at'] as Date).toISOString(),
    /** 使っている枠の結びつきだけ */
    links: () =>
      db.cemeteryMapFramePlot
        .filter((link) => row(link['frame_id'])?.['deleted_at'] === null)
        .map((link) => `${link['frame_id']}=${link['physical_plot_id']}:${link['source']}`)
        .sort(),
  };
}

describe('setFramePlots', () => {
  it('未登録の区画に場所を決め、決めた人とその時の番号を残す', async () => {
    const { prisma, db, links, row } = await setup([frame('f1', '25')], [plot('p1', '25/2')]);
    await expect(
      setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p1'] }, STAFF)
    ).resolves.toEqual({ frameIds: ['f1'] });
    expect(links()).toEqual(['f1=p1:staff']);
    expect(db.cemeteryMapFramePlot[0]).toMatchObject({ created_by: STAFF, linked_as: 'A 25/2' });
    expect((row('f1')?.['updated_at'] as Date).getTime()).toBeGreaterThan(Date.parse(READ_AT));
    expect(row('f1')?.['edited_by']).toBeNull();
  });

  it('別の枠にあった区画は、新しい枠へ移す', async () => {
    const { prisma, links } = await setup([frame('f1', '1'), frame('f2', '2')], [plot('p1', '1')]);
    await setFramePlots(prisma, 'f2', { updatedAt: READ_AT, physicalPlotIds: ['p1'] }, STAFF);
    expect(links()).toEqual(['f2=p1:staff']);
  });

  it('今の場所も残すと、二つの枠にまたがる', async () => {
    const { prisma, links } = await setup([frame('f1', '1'), frame('f2', '2')], [plot('p1', '1')]);
    await setFramePlots(
      prisma,
      'f2',
      { updatedAt: READ_AT, physicalPlotIds: ['p1'], keepOthers: true },
      STAFF
    );
    expect(links()).toEqual(['f1=p1:staff', 'f2=p1:staff']);
  });

  describe('施設の枠（中の並びは地図に無いので、多くの区画をまとめてつなぐ）', () => {
    const hall = frame('hall', null, { kind: 'facility' });
    const residents = Array.from({ length: 30 }, (_, index) => plot(`p${index}`, `${index + 1}`));
    const ids = residents.map((resident) => resident.id);
    const added = plot('new', '99', { area_name: '台帳だけの区' });

    it('区画を加えても、前からの区画は自動の結びつきのまま残る', async () => {
      const { prisma, links } = await setup([hall], [...residents, added]);
      await setFramePlots(
        prisma,
        'hall',
        { updatedAt: READ_AT, physicalPlotIds: [...ids, 'new'] },
        STAFF
      );
      expect(links()).toHaveLength(31);
      expect(links().filter((link) => link.endsWith(':staff'))).toEqual(['hall=new:staff']);
    });

    it('確かめた時は、職員が決めた区画の控えだけを今の番号にする', async () => {
      const { prisma, db, links, readAt } = await setup([hall], [...residents, added]);
      const save = () =>
        setFramePlots(
          prisma,
          'hall',
          { updatedAt: readAt('hall'), physicalPlotIds: [...ids, 'new'] },
          STAFF
        );
      await save();
      const row = db.physicalPlot.find((item) => item['id'] === 'new');
      if (row) row['display_number'] = '100';
      await save();
      expect(links().filter((link) => link.endsWith(':staff'))).toEqual(['hall=new:staff']);
      expect(
        db.cemeteryMapFramePlot.find((link) => link['physical_plot_id'] === 'new')
      ).toMatchObject({ linked_as: '台帳だけの区 100' });
    });
  });

  it('お墓の枠につなげる区画は20件まで', async () => {
    const plots = Array.from({ length: 21 }, (_, index) => plot(`p${index}`, `9${index}`));
    const { prisma, links } = await setup([frame('f1', '1')], plots);
    await expect(
      setFramePlots(
        prisma,
        'f1',
        { updatedAt: READ_AT, physicalPlotIds: plots.map((item) => item.id) },
        STAFF
      )
    ).rejects.toThrow('一つの枠につなげる区画は20件までです');
    expect(links()).toEqual([]);
  });

  it('いっしょにつなぐと、前からの区画も残る。入れ替えると外れる', async () => {
    const frames = [frame('f1', '1')];
    const plots = [plot('p1', '1'), plot('p9', '9')];
    const both = await setup(frames, plots);
    await setFramePlots(
      both.prisma,
      'f1',
      { updatedAt: READ_AT, physicalPlotIds: ['p1', 'p9'] },
      STAFF
    );
    expect(both.links()).toEqual(['f1=p1:staff', 'f1=p9:staff']);

    const only = await setup(frames, plots);
    await setFramePlots(only.prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p9'] }, STAFF);
    expect(only.links()).toEqual(['f1=p9:staff']);
  });

  it('全部外すと、番号の合う区画との自動の結びつきに戻る', async () => {
    const { prisma, links, readAt } = await setup(
      [frame('f1', '1')],
      [plot('p1', '1'), plot('p9', '9')]
    );
    await setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p9'] }, STAFF);
    await setFramePlots(prisma, 'f1', { updatedAt: readAt('f1'), physicalPlotIds: [] }, STAFF);
    expect(links()).toEqual(['f1=p1:auto']);
  });

  it('一つの枠の二つの番号のうち片方を移しても、もう片方の場所は変わらない', async () => {
    const { prisma, links } = await setup(
      [frame('f1', '6・7'), frame('f2', null)],
      [plot('p6', '6'), plot('p7', '7')]
    );
    await setFramePlots(prisma, 'f2', { updatedAt: READ_AT, physicalPlotIds: ['p6'] }, STAFF);
    expect(links()).toEqual(['f1=p7:staff', 'f2=p6:staff']);
  });

  it('二つの枠にまたがる区画に別の区画を足しても、もう一方の枠は残る', async () => {
    const { prisma, links } = await setup(
      [frame('f6', '6'), frame('f7', '7')],
      [plot('p67', '6・7'), plot('p9', '9')]
    );
    await setFramePlots(
      prisma,
      'f6',
      { updatedAt: READ_AT, physicalPlotIds: ['p67', 'p9'] },
      STAFF
    );
    expect(links()).toEqual(['f6=p67:staff', 'f6=p9:staff', 'f7=p67:staff']);
  });

  it('中身を変えずに保存すると、今の番号で確かめたことになる。ほかの区画を足した時は変わらない', async () => {
    const start = async () => {
      const fake = await setup([frame('f1', '1')], [plot('p1', '1'), plot('p9', '9')]);
      await setFramePlots(fake.prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p1'] }, 3);
      fake.db.physicalPlot[0]!['display_number'] = '100';
      const save = (physicalPlotIds: string[]) =>
        setFramePlots(fake.prisma, 'f1', { updatedAt: fake.readAt('f1'), physicalPlotIds }, STAFF);
      const saved = () =>
        fake.db.cemeteryMapFramePlot.find((link) => link['physical_plot_id'] === 'p1');
      return { save, saved };
    };
    const added = await start();
    await added.save(['p1', 'p9']);
    expect(added.saved()).toMatchObject({ linked_as: 'A 1', created_by: 3 });

    const confirmed = await start();
    await confirmed.save(['p1']);
    expect(confirmed.saved()).toMatchObject({ linked_as: 'A 100', created_by: STAFF });
  });

  it('区画を持っていかれた枠は、開いたままの古い画面からは直せない', async () => {
    const { prisma, links } = await setup(
      [frame('f1', '1'), frame('f2', '2')],
      [plot('p1', '1'), plot('p9', '9')]
    );
    await setFramePlots(prisma, 'f2', { updatedAt: READ_AT, physicalPlotIds: ['p1'] }, STAFF);
    await expect(
      setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p1', 'p9'] }, STAFF)
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(links()).toEqual(['f2=p1:staff']);
  });

  it('ほかの人が先に直していたら、何も変えない', async () => {
    const { prisma, links } = await setup([frame('f1', '1'), frame('f2', '2')], [plot('p1', '1')]);
    await expect(
      setFramePlots(
        prisma,
        'f2',
        { updatedAt: '2026-12-31T00:00:00.000Z', physicalPlotIds: ['p1'] },
        STAFF
      )
    ).rejects.toMatchObject({ name: 'ConflictError' });
    expect(links()).toEqual(['f1=p1:auto']);
  });

  it('無い枠・使わない印の枠には決められない', async () => {
    const { prisma } = await setup([frame('f1', '1', { deleted_at: new Date() })], []);
    for (const id of ['f1', 'nothing']) {
      await expect(
        setFramePlots(prisma, id, { updatedAt: READ_AT, physicalPlotIds: [] }, STAFF)
      ).rejects.toMatchObject({ name: 'NotFoundError' });
    }
  });

  it('台帳に無い区画・消された区画はつなげない', async () => {
    const { prisma, links } = await setup(
      [frame('f1', '1')],
      [plot('gone', '3', { deleted_at: new Date() })]
    );
    for (const id of ['gone', 'nothing']) {
      await expect(
        setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: [id] }, STAFF)
      ).rejects.toMatchObject({ name: 'ValidationError' });
    }
    expect(links()).toEqual([]);
  });
});

describe('addFrame', () => {
  const input = { sectionKey: '1-A', label: '9', corners: quad(50), physicalPlotIds: [] };

  it('枠を足し、選んだ区画をつなぐ', async () => {
    const { prisma, row, links } = await setup([frame('f1', '1')], [plot('p8', '8')]);
    const { frameIds } = await addFrame(prisma, { ...input, physicalPlotIds: ['p8'] }, STAFF);
    expect(frameIds).toHaveLength(1);
    const [id = ''] = frameIds;
    expect(row(id)).toMatchObject({
      map_id: 'map',
      source_key: null,
      kind: 'grave',
      section_key: '1-A',
      label: '9',
      corners: quad(50),
      parent_id: null,
      edited_by: STAFF,
    });
    expect(links()).toEqual([`${id}=p8:staff`]);
  });

  it('区画を選ばなくても、番号が合えば自動で結ぶ', async () => {
    const { prisma, links } = await setup([], [plot('p9', '9')]);
    const { frameIds } = await addFrame(prisma, input, STAFF);
    expect(links()).toEqual([`${frameIds[0]}=p9:auto`]);
  });

  it('同じ番号の枠を足しても、元の枠の区画はそのまま', async () => {
    const { prisma, links } = await setup([frame('f9', '9')], [plot('p9', '9'), plot('p8', '8')]);
    const { frameIds } = await addFrame(prisma, { ...input, physicalPlotIds: ['p8'] }, STAFF);
    expect(links()).toEqual([`${frameIds[0]}=p8:staff`, 'f9=p9:staff'].sort());
  });

  it.each([
    ['地図の外', { corners: quad(195) }],
    ['つぶれた形', { corners: quad(50, 0) }],
    [
      'ねじれた形',
      {
        corners: [
          [0, 0],
          [10, 10],
          [10, 0],
          [0, 10],
        ] as Array<[number, number]>,
      },
    ],
    ['地図に無い区', { sectionKey: 'なし' }],
  ])('%sの枠は足せない', async (_, wrong) => {
    const { prisma, db } = await setup([], []);
    await expect(addFrame(prisma, { ...input, ...wrong }, STAFF)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(db.cemeteryMapFrame).toEqual([]);
  });
});

describe('splitFrame', () => {
  const part = (label: string, x: number, physicalPlotIds: string[] = []) => ({
    label,
    corners: quad(x, 5),
    physicalPlotIds,
  });

  it('元の枠を使わない印にして、分けた枠に区画を割り当てる', async () => {
    const { prisma, row, links } = await setup(
      [frame('f1', '25')],
      [plot('p1', '25'), plot('p2', '25/2')]
    );
    const { frameIds } = await splitFrame(
      prisma,
      'f1',
      { updatedAt: READ_AT, parts: [part('25', 0, ['p1']), part('25/2', 5)] },
      STAFF
    );
    const [a = '', b = ''] = frameIds;
    expect(row('f1')).toMatchObject({ edited_by: STAFF, deleted_at: expect.any(Date) });
    expect(row(a)).toMatchObject({ parent_id: 'f1', section_key: '1-A', label: '25' });
    expect(row(b)).toMatchObject({ parent_id: 'f1', source_key: null, edited_by: STAFF });
    expect(links()).toEqual([`${a}=p1:staff`, `${b}=p2:auto`].sort());
  });

  it('つながっていた区画の行き先が無い時は、番号を示して止める', async () => {
    const { prisma, row } = await setup([frame('f1', '25')], [plot('p1', '25')]);
    await expect(
      splitFrame(prisma, 'f1', { updatedAt: READ_AT, parts: [part('26', 0), part('27', 5)] }, STAFF)
    ).rejects.toMatchObject({ name: 'ValidationError', message: expect.stringContaining('25') });
    expect(row('f1')?.['deleted_at']).toBeNull();
  });

  it('二つの枠にまたがる区画は、分けていない方の枠に残る', async () => {
    const { prisma, links } = await setup(
      [frame('f6', '6'), frame('f7', '7')],
      [plot('p67', '6・7')]
    );
    const { frameIds } = await splitFrame(
      prisma,
      'f6',
      { updatedAt: READ_AT, parts: [part('6-甲', 0, ['p67']), part('6-乙', 5)] },
      STAFF
    );
    expect(links()).toEqual([`${frameIds[0]}=p67:staff`, 'f7=p67:staff'].sort());
  });

  it('施設の枠は分けられない', async () => {
    const { prisma } = await setup([frame('f1', null, { kind: 'facility' })], []);
    await expect(
      splitFrame(prisma, 'f1', { updatedAt: READ_AT, parts: [part('1', 0), part('2', 5)] }, STAFF)
    ).rejects.toMatchObject({ name: 'ValidationError' });
  });

  it('地図を取り込み直しても、分けたまま残る', async () => {
    const { prisma, row, links } = await setup([frame('f1', '25')], [plot('p1', '25')]);
    const { frameIds } = await splitFrame(
      prisma,
      'f1',
      { updatedAt: READ_AT, parts: [part('25', 0, ['p1']), part('26', 5)] },
      STAFF
    );
    const { sections } = MAP.base;
    await importCemeteryMap(
      prisma,
      {
        version: 1,
        name: MAP.name,
        width: 200,
        height: 100,
        base: [],
        landmarks: [],
        sections: sections.map((item) => ({ ...item, labelAt: null, outline: [] })),
        frames: [
          {
            sourceKey: 'source-f1',
            kind: 'grave',
            sectionKey: '1-A',
            label: '25',
            corners: quad(),
            unsellable: false,
          },
        ],
      },
      { dryRun: false }
    );
    expect(row('f1')?.['deleted_at']).not.toBeNull();
    expect(links()).toEqual([`${frameIds[0]}=p1:staff`]);
  });
});

describe('undoFrame', () => {
  it('足した枠は使わない印にし、移した区画は元の番号の枠に戻る', async () => {
    const { prisma, row, links, readAt } = await setup([frame('f1', '1')], [plot('p1', '1')]);
    const {
      frameIds: [id = ''],
    } = await addFrame(
      prisma,
      { sectionKey: '1-A', label: '1', corners: quad(50), physicalPlotIds: ['p1'] },
      STAFF
    );
    await expect(undoFrame(prisma, id, readAt(id), STAFF)).resolves.toEqual({ frameIds: [] });
    expect(row(id)?.['deleted_at']).not.toBeNull();
    expect(links()).toEqual(['f1=p1:auto']);
  });

  it('分けた枠は兄弟ごと使わない印にし、元の枠と職員の結びつきを戻す', async () => {
    const { prisma, row, links, readAt } = await setup(
      [frame('f1', '25')],
      [plot('p9', '9'), plot('p8', '8')]
    );
    await setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p9'] }, STAFF);
    const { frameIds } = await splitFrame(
      prisma,
      'f1',
      {
        updatedAt: readAt('f1'),
        parts: [
          { label: 'a', corners: quad(0, 5), physicalPlotIds: ['p9'] },
          { label: 'b', corners: quad(5, 5), physicalPlotIds: ['p8'] },
        ],
      },
      STAFF
    );
    const [a = '', b = ''] = frameIds;
    await expect(undoFrame(prisma, b, readAt(b), STAFF)).resolves.toEqual({ frameIds: ['f1'] });
    expect(row('f1')).toMatchObject({ deleted_at: null, edited_by: null });
    expect(row(a)?.['deleted_at']).not.toBeNull();
    expect(row(b)?.['deleted_at']).not.toBeNull();
    expect(links()).toEqual(['f1=p9:staff']);
  });

  it('分けた後に別の場所へ移した区画は、元に戻しても移した先に残る', async () => {
    const { prisma, links, readAt } = await setup(
      [frame('f1', '25'), frame('f2', '30')],
      [plot('p9', '9')]
    );
    await setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p9'] }, STAFF);
    const {
      frameIds: [a = ''],
    } = await splitFrame(
      prisma,
      'f1',
      {
        updatedAt: readAt('f1'),
        parts: [
          { label: 'a', corners: quad(0, 5), physicalPlotIds: ['p9'] },
          { label: 'b', corners: quad(5, 5), physicalPlotIds: [] },
        ],
      },
      STAFF
    );
    await setFramePlots(prisma, 'f2', { updatedAt: READ_AT, physicalPlotIds: ['p9'] }, STAFF);
    await undoFrame(prisma, a, readAt(a), STAFF);
    expect(links()).toEqual(['f2=p9:staff']);
  });

  it('元からある枠は消せない', async () => {
    const { prisma, row } = await setup([frame('f1', '1')], []);
    await expect(undoFrame(prisma, 'f1', READ_AT, STAFF)).rejects.toMatchObject({
      name: 'ValidationError',
    });
    expect(row('f1')?.['deleted_at']).toBeNull();
  });

  it('兄弟がさらに分かれている時は、内側を先に戻すよう伝える', async () => {
    const inner = { source_key: null, edited_by: STAFF };
    const { prisma } = await setup(
      [
        frame('f1', '1', { deleted_at: new Date(), edited_by: STAFF }),
        frame('a', 'a', { ...inner, parent_id: 'f1' }),
        frame('b', 'b', { ...inner, parent_id: 'f1', deleted_at: new Date() }),
        frame('b1', 'b1', { ...inner, parent_id: 'b' }),
        frame('b2', 'b2', { ...inner, parent_id: 'b' }),
      ],
      []
    );
    await expect(undoFrame(prisma, 'a', READ_AT, STAFF)).rejects.toMatchObject({
      name: 'ConflictError',
    });
    await expect(undoFrame(prisma, 'b1', READ_AT, STAFF)).resolves.toEqual({ frameIds: ['b'] });
  });

  it('二段奥で分かれている時も、外側を先に戻させない', async () => {
    const gone = { source_key: null, edited_by: STAFF, deleted_at: new Date() };
    const { prisma } = await setup(
      [
        frame('f1', '1', { deleted_at: new Date(), edited_by: STAFF }),
        frame('a', 'a', { source_key: null, parent_id: 'f1' }),
        frame('b', 'b', { ...gone, parent_id: 'f1' }),
        frame('b1', 'b1', { ...gone, parent_id: 'b' }),
        frame('b2', 'b2', { ...gone, parent_id: 'b' }),
        frame('b1x', 'b1x', { source_key: null, parent_id: 'b1' }),
        frame('b2x', 'b2x', { source_key: null, parent_id: 'b2' }),
      ],
      []
    );
    await expect(undoFrame(prisma, 'a', READ_AT, STAFF)).rejects.toMatchObject({
      name: 'ConflictError',
    });
  });

  it('分けた枠どうしで区画を移したあとでも、元に戻すと元の枠につながる', async () => {
    const { prisma, links, readAt } = await setup([frame('f1', '25')], [plot('p9', '9')]);
    await setFramePlots(prisma, 'f1', { updatedAt: READ_AT, physicalPlotIds: ['p9'] }, STAFF);
    const {
      frameIds: [, b = ''],
    } = await splitFrame(
      prisma,
      'f1',
      {
        updatedAt: readAt('f1'),
        parts: [
          { label: 'a', corners: quad(0, 5), physicalPlotIds: ['p9'] },
          { label: 'b', corners: quad(5, 5), physicalPlotIds: [] },
        ],
      },
      STAFF
    );
    await setFramePlots(prisma, b, { updatedAt: readAt(b), physicalPlotIds: ['p9'] }, STAFF);
    expect(links()).toEqual([`${b}=p9:staff`]);
    await undoFrame(prisma, b, readAt(b), STAFF);
    expect(links()).toEqual(['f1=p9:staff']);
  });
});
