/**
 * 許可証PDF生成サービス
 * 既存のテンプレートPDF（permit-base-*.pdf）にテキストを重ねて出力する。
 */

import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument, rgb, degrees, PDFFont } from 'pdf-lib';
import fontkit from 'pdf-fontkit';
import {
  PERMIT_CERTIFICATE_PAGES,
  ENVELOPE_LETTER_PAGES,
  ENVELOPE_BASE_PAGES,
  type PermitField,
  type PermitPage,
  type PermitTemplateData,
} from '@komine/types';
import { logger } from '../utils/logger';
import { ENVELOPE_BASE_PAPER, layoutEnvelopePages } from './envelopeLayout';

const TEMPLATE_DIR = path.join(__dirname, 'templates', 'permit');
const FONT_REGULAR_PATH = path.join(TEMPLATE_DIR, 'NotoSansJP-Regular.ttf');
const FONT_BOLD_PATH = path.join(TEMPLATE_DIR, 'NotoSansJP-Bold.ttf');

let _fontCache: { regular: Buffer; bold: Buffer } | null = null;
function loadFonts(): { regular: Buffer; bold: Buffer } {
  if (!_fontCache) {
    _fontCache = {
      regular: fs.readFileSync(FONT_REGULAR_PATH),
      bold: fs.readFileSync(FONT_BOLD_PATH),
    };
  }
  return _fontCache;
}

function getValue(data: PermitTemplateData, id: string): string {
  const v = (data as unknown as Record<string, unknown>)[id];
  if (v === undefined || v === null) return '';
  return String(v);
}

/** 縦書き用の形が書体に無いので、90度回して刷る字（住所の番地の「-」など） */
const ROTATED_IN_VERTICAL = new Set(Array.from('-‐‑‒–—−－ｰ─━﹘﹣()[]{}=＝~'));

const _outlineCache = new Map<Buffer, ReturnType<typeof fontkit.create>>();
/** 字の形の中心を知るために、書体を直接開く */
function outlineFont(bytes: Buffer): ReturnType<typeof fontkit.create> {
  let font = _outlineCache.get(bytes);
  if (!font) {
    font = fontkit.create(bytes);
    _outlineCache.set(bytes, font);
  }
  return font;
}

interface FieldFont {
  font: PDFFont;
  /** 縦書き用の形（「ー」やかっこ）に差し替えて刷る書体 */
  vertical: PDFFont;
  bytes: Buffer;
}

/** 縦書きの欄を、1文字ずつ上から下へ置く */
function drawVertical(
  page: import('pdf-lib').PDFPage,
  field: PermitField,
  value: string,
  fonts: FieldFont
): void {
  const size = field.fontSize;
  // field.y は 1 文字目の上端。文字の頭がそこへ来るよう、少し下げて描く。
  const lineHeight = field.lineHeight ?? size * 1.3;
  const firstBaseline = field.y - size * 0.88;

  Array.from(value).forEach((ch, i) => {
    const cy = firstBaseline - i * lineHeight;
    if (ROTATED_IN_VERTICAL.has(ch)) {
      const outline = outlineFont(fonts.bytes);
      const box = outline.layout(ch).glyphs[0]!.bbox;
      const scale = size / outline.unitsPerEm;
      const gx = ((box.minX + box.maxX) / 2) * scale;
      const gy = ((box.minY + box.maxY) / 2) * scale;
      // 右へ90度回すと、原点から右へ gy・下へ gx の所が字の真ん中になる。
      // それが1マスの真ん中（上端から半文字下）に来るように原点を決める
      page.drawText(ch, {
        x: field.x - gy,
        y: cy + size * 0.38 + gx,
        size,
        font: fonts.font,
        rotate: degrees(-90),
        color: rgb(0, 0, 0),
      });
      return;
    }
    const w = fonts.vertical.widthOfTextAtSize(ch, size);
    page.drawText(ch, {
      x: field.x - w / 2,
      y: cy,
      size,
      font: fonts.vertical,
      color: rgb(0, 0, 0),
    });
  });
}

