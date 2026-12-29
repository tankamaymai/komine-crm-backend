/**
 * 封筒の印刷の直し。
 * - 縦書きの「ー」「-」やかっこが、横書きの向きのまま刷られない。
 * - 封筒大も「文字だけ印刷」ができ、実物の封筒（角形2号）の大きさで出る。
 */
import * as fs from 'fs';
import * as path from 'path';
import { Request, Response } from 'express';
import fontkit from 'pdf-fontkit';
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { ENVELOPE_BASE_PAGES, ENVELOPE_LETTER_PAGES } from '@komine/types';

const mockPrisma = {
  document: { findFirst: jest.fn(), update: jest.fn(), create: jest.fn() },
  contractPlot: { findFirst: jest.fn() },
  customer: { findFirst: jest.fn() },
};

jest.mock('../../src/db/prisma', () => ({
  __esModule: true,
  default: mockPrisma,
  prisma: mockPrisma,
}));

jest.mock('../../src/plots/services/historyService', () => ({
  recordDocumentCreated: jest.fn(),
  recordDocumentUpdated: jest.fn(),
  recordDocumentDeleted: jest.fn(),
}));

// 封筒のPDFはブラウザを使わないので、読み込みだけ置き換える
jest.mock('puppeteer', () => ({ __esModule: true, default: { launch: jest.fn() } }));

import { generatePdf, regeneratePdf } from '../../src/documents/documentController';
import { layoutEnvelopePages } from '../../src/documents/envelopeLayout';
import { generateEnvelopeLetterPdf } from '../../src/documents/permitPdfService';

jest.setTimeout(30000);

const FONT_DIR = path.join(__dirname, '../../src/documents/templates/permit');
const DOC_UUID = '11111111-1111-4111-8111-111111111111';
const PT_PER_MM = 72 / 25.4;
/** 角形2号（24 × 33.2cm） */
const KAKU2 = { width: 240 * PT_PER_MM, height: 332 * PT_PER_MM };

interface Drawn {
  size: number;
  /** 文字の向きと置き場所（PDFの Tm の6つの数） */
  matrix: [number, number, number, number, number, number];
}

async function drawnText(pdf: Buffer): Promise<Drawn[]> {
  const doc = await PDFDocument.load(pdf);
  const contents = doc.getPage(0).node.get(PDFName.of('Contents'));
  const resolved = doc.context.lookup(contents);
  const refs = resolved instanceof PDFArray ? resolved.asArray() : [contents!];
  const text = refs
    .map((ref) => doc.context.lookup(ref))
    .filter((s): s is PDFRawStream => s instanceof PDFRawStream)
    .map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'))
    .join('\n');
  const pattern = /([\d.]+) Tf[\s\S]*?((?:[-\d.e]+ ){6})Tm/g;
  return [...text.matchAll(pattern)].map((m) => ({
    size: Number(m[1]),
    matrix: m[2]!.trim().split(' ').map(Number) as Drawn['matrix'],
  }));
}

/** PDFに入れた字の形の [幅, 高さ]（1000分率） */
async function embeddedShapes(pdf: Buffer): Promise<{ width: number; height: number }[]> {
  const doc = await PDFDocument.load(pdf);
  const shapes: { width: number; height: number }[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj instanceof PDFRawStream) continue;
    if (obj.get(PDFName.of('Type'))?.toString() !== '/FontDescriptor') continue;
    const stream = doc.context.lookup(obj.get(PDFName.of('FontFile2')));
    if (!(stream instanceof PDFRawStream)) continue;
    const font = fontkit.create(decodePDFRawStream(stream).decode());
    // 0 番は「字が無いとき」の四角なので除く
    for (let i = 1; i < font.numGlyphs; i += 1) {
      const glyph = font.getGlyph(i);
      if (!(glyph.path?.commands.length ?? 0)) continue;
      const box = glyph.path.bbox;
      shapes.push({ width: box.maxX - box.minX, height: box.maxY - box.minY });
    }
  }
  return shapes;
}

const nameOnly = (recipientName: string) =>
  generateEnvelopeLetterPdf({ recipientName } as never).then((r) => r.buffer!);

