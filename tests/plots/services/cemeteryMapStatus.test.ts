import { frameStatus } from '../../../src/plots/services/cemeteryMapStatus';
import { overlayStatusOf } from '../../../src/plots/services/plotMapService';

const DATE = new Date('2026-12-01');

describe('overlayStatusOf（区画1件の状態）', () => {
  it.each([
    ['契約がない', [], 'vacant'],
    ['契約中がある', [{ contract_status: 'active', reservation_date: null }], 'contracted'],
    ['予約日がある', [{ contract_status: 'vacant', reservation_date: DATE }], 'reserved'],
    ['予約日のない空き', [{ contract_status: 'vacant', reservation_date: null }], 'vacant'],
    [
      '解約した契約に予約日が残っている',
      [{ contract_status: 'terminated', reservation_date: DATE }],
      'vacant',
    ],
    [
      '解約したあとに別の契約がある',
      [
        { contract_status: 'terminated', reservation_date: DATE },
        { contract_status: 'active', reservation_date: null },
      ],
      'contracted',
    ],
  ])('%s', (_name, contracts, expected) => {
    expect(overlayStatusOf(contracts)).toBe(expected);
  });
});

describe('frameStatus（枠の状態）', () => {
  it.each([
    [['contracted', 'contracted'], 'contracted'],
    [['contracted', 'reserved'], 'reserved'],
    [['contracted', 'vacant'], 'partial'],
    [['reserved', 'vacant'], 'partial'],
    [['reserved'], 'reserved'],
    [['vacant', 'vacant'], 'vacant'],
    [[], 'unlinked'],
  ] as const)('%j → %s', (plots, expected) => {
    expect(frameStatus([...plots], false)).toBe(expected);
  });

  it('売却不可の印は、契約中の区画があれば契約中を優先する', () => {
    expect(frameStatus([], true)).toBe('unsellable');
    expect(frameStatus(['vacant'], true)).toBe('unsellable');
    expect(frameStatus(['contracted'], true)).toBe('contracted');
    expect(frameStatus(['contracted', 'vacant'], true)).toBe('partial');
  });
});