/**
 * 指定のフィールドにテキストを描画
 * pdf-lib の座標系（原点: 左下）で計算。
 */
function drawField(
  page: import('pdf-lib').PDFPage,
  field: PermitField,
  value: string,
  fonts: FieldFont
): void {
  if (!value) return;
  const { font } = fonts;
  const size = field.fontSize;

  if (field.direction === 'vertical') {
    drawVertical(page, field, value, fonts);
    return;
  }

  if (field.direction === 'rotated') {
    // -90° 回転で縦方向に流れる
    const w = font.widthOfTextAtSize(value, size);
    const align = field.align ?? 'left';
    let startY = field.y;
    if (align === 'center') startY = field.y - w / 2;
    else if (align === 'right') startY = field.y - w;
    page.drawText(value, {
      x: field.x,
      y: startY,
      size,
      font,
      rotate: degrees(-90),
      color: rgb(0, 0, 0),
    });
    return;
  }

  // horizontal
  const w = font.widthOfTextAtSize(value, size);
  const align = field.align ?? 'left';
  let x = field.x;
  if (align === 'center') x = field.x - w / 2;
  else if (align === 'right') x = field.x - w;
  page.drawText(value, {
    x,
    y: field.y,
    size,
    font,
    color: rgb(0, 0, 0),
  });
}

/**
 * 許可証・封筒書・封筒大: 指定ページ定義どおりに PDF を結合して返す
 */
export async function generatePermitPdfFromPages(
  pages: readonly PermitPage[],
  data: PermitTemplateData,
  options?: { includeBackground?: boolean }
): Promise<{ success: boolean; buffer?: Buffer; error?: string }> {
  try {
    const fonts = loadFonts();
    const outDoc = await PDFDocument.create();
    outDoc.registerFontkit(fontkit);
    // subset: true で、入力に使った文字だけを PDF に入れる（#237）。
    // NotoSansJP Regular/Bold は各約5MBあり、全部入れると許可証1枚が約6MBになる。
    // @pdf-lib/fontkit のまま subset すると字形テーブルが壊れ、
    // 入れた名前や住所の一部が PDF 上で消える。pdf-fontkit なら形が残る。
    const fontRegular = await outDoc.embedFont(fonts.regular, { subset: true });
    const fontBold = await outDoc.embedFont(fonts.bold, { subset: true });

    // 縦書き用の形に差し替える書体は、縦書きの欄がある書類だけに入れる
    const hasVertical = pages.some((pageDef) =>
      pageDef.fields.some((field) => field.direction === 'vertical')
    );
    const verticalOptions = { subset: true, features: { vert: true } };
    const verticalRegular = hasVertical
      ? await outDoc.embedFont(fonts.regular, verticalOptions)
      : fontRegular;
    const verticalBold = hasVertical
      ? await outDoc.embedFont(fonts.bold, verticalOptions)
      : fontBold;
    const regular: FieldFont = {
      font: fontRegular,
      vertical: verticalRegular,
      bytes: fonts.regular,
    };
    const bold: FieldFont = { font: fontBold, vertical: verticalBold, bytes: fonts.bold };

    const includeBackground = options?.includeBackground !== false;

    for (const pageDef of pages) {
      if (!pageDef.enabled) continue;
      const newPage = outDoc.addPage([pageDef.widthPt, pageDef.heightPt]);

      // 厚紙印刷は、すでに刷ってある台紙の上に文字だけを載せる。
      // PDF保存のときは台紙の絵も一緒に残す。
      if (includeBackground) {
        const basePath = path.join(TEMPLATE_DIR, pageDef.baseFile);
        if (!fs.existsSync(basePath)) {
          throw new Error(`Permit base PDF が見つかりません: ${pageDef.baseFile}`);
        }

        const baseBytes = fs.readFileSync(basePath);
        const embeddedPages = await outDoc.embedPdf(baseBytes);
        const embeddedPage = embeddedPages[0];
        if (embeddedPage) {
          newPage.drawPage(embeddedPage, {
            x: 0,
            y: 0,
            width: pageDef.widthPt,
            height: pageDef.heightPt,
          });
        }
      }

      for (const field of pageDef.fields) {
        const value = getValue(data, field.id);
        drawField(newPage, field, value, field.bold ? bold : regular);
      }
    }

    const bytes = await outDoc.save();
    return { success: true, buffer: Buffer.from(bytes) };
  } catch (error) {
    logger.error({ err: error }, 'Permit-style PDF generation error');
    return {
      success: false,
      error: error instanceof Error ? error.message : 'PDFの生成に失敗しました',
    };
  }
}