describe('縦書きの向き', () => {
  it.each(['ー', '～'])('「%s」は縦長の形で刷る', async (ch) => {
    const shapes = await embeddedShapes(await nameOnly(ch));
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.height).toBeGreaterThan(shapes[0]!.width * 2);
  });

  it.each(['（', '）', '「', '」'])('かっこ「%s」は縦書き用の横長の形で刷る', async (ch) => {
    const shapes = await embeddedShapes(await nameOnly(ch));
    expect(shapes).toHaveLength(1);
    expect(shapes[0]!.width).toBeGreaterThan(shapes[0]!.height * 2);
  });

  it.each(['-', '－', '−', '‐', '‒', '─', '━', '﹘', '﹣', '(', ')'])(
    '縦書き用の形が無い「%s」は、90度回して列の真ん中に置く',
    async (ch) => {
      const [drawn] = await drawnText(await nameOnly(ch));
      const [a, b, c, d, x, y] = drawn!.matrix;
      expect([a, b, c, d].map((v) => Math.round(v))).toEqual([0, -1, 1, 0]);

      const field = ENVELOPE_LETTER_PAGES[0]!.fields.find((f) => f.id === 'recipientName')!;
      const size = drawn!.size;
      const font = fontkit.create(
        fs.readFileSync(
          path.join(FONT_DIR, field.bold ? 'NotoSansJP-Bold.ttf' : 'NotoSansJP-Regular.ttf')
        )
      );
      const box = font.layout(ch).glyphs[0]!.bbox;
      const gx = (((box.minX + box.maxX) / 2) * size) / font.unitsPerEm;
      const gy = (((box.minY + box.maxY) / 2) * size) / font.unitsPerEm;
      // 90度右へ回すと、原点から右へ gy・下へ gx の所が字の真ん中になる
      expect(x + gy).toBeCloseTo(field.x, 1);
      // 縦書きの1マス目の真ん中は、欄の上端から半文字下
      expect(y - gx).toBeCloseTo(field.y - size / 2, 1);
    }
  );

  it('漢字と数字は回さない', async () => {
    const drawn = await drawnText(await nameOnly('丁1'));
    expect(drawn).toHaveLength(2);
    drawn.forEach(({ matrix }) => expect(matrix.slice(0, 4)).toEqual([1, 0, 0, 1]));
  });
});

const buildResponse = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const pdfFrom = (res: ReturnType<typeof buildResponse>): Buffer =>
  Buffer.from(res.json.mock.calls[0][0].data.pdf, 'base64');

const pageSize = async (pdf: Buffer) => (await PDFDocument.load(pdf)).getPage(0).getSize();

const TEMPLATE_DATA = { recipientPostalDigit1: '8', recipientName: '見本 太郎 様' };

describe('封筒大に文字だけ印刷', () => {
  beforeEach(() => jest.clearAllMocks());

  const base = ENVELOPE_BASE_PAGES[0]!;
  const digit = base.fields.find((f) => f.id === 'recipientPostalDigit1')!;
  const shift = base.heightPt - KAKU2.height;

  async function expectKaku2TextOnly(pdf: Buffer): Promise<void> {
    const { width, height } = await pageSize(pdf);
    expect(width).toBeCloseTo(KAKU2.width, 2);
    expect(height).toBeCloseTo(KAKU2.height, 2);
    // 台紙の絵が入っていなければ、ずっと小さい
    expect(pdf.length).toBeLessThan(200 * 1024);
    // 紙を下側だけ切った形なので、左端と上端からの距離は台紙のときと同じ
    const first = (await drawnText(pdf))[0]!;
    expect(first.matrix[4]).toBeGreaterThan(digit.x - digit.fontSize);
    expect(first.matrix[4]).toBeLessThan(digit.x + digit.fontSize);
    expect(first.matrix[5]).toBeCloseTo(digit.y - shift, 2);
  }

  it('角2の大きさで文字だけを出し、書類は保存しない', async () => {
    const res = buildResponse();
    await generatePdf(
      {
        body: { templateType: 'envelope-base', templateData: TEMPLATE_DATA, textOnly: true },
      } as Request,
      res as unknown as Response
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockPrisma.document.create).not.toHaveBeenCalled();
    await expectKaku2TextOnly(pdfFrom(res));
  });

  it('保存した書類からも文字だけ印刷でき、発行日時は変えない', async () => {
    mockPrisma.document.findFirst.mockResolvedValue({
      id: DOC_UUID,
      name: '封筒大',
      template_type: 'envelope-base',
      template_data: TEMPLATE_DATA,
    });
    const res = buildResponse();
    await regeneratePdf(
      { params: { id: DOC_UUID }, body: { textOnly: true } } as unknown as Request,
      res as unknown as Response
    );

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockPrisma.document.update).not.toHaveBeenCalled();
    await expectKaku2TextOnly(pdfFrom(res));
  });

  it('台紙の絵つきPDFは今までどおりの大きさ', async () => {
    mockPrisma.document.create.mockResolvedValue({ id: DOC_UUID });
    const res = buildResponse();
    await generatePdf(
      { body: { templateType: 'envelope-base', templateData: TEMPLATE_DATA } } as Request,
      res as unknown as Response
    );

    const { width, height } = await pageSize(pdfFrom(res));
    expect(width).toBeCloseTo(base.widthPt, 2);
    expect(height).toBeCloseTo(base.heightPt, 2);
  });

  it.each(['envelopeNameRightMm', 'envelopeAddressRightMm'])(
    '右へ目一杯ずらしても、実物の封筒の外へ出ない（%s）',
    (key) => {
      const data = { recipientName: '見本', recipientAddress: '見本市', [key]: '80' };
      const fields = layoutEnvelopePages(ENVELOPE_BASE_PAGES, data).pages[0]!.fields;
      fields
        .filter((f) => f.direction === 'vertical')
        .forEach((f) => expect(f.x + f.fontSize / 2).toBeLessThan(KAKU2.width));
    }
  );
});
