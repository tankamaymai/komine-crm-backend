import { ENVELOPE_BASE_PAGES, ENVELOPE_LETTER_PAGES, type PermitPage } from '@komine/types';

import {
  ENVELOPE_BASE_LOGO,
  ENVELOPE_LOGO_GAP_PT,
  layoutEnvelopePages,
  pickEnvelopeAdjust,
} from '../../src/documents/envelopeLayout';

const MM = 72 / 25.4;
const LOGO_LIMIT = ENVELOPE_BASE_LOGO.top + ENVELOPE_LOGO_GAP_PT;

const fieldOf = (pages: readonly PermitPage[], id: string) =>
  pages[0]!.fields.find((f) => f.id === id)!;

/** 最後の文字の下端（用紙の下から何ptか） */
const bottomOf = (pages: readonly PermitPage[], id: string, value: string) => {
  const f = fieldOf(pages, id);
  return f.y - (Array.from(value).length - 1) * f.lineHeight! - f.fontSize;
};

describe('封筒の宛名がロゴや紙の端に重ならない', () => {
  it('短い宛名と住所は、今までの位置と大きさのまま', () => {
    const data = {
      recipientName: '見本 太郎 様',
      recipientAddress: '見本県見本市見本区見本町',
      recipientAddress2: '1丁目2番3号',
    };
    expect(layoutEnvelopePages(ENVELOPE_BASE_PAGES, data).pages).toEqual(ENVELOPE_BASE_PAGES);
    expect(layoutEnvelopePages(ENVELOPE_LETTER_PAGES, data).pages).toEqual(ENVELOPE_LETTER_PAGES);
  });

  it('封筒大で少し長い名前は、字の大きさを変えずに字の間を詰めてロゴの上に収める', () => {
    const name = '見本田 太一郎 様';
    const { pages, shrunkIds, overflowIds } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: name,
    });
    expect(fieldOf(pages, 'recipientName').fontSize).toBe(28);
    expect(bottomOf(pages, 'recipientName', name)).toBeGreaterThanOrEqual(LOGO_LIMIT - 0.01);
    expect(shrunkIds).toEqual(['recipientName']);
    expect(overflowIds).toEqual([]);
  });

  it('封筒大で長い会社名は、字を小さくしてロゴの上に収める', () => {
    const name = '株式会社見本サービスセンター 様';
    const { pages, overflowIds } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: name,
    });
    expect(fieldOf(pages, 'recipientName').fontSize).toBeLessThan(28);
    expect(bottomOf(pages, 'recipientName', name)).toBeGreaterThanOrEqual(LOGO_LIMIT - 0.01);
    expect(overflowIds).toEqual([]);
  });

  it('封筒書で長い会社名は、紙の下で切れない', () => {
    const name = '株式会社見本サービスセンター 様';
    const { pages } = layoutEnvelopePages(ENVELOPE_LETTER_PAGES, { recipientName: name });
    expect(bottomOf(pages, 'recipientName', name)).toBeGreaterThan(20);
  });

  it('10ptまで小さくしても入らない長さは、入りきらないと知らせる', () => {
    const { overflowIds } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: '見'.repeat(40),
    });
    expect(overflowIds).toEqual(['recipientName']);
  });

  it('ロゴの横を通る住所は、ロゴの高さでは縮めない', () => {
    const address = '見本県見本市見本区見本中央町東1234-56';
    const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, { recipientAddress: address });
    expect(pages).toEqual(ENVELOPE_BASE_PAGES);
  });

  it('元の型定義は書き換えない', () => {
    const before = JSON.stringify(ENVELOPE_BASE_PAGES);
    layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: '見'.repeat(20),
      envelopeNameRightMm: '10',
    });
    expect(JSON.stringify(ENVELOPE_BASE_PAGES)).toBe(before);
  });
});

describe('封筒の位置と大きさの調整', () => {
  const name = '見本 太郎 様';

  it('宛名を下へ5mm、左へ10mm、80%にできる（郵便番号と住所は動かない）', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: name,
      envelopeNameDownMm: '5',
      envelopeNameRightMm: '-10',
      envelopeNameSizePercent: '80',
    });
    const field = fieldOf(pages, 'recipientName');
    expect(field.x).toBeCloseTo(360 - 10 * MM, 5);
    expect(field.y).toBeCloseTo(820 - 5 * MM, 5);
    expect(field.fontSize).toBeCloseTo(28 * 0.8, 5);
    expect(field.lineHeight).toBeCloseTo(40 * 0.8, 5);
    const others = (p: readonly PermitPage[]) =>
      p[0]!.fields.filter((f) => f.id !== 'recipientName');
    expect(others(pages)).toEqual(others(ENVELOPE_BASE_PAGES));
  });

  it('住所の調整は2列とも一緒に動く', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_LETTER_PAGES, {
      recipientAddress: '見本県見本市',
      recipientAddress2: '1丁目2番3号',
      envelopeAddressDownMm: '10',
      envelopeAddressRightMm: '-5',
    });
    expect(fieldOf(pages, 'recipientAddress').y).toBeCloseTo(590 - 10 * MM, 5);
    expect(fieldOf(pages, 'recipientAddress2').y).toBeCloseTo(570 - 10 * MM, 5);
    expect(fieldOf(pages, 'recipientAddress').x).toBeCloseTo(300 - 5 * MM, 5);
    expect(fieldOf(pages, 'recipientAddress2').x).toBeCloseTo(268 - 5 * MM, 5);
  });

  it('下へ動かしても大きくしても、ロゴには重ならない', () => {
    const { pages, overflowIds } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: name,
      envelopeNameDownMm: '40',
      envelopeNameSizePercent: '200',
    });
    expect(bottomOf(pages, 'recipientName', name)).toBeGreaterThanOrEqual(LOGO_LIMIT - 0.01);
    expect(overflowIds).toEqual([]);
  });

  it('自動で小さくなった宛名も、80%にすればさらに小さくなる', () => {
    const long = '株式会社見本サービスセンター 様';
    const size = (percent: string) =>
      fieldOf(
        layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
          recipientName: long,
          envelopeNameSizePercent: percent,
        }).pages,
        'recipientName'
      ).fontSize;
    expect(size('80')).toBeCloseTo(size('100') * 0.8, 5);
  });

  it('ロゴの左へよければ、長い宛名も元の大きさのまま下まで使える', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: '株式会社見本サービスセンター 様',
      envelopeNameRightMm: '-75',
    });
    expect(fieldOf(pages, 'recipientName').fontSize).toBe(28);
  });

  it('大きく動かしても、文字は紙の外へ出ない', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_LETTER_PAGES, {
      recipientName: name,
      recipientAddress: '見本県見本市',
      envelopeNameRightMm: '-80',
      envelopeAddressRightMm: '80',
      envelopeAddressDownMm: '-50',
    });
    const page = pages[0]!;
    const nameField = fieldOf(pages, 'recipientName');
    const address = fieldOf(pages, 'recipientAddress');
    expect(nameField.x - nameField.fontSize / 2).toBeGreaterThan(0);
    expect(address.x + address.fontSize / 2).toBeLessThan(page.widthPt);
    expect(address.y).toBeLessThan(page.heightPt);
  });
});

