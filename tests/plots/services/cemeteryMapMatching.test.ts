/**
 * 霊園の地図: 枠と台帳の区画を結びつける決まり（番号はすべて架空）
 */
import {
  findCandidates,
  isAreaOf,
  labelParts,
  matchPlotsToFrames,
  type MapSection,
  type MatchFrame,
  type MatchPlot,
} from '../../../src/plots/services/cemeteryMapMatching';

const SECTIONS: MapSection[] = [
  { key: '1-A', areas: ['A'] },
  { key: '2-1', areas: ['1'] },
  { key: '4-3.0', areas: ['つながり'], prefix: '3.0-' },
  { key: '4-4.0', areas: ['つながり'], prefix: '4.0-' },
  { key: '4-番号なし', areas: [], prefix: 'x' },
  { key: '施設-見本堂', areas: ['見本堂-東', '見本堂-西'] },
];

const frame = (id: string, label: string | null, extra: Partial<MatchFrame> = {}): MatchFrame => ({
  id,
  kind: 'grave',
  sectionKey: '1-A',
  label,
  staffLinked: false,
  ...extra,
});
const plot = (
  id: string,
  displayNumber: string | null,
  extra: Partial<MatchPlot> = {}
): MatchPlot => ({
  id,
  areaName: 'A',
  displayNumber,
  plotNumber: `legacy-${id}`,
  staffLinked: false,
  ...extra,
});
const linksOf = (frames: MatchFrame[], plots: MatchPlot[]) =>
  matchPlotsToFrames(SECTIONS, frames, plots)
    .links.map((link) => `${link.frameId}=${link.plotId}`)
    .sort();

describe('labelParts', () => {
  it.each([
    ['１０　３／４、11/4', '10-3/4・11-1/4'],
    ['25/2、　26', '26,25/2'],
    ['A-6・7', 'A-6、A-7'],
    ['55 1/2', '55/2'],
    ['ａ－６', 'A-6'],
  ])('「%s」と「%s」を同じ番号とみなす', (a, b) => {
    expect(labelParts(a)).toEqual(labelParts(b));
  });

  it('分けた番号は、元の番号と別の番号とみなす', () => {
    expect(labelParts('25/2')).not.toEqual(labelParts('25'));
  });
});

