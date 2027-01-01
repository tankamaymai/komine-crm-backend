/**
 * 霊園の地図: 結びつきの保存（番号はすべて架空）
 */
import {
  relinkCemeteryMap,
  relinkCemeteryMapSafely,
} from '../../../src/plots/services/cemeteryMapLinkService';
import { createFakeCemeteryDb } from '../../helpers/fakeCemeteryDb';

const MAP = {
  id: 'map',
  base: { shapes: [], landmarks: [], sections: [{ key: '1-A', areas: ['A'] }] },
};
const frame = (id: string, label: string | null, extra = {}) => ({
  id,
  map_id: 'map',
  kind: 'grave',
  section_key: '1-A',
  label,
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
const link = (frame_id: string, physical_plot_id: string, source = 'auto') => ({
  frame_id,
  physical_plot_id,
  source,
});
const links = (db: { cemeteryMapFramePlot: Array<Record<string, unknown>> }) =>
  db.cemeteryMapFramePlot
    .map((row) => `${row['frame_id']}=${row['physical_plot_id']}:${row['source']}`)
    .sort();

describe('relinkCemeteryMap', () => {
  it('使わない印の枠に残った職員の結びつきは、場所が決まったとは数えない', async () => {
    const { prisma, db } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [frame('old', '1', { deleted_at: new Date() }), frame('f1', '1')],
      physicalPlot: [plot('p1', '1')],
      cemeteryMapFramePlot: [link('old', 'p1', 'staff')],
    });
    await relinkCemeteryMap(prisma);
    expect(links(db)).toEqual(['f1=p1:auto', 'old=p1:staff']);
  });

  it('地図がまだない時は何もしない', async () => {
    const { prisma, writes } = createFakeCemeteryDb({ physicalPlot: [plot('p1', '1')] });
    await expect(relinkCemeteryMap(prisma)).resolves.toBeNull();
    expect(writes).toEqual([]);
  });

  it('足りない結びつきを足し、合わなくなった結びつきを外す', async () => {
    const { prisma, db } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [frame('f1', '1'), frame('f2', '2')],
      physicalPlot: [plot('p1', '1'), plot('p2', '9')],
      cemeteryMapFramePlot: [link('f2', 'p2')],
    });
    await expect(relinkCemeteryMap(prisma)).resolves.toEqual({
      linkedPlots: 1,
      added: 1,
      removed: 1,
      unplaced: 1,
    });
    expect(links(db)).toEqual(['f1=p1:auto']);
  });

  it('変わる所がなければ書き込まない', async () => {
    const { prisma, writes } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [frame('f1', '1')],
      physicalPlot: [plot('p1', '1')],
      cemeteryMapFramePlot: [link('f1', 'p1')],
    });
    await relinkCemeteryMap(prisma);
    expect(writes).toEqual([]);
  });

  it('職員が決めた結びつきは、番号が合わなくても残す', async () => {
    const { prisma, db } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [frame('f1', '1'), frame('f2', '2')],
      physicalPlot: [plot('p1', '1'), plot('p2', '2')],
      cemeteryMapFramePlot: [link('f1', 'p2', 'staff')],
    });
    await relinkCemeteryMap(prisma);
    expect(links(db)).toEqual(['f1=p2:staff']);
  });

  it('台帳から消された区画と、使わない印の枠は結ばず、前の結びつきも外す', async () => {
    const gone = new Date();
    const { prisma, db } = createFakeCemeteryDb({
      cemeteryMap: [MAP],
      cemeteryMapFrame: [frame('f1', '1'), frame('f2', '2', { deleted_at: gone })],
      physicalPlot: [plot('p1', '1', { deleted_at: gone }), plot('p2', '2')],
      cemeteryMapFramePlot: [link('f1', 'p1'), link('f2', 'p2')],
    });
    await relinkCemeteryMap(prisma);
    expect(links(db)).toEqual([]);
  });
});

describe('relinkCemeteryMapSafely', () => {
  it('失敗しても例外を投げない（区画の登録を失敗にしない）', async () => {
    await expect(relinkCemeteryMapSafely({} as never)).resolves.toBeUndefined();
  });
});