describe('宛名を2行にする', () => {
  const company = '株式会社見本';
  const person = '見本 太郎 様';
  const two = { recipientName: company, recipientName2: person };

  it('2行目が空なら欄は増えず、今までの位置と大きさのまま', () => {
    const data = { recipientName: person, recipientName2: '  ' };
    expect(layoutEnvelopePages(ENVELOPE_BASE_PAGES, data).pages).toEqual(ENVELOPE_BASE_PAGES);
  });

  it('会社名は右の列に少し小さく、お名前は左の列に1文字分下げて置く', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, two);
    const first = fieldOf(pages, 'recipientName');
    const second = fieldOf(pages, 'recipientName2');
    expect(first.x).toBeCloseTo(381, 5);
    expect(second.x).toBeCloseTo(339, 5);
    expect(first.fontSize).toBeCloseTo(22.4, 5);
    expect(second.fontSize).toBe(28);
    expect(first.y).toBe(820);
    expect(second.y).toBe(792);
    expect(second.direction).toBe('vertical');
    expect(second.label).toBe('宛名（2行目）');
  });

  it('1行目も「様」で終わるとき（ご夫婦など）は、同じ大きさ・同じ高さ', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: '見本 太郎 様',
      recipientName2: '花子 様',
    });
    const first = fieldOf(pages, 'recipientName');
    const second = fieldOf(pages, 'recipientName2');
    expect(first.fontSize).toBe(second.fontSize);
    expect(first.y).toBe(second.y);
  });

  it('長い会社名とお名前は、2行ともロゴの上に収める', () => {
    const data = {
      recipientName: '株式会社見本サービスセンター北九州支店',
      recipientName2: '営業部長 見本 太郎 様',
    };
    const { pages, overflowIds } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, data);
    expect(bottomOf(pages, 'recipientName', data.recipientName)).toBeGreaterThanOrEqual(
      LOGO_LIMIT - 0.01
    );
    expect(bottomOf(pages, 'recipientName2', data.recipientName2)).toBeGreaterThanOrEqual(
      LOGO_LIMIT - 0.01
    );
    expect(overflowIds).toEqual([]);
  });

  it.each(['50', '100', '200'])(
    '大きさ%s%%でも、2つの列は重ならない',
    (envelopeNameSizePercent) => {
      for (const source of [ENVELOPE_BASE_PAGES, ENVELOPE_LETTER_PAGES]) {
        for (const envelopeNameRightMm of ['-80', '0', '80']) {
          const { pages } = layoutEnvelopePages(source, {
            ...two,
            envelopeNameSizePercent,
            envelopeNameRightMm,
          });
          const first = fieldOf(pages, 'recipientName');
          const second = fieldOf(pages, 'recipientName2');
          expect(first.x - second.x).toBeGreaterThanOrEqual((first.widthPt! + second.widthPt!) / 2);
          expect(second.x - second.fontSize / 2).toBeGreaterThan(0);
          expect(first.x + first.fontSize / 2).toBeLessThan(pages[0]!.widthPt);
        }
      }
    }
  );

  it('字を大きくすると、画面の欄の幅も広がる（文字が欠けない）', () => {
    const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, {
      recipientName: '見本 様',
      envelopeNameSizePercent: '200',
    });
    const name = fieldOf(pages, 'recipientName');
    expect(name.widthPt!).toBeGreaterThan(name.fontSize);
  });
});

describe('調整の値の受け取り', () => {
  it('数字として読めるものだけを、決めた範囲に収めて残す', () => {
    expect(
      pickEnvelopeAdjust({
        envelopeNameSizePercent: '80',
        envelopeNameDownMm: 5,
        envelopeNameRightMm: 'abc',
        envelopeAddressSizePercent: '9999',
        envelopeAddressDownMm: '',
        recipientName: '見本 太郎 様',
      })
    ).toEqual({
      envelopeNameSizePercent: '80',
      envelopeNameDownMm: '5',
      envelopeAddressSizePercent: '200',
    });
  });

  it('データが無くても落ちない', () => {
    expect(pickEnvelopeAdjust(undefined)).toEqual({});
    expect(pickEnvelopeAdjust(null)).toEqual({});
  });
});
