/**
 * 封筒の宛名・住所の位置と大きさを決める。
 *
 * - 文字数が多いときは、字の間を詰め、それでも足りなければ字を小さくして、
 *   ロゴや紙の端に重ならないようにする。
 * - 画面で選んだ「大きさ・上下・左右」の調整を反映する。
 * - 宛名の2行目があれば、右の列に1行目、左の列に2行目を置く。
 *
 * 画面（komine-crm-frontend の src/lib/envelope-layout.ts）も同じ計算でプレビューを出す。
 * 片方だけ直すと、画面の見た目と刷った位置がずれるので、必ず両方を直すこと。
 */
import { ENVELOPE_BASE_PAGES, type PermitField, type PermitPage } from '@komine/types';

const PT_PER_MM = 72 / 25.4;

/** 封筒大の実物は角形2号（24 × 33.2cm）。台紙の絵（B4）の左上に写っている */
export const ENVELOPE_BASE_PAPER = {
  widthPt: 240 * PT_PER_MM,
  heightPt: 332 * PT_PER_MM,
} as const;

/** 封筒大の台紙に刷ってあるロゴ・社名・住所の範囲（pt・左下が原点）。台紙の絵を測った値 */
export const ENVELOPE_BASE_LOGO = { left: 198, right: 484, bottom: 147, top: 495 } as const;
/** ロゴと文字のあいだに空ける幅（約3.5mm） */
export const ENVELOPE_LOGO_GAP_PT = 10;

/** 紙の端に空ける幅（約5mm）。下は切れやすいので約8mm */
const PAGE_EDGE_PT = 14;
const PAGE_BOTTOM_PT = 24;
/** 字の間を詰める限度（字の大きさに対する送りの割合） */
const MIN_LINE_RATIO = 1.1;
/** 自動で小さくする限度 */
const MIN_FONT_PT = 10;
/** 計算の端数で「入らない」と判定しないための余裕 */
const EPSILON = 1e-6;
/** 2行の宛名で、会社名の行をお名前より小さくする割合 */
const COMPANY_SIZE_RATIO = 0.8;
/** 2行の宛名の、列と列の中心の間（お名前の字の大きさに対する割合） */
const NAME_PITCH_RATIO = 1.5;

export const ENVELOPE_ADJUST_LIMITS = {
  sizePercent: { min: 50, max: 200, initial: 100 },
  downMm: { min: -50, max: 50, initial: 0 },
  rightMm: { min: -80, max: 80, initial: 0 },
} as const;

type AdjustKind = keyof typeof ENVELOPE_ADJUST_LIMITS;

/** 調整の値を入れる項目の名前。書類の保存データに文字として入る */
export const ENVELOPE_ADJUST_KEYS = {
  name: {
    sizePercent: 'envelopeNameSizePercent',
    downMm: 'envelopeNameDownMm',
    rightMm: 'envelopeNameRightMm',
  },
  address: {
    sizePercent: 'envelopeAddressSizePercent',
    downMm: 'envelopeAddressDownMm',
    rightMm: 'envelopeAddressRightMm',
  },
} as const;

type AdjustGroup = keyof typeof ENVELOPE_ADJUST_KEYS;

const GROUP_OF_FIELD: Readonly<Record<string, AdjustGroup>> = {
  recipientName: 'name',
  recipientName2: 'name',
  recipientAddress: 'address',
  recipientAddress2: 'address',
};

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), max);

function readAdjust(data: Record<string, unknown>, key: string, kind: AdjustKind): number | null {
  const raw = data[key];
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  const { min, max } = ENVELOPE_ADJUST_LIMITS[kind];
  return clamp(value, min, max);
}

/** 受け取ったデータから、調整の値だけを範囲内に直して取り出す */
export function pickEnvelopeAdjust(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null) return {};
  const picked: Record<string, string> = {};
  for (const keys of Object.values(ENVELOPE_ADJUST_KEYS)) {
    for (const [kind, key] of Object.entries(keys)) {
      const value = readAdjust(raw as Record<string, unknown>, key, kind as AdjustKind);
      if (value !== null) picked[key] = String(value);
    }
  }
  return picked;
}

interface ColumnFit {
  size: number;
  lineHeight: number;
  overflow: boolean;
}

/** count 文字が available の高さに入るよう、字の間 → 字の大きさの順に縮める */
function fitColumn(count: number, size: number, lineHeight: number, available: number): ColumnFit {
  const gaps = Math.max(count - 1, 0);
  if (gaps * lineHeight + size <= available + EPSILON) {
    return { size, lineHeight, overflow: false };
  }
  if (gaps > 0) {
    const tightened = (available - size) / gaps;
    if (tightened >= size * MIN_LINE_RATIO) {
      return { size, lineHeight: tightened, overflow: false };
    }
  }
  const smaller = available / (gaps * MIN_LINE_RATIO + 1);
  const floor = Math.min(MIN_FONT_PT, size);
  if (smaller >= floor) {
    return { size: smaller, lineHeight: smaller * MIN_LINE_RATIO, overflow: false };
  }
  return { size: floor, lineHeight: floor * MIN_LINE_RATIO, overflow: true };
}

const isEnvelopeBase = (page: PermitPage): boolean =>
  page.baseFile === ENVELOPE_BASE_PAGES[0]?.baseFile;