describe('matchPlotsToFrames', () => {
  it('同じ区で枠と区画が一つずつの時に結ぶ', () => {
    expect(
      linksOf([frame('f1', '1'), frame('f2', '2')], [plot('p1', '1'), plot('p2', '2')])
    ).toEqual(['f1=p1', 'f2=p2']);
  });

  it('ほかの区の同じ番号とは結ばない', () => {
    expect(linksOf([frame('f1', '1', { sectionKey: '2-1' })], [plot('p1', '1')])).toEqual([]);
  });

  it('同じ番号の枠が2つある時は、どちらとも結ばない', () => {
    expect(linksOf([frame('f1', '1'), frame('f2', '1')], [plot('p1', '1')])).toEqual([]);
  });

  it('同じ番号の区画が2つある時は、どちらとも結ばない', () => {
    expect(linksOf([frame('f1', '1')], [plot('p1', '1'), plot('p2', '1')])).toEqual([]);
  });

  it('同じ番号の枠の片方を職員が結んだあとも、残りを自動で決めない', () => {
    expect(
      linksOf([frame('f1', '1', { staffLinked: true }), frame('f2', '1')], [plot('p1', '1')])
    ).toEqual([]);
  });

  it('「20・21」は、書かれた枠が全部ある時に全部と結ぶ', () => {
    expect(linksOf([frame('f20', '20'), frame('f21', '21')], [plot('p', '20・21')])).toEqual([
      'f20=p',
      'f21=p',
    ]);
  });

  it('「20・21」は、枠が一つでも足りない時はどれとも結ばない', () => {
    expect(linksOf([frame('f20', '20')], [plot('p', '20・21')])).toEqual([]);
  });

  it('「20・21」は、片方の枠がほかの区画のものなら結ばない', () => {
    expect(
      linksOf([frame('f20', '20'), frame('f21', '21')], [plot('p', '20・21'), plot('q', '20')])
    ).toEqual(['f20=q']);
  });

  it('同じ枠を2つの区画が取り合う時は、どちらとも結ばない', () => {
    expect(
      linksOf(
        [frame('f20', '20'), frame('f21', '21'), frame('f22', '22')],
        [plot('p', '20・21'), plot('q', '21・22')]
      )
    ).toEqual([]);
  });

  it('枠「18・19」に区画18と19があれば、両方と結ぶ', () => {
    expect(linksOf([frame('f', '18・19')], [plot('p18', '18'), plot('p19', '19')])).toEqual([
      'f=p18',
      'f=p19',
    ]);
  });

  it('分けた番号は元の枠と結ばない。同じ「/2」の枠があれば結ぶ', () => {
    expect(linksOf([frame('f', '25')], [plot('p', '25/2')])).toEqual([]);
    expect(linksOf([frame('f', '25/2')], [plot('p', '25/2')])).toEqual(['f=p']);
  });

  it('区画の番号の頭に区の名前が付いていても結ぶ', () => {
    expect(linksOf([frame('f', '80')], [plot('p', 'A-80')])).toEqual(['f=p']);
    expect(
      linksOf([frame('f', '90', { sectionKey: '2-1' })], [plot('p', '1-90', { areaName: '１区' })])
    ).toEqual(['f=p']);
  });

  it('同じ区名を使う区は、番号の頭で分ける', () => {
    expect(
      linksOf(
        [frame('f3', '1', { sectionKey: '4-3.0' }), frame('f4', '1', { sectionKey: '4-4.0' })],
        [
          plot('p3', '3.0-1', { areaName: 'つながり' }),
          plot('p4', '4.0-1', { areaName: 'つながり' }),
          plot('px', '1', { areaName: 'つながり' }),
        ]
      )
    ).toEqual(['f3=p3', 'f4=p4']);
  });

  it('表示番号がない時は区画番号を使う。移行用の番号は使わない', () => {
    expect(linksOf([frame('f', '7')], [plot('p', null, { plotNumber: 'A-7' })])).toEqual(['f=p']);
    expect(linksOf([frame('f', '7')], [plot('p', null, { plotNumber: 'legacy-7' })])).toEqual([]);
    expect(linksOf([frame('f', '7')], [plot('p', ' ', { plotNumber: 'A-7' })])).toEqual(['f=p']);
  });

  it('番号が空の枠は使わない', () => {
    expect(linksOf([frame('f', null)], [plot('p', '1')])).toEqual([]);
  });

  it('職員が結んだ枠と区画には触れない', () => {
    expect(linksOf([frame('f', '1', { staffLinked: true })], [plot('p', '1')])).toEqual([]);
    expect(linksOf([frame('f', '1')], [plot('p', '1', { staffLinked: true })])).toEqual([]);
  });

  it('施設の枠は、その施設の区画すべてと結ぶ', () => {
    const facility = frame('f', null, { kind: 'facility', sectionKey: '施設-見本堂' });
    expect(
      linksOf(
        [facility],
        [plot('p1', '1', { areaName: '見本堂-東' }), plot('p2', '1', { areaName: '見本堂-西' })]
      )
    ).toEqual(['f=p1', 'f=p2']);
  });

  it('結べなかった区画を返す。職員が結んだ区画は入れない', () => {
    const result = matchPlotsToFrames(
      SECTIONS,
      [frame('f', '1')],
      [plot('p1', '1'), plot('p2', '2'), plot('p3', '3', { staffLinked: true })]
    );
    expect(result.unplacedPlotIds).toEqual(['p2']);
  });
});

describe('findCandidates', () => {
  const candidates = (frames: MatchFrame[], target: MatchPlot) =>
    findCandidates(SECTIONS, frames, [target]).get(target.id);

  it.each([
    ['分けた番号は、元の番号の枠', '25/2'],
    ['頭に区の名前が付いた、分けた番号', 'A-25/2'],
    ['いくつかの番号のうちの一つ', '25・90'],
  ])('%s（%s）を候補に出す', (_, number) => {
    expect(candidates([frame('f25', '25'), frame('f26', '26')], plot('p', number))).toEqual({
      sectionKey: '1-A',
      frameIds: ['f25'],
    });
  });

  it('同じ番号の枠が二つある時は、両方を候補に出す', () => {
    expect(candidates([frame('f1', '7'), frame('f2', '7')], plot('p', '7'))?.frameIds).toEqual([
      'f1',
      'f2',
    ]);
  });

  it('同じ番号の枠を、一部だけ同じ枠より先に出す', () => {
    expect(candidates([frame('f1', '7/2'), frame('f2', '7')], plot('p', '7'))?.frameIds).toEqual([
      'f2',
      'f1',
    ]);
  });

  it('ほかの区の同じ番号は候補にしない', () => {
    expect(candidates([frame('f1', '7', { sectionKey: '2-1' })], plot('p', '7'))?.frameIds).toEqual(
      []
    );
  });

  it('区が一つに決まらない時は、候補を出さない', () => {
    expect(candidates([frame('f1', '7')], plot('p', '7', { areaName: '地図にない区' }))).toEqual({
      sectionKey: null,
      frameIds: [],
    });
  });
});

describe('isAreaOf', () => {
  it('台帳の区名の書き方の違いを吸収する', () => {
    const section = { key: '1-A', areas: ['A'] };
    expect(isAreaOf(section, 'Ａ区')).toBe(true);
    expect(isAreaOf(section, 'B')).toBe(false);
  });
});