/**
 * B5の許可証台紙へ文字だけ刷ると、台紙の絵に対して文字が左へ約1cm、上へ約2mm寄る。
 * 画面のプレビューと絵つきPDFは元の位置で合っているので、文字だけ印刷のときだけずらす。
 */
export const PERMIT_TEXT_ONLY_SHIFT_RIGHT_PT = 28;
export const PERMIT_TEXT_ONLY_SHIFT_DOWN_PT = 5.7;

/** 本籍・現住所の1行目は、実物の台紙で線より約1mm上に出るので、さらに下げる */
export const PERMIT_ADDRESS_LINE1_EXTRA_DOWN_PT = 2.8;
const ADDRESS_LINE1_FIELD_IDS = new Set(['registeredAddress', 'currentAddress']);

export function permitCertificatePages(includeBackground: boolean): readonly PermitPage[] {
  if (includeBackground) return PERMIT_CERTIFICATE_PAGES;
  return PERMIT_CERTIFICATE_PAGES.map((page) => ({
    ...page,
    fields: page.fields.map((field) => ({
      ...field,
      x: field.x + PERMIT_TEXT_ONLY_SHIFT_RIGHT_PT,
      y:
        field.y -
        PERMIT_TEXT_ONLY_SHIFT_DOWN_PT -
        (ADDRESS_LINE1_FIELD_IDS.has(field.id) ? PERMIT_ADDRESS_LINE1_EXTRA_DOWN_PT : 0),
    })),
  }));
}

/** 許可証は1ページ（許可証書）のみ */
export async function generatePermitPdf(
  data: PermitTemplateData,
  options?: { includeBackground?: boolean }
): Promise<{ success: boolean; buffer?: Buffer; error?: string }> {
  const includeBackground = options?.includeBackground !== false;
  return generatePermitPdfFromPages(permitCertificatePages(includeBackground), data, options);
}

export async function generateEnvelopeLetterPdf(
  data: PermitTemplateData,
  options?: { includeBackground?: boolean }
): Promise<{ success: boolean; buffer?: Buffer; error?: string }> {
  const { pages } = layoutEnvelopePages(ENVELOPE_LETTER_PAGES, { ...data });
  return generatePermitPdfFromPages(pages, data, options);
}

/**
 * 台紙の絵（B4）の下と右の余りを落として、実物の封筒の大きさにする。
 * 左端と上端は動かさないので、封筒から見た文字の位置は変わらない。
 */
function toEnvelopeBasePaper(pages: readonly PermitPage[]): PermitPage[] {
  return pages.map((page) => {
    const cut = page.heightPt - ENVELOPE_BASE_PAPER.heightPt;
    return {
      ...page,
      ...ENVELOPE_BASE_PAPER,
      fields: page.fields.map((field) => ({ ...field, y: field.y - cut })),
    };
  });
}

export async function generateEnvelopeBasePdf(
  data: PermitTemplateData,
  options?: { includeBackground?: boolean }
): Promise<{ success: boolean; buffer?: Buffer; error?: string }> {
  const { pages } = layoutEnvelopePages(ENVELOPE_BASE_PAGES, { ...data });
  // 文字だけ刷るときは、用紙を実物の封筒に合わせる
  const paper = options?.includeBackground === false ? toEnvelopeBasePaper(pages) : pages;
  return generatePermitPdfFromPages(paper, data, options);
}