/** この列の文字が使える下の限度（pt） */
function bottomLimit(page: PermitPage, x: number, halfWidth: number): number {
  if (!isEnvelopeBase(page)) return PAGE_BOTTOM_PT;
  const overLogo =
    x + halfWidth > ENVELOPE_BASE_LOGO.left - ENVELOPE_LOGO_GAP_PT &&
    x - halfWidth < ENVELOPE_BASE_LOGO.right + ENVELOPE_LOGO_GAP_PT;
  // 台紙の紙は封筒より大きいので、ロゴを避けた列もロゴの下端までにする
  return overLogo ? ENVELOPE_BASE_LOGO.top + ENVELOPE_LOGO_GAP_PT : ENVELOPE_BASE_LOGO.bottom;
}

/** 置く前の欄。2行の宛名は、真ん中からのずれと下げる量を持つ */
interface Column {
  field: PermitField;
  /** 調整する前の列の中心（2行のときは2列の真ん中） */
  centerX: number;
  /** 真ん中から列の中心までの距離。右が正 */
  offset: number;
  /** 1文字目を下げる量 */
  drop: number;
  /** 2列で一番大きい字。紙の端の判定を2列でそろえる */
  widest: number;
}

const single = (field: PermitField): Column => ({
  field,
  centerX: field.x,
  offset: 0,
  drop: 0,
  widest: field.fontSize,
});

/** 宛名の2行目があるときは、宛名の欄を右（1行目）と左（2行目）の2列にする */
function toColumns(field: PermitField, data: Record<string, unknown>): Column[] {
  if (field.id !== 'recipientName' || !String(data['recipientName2'] ?? '').trim()) {
    return [single(field)];
  }
  // 1行目も「様」で終わるのはご夫婦などの連名。それ以外の1行目は会社名とみなす
  const joint = /様\s*$/u.test(String(data['recipientName'] ?? ''));
  const ratio = joint ? 1 : COMPANY_SIZE_RATIO;
  const half = (field.fontSize * NAME_PITCH_RATIO) / 2;
  const first: PermitField = {
    ...field,
    fontSize: field.fontSize * ratio,
    lineHeight: (field.lineHeight ?? field.fontSize * 1.3) * ratio,
    ...(field.widthPt && { widthPt: field.widthPt * ratio }),
  };
  const second: PermitField = {
    ...field,
    id: 'recipientName2',
    label: '宛名（2行目）',
    placeholder: '担当者名 様',
  };
  const shared = { centerX: field.x, widest: field.fontSize };
  return [
    { ...shared, field: first, offset: half, drop: 0 },
    { ...shared, field: second, offset: -half, drop: joint ? 0 : field.fontSize },
  ];
}

export interface EnvelopeLayout {
  pages: PermitPage[];
  /** 自動で字の間か大きさを縮めた欄 */
  shrunkIds: string[];
  /** 縮めても入りきらない欄 */
  overflowIds: string[];
}

export function layoutEnvelopePages(
  pages: readonly PermitPage[],
  data: Record<string, unknown>
): EnvelopeLayout {
  const shrunkIds: string[] = [];
  const overflowIds: string[] = [];

  const layoutField = (page: PermitPage, column: Column): PermitField => {
    const { field, centerX, offset, drop, widest } = column;
    const group = GROUP_OF_FIELD[field.id];
    if (!group || field.direction !== 'vertical') return field;

    const keys = ENVELOPE_ADJUST_KEYS[group];
    const scale = (readAdjust(data, keys.sizePercent, 'sizePercent') ?? 100) / 100;
    const down = (readAdjust(data, keys.downMm, 'downMm') ?? 0) * PT_PER_MM;
    const right = (readAdjust(data, keys.rightMm, 'rightMm') ?? 0) * PT_PER_MM;

    const baseLineHeight = field.lineHeight ?? field.fontSize * 1.3;
    const halfWidth = (field.fontSize * Math.max(scale, 1)) / 2;
    // 2列のときは、真ん中を紙の中に収めてから左右に開く。端でも2列が寄らないように
    const spread = offset * scale;
    const reach = (widest * Math.max(scale, 1)) / 2 + Math.abs(spread);
    const paperRight = isEnvelopeBase(page) ? ENVELOPE_BASE_PAPER.widthPt : page.widthPt;
    const x =
      clamp(centerX + right, PAGE_EDGE_PT + reach, paperRight - PAGE_EDGE_PT - reach) + spread;
    const y = Math.min(field.y - drop - down, page.heightPt - PAGE_EDGE_PT);

    const count = Array.from(String(data[field.id] ?? '').trimEnd()).length;
    const available = y - bottomLimit(page, x, halfWidth);
    // 先に自動で収めてから倍率をかける。自動で小さくなった宛名も、さらに小さくできるように
    const auto = fitColumn(count, field.fontSize, baseLineHeight, available);
    const wanted = { size: auto.size * scale, lineHeight: auto.lineHeight * scale };
    const fitted = fitColumn(count, wanted.size, wanted.lineHeight, available);

    if (fitted.overflow) {
      overflowIds.push(field.id);
    } else if (auto.lineHeight < baseLineHeight || fitted.lineHeight < wanted.lineHeight) {
      shrunkIds.push(field.id);
    }
    // 画面の欄の幅は字の大きさに合わせる。大きくした字が欠けないように
    const widthPt = field.widthPt && field.widthPt * (fitted.size / field.fontSize);
    return {
      ...field,
      x,
      y,
      fontSize: fitted.size,
      lineHeight: fitted.lineHeight,
      ...(widthPt && { widthPt }),
    };
  };

  const laidOut = pages.map((page) => ({
    ...page,
    fields: page.fields
      .flatMap((field) => toColumns(field, data))
      .map((column) => layoutField(page, column)),
  }));
  return { pages: laidOut, shrunkIds, overflowIds };
}
