/**
 * 画面で選んだ封筒の調整（大きさ・位置）が、PDF・保存・再発行まで届くこと。
 * 共有の型定義に無い項目なので、検証を通すと黙って消える恐れがある。
 */
import { Request, Response } from 'express';
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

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
import { ENVELOPE_BASE_LOGO } from '../../src/documents/envelopeLayout';
import { parseTemplateData } from '../../src/validations/documentValidation';

const DOC_UUID = '11111111-1111-4111-8111-111111111111';
const NAME = '見本 太郎 様';
const ADJUST = { envelopeNameDownMm: '-10', envelopeNameSizePercent: '50' };

const buildResponse = () => ({
  status: jest.fn().mockReturnThis(),
  json: jest.fn().mockReturnThis(),
});

const pdfFrom = (res: ReturnType<typeof buildResponse>): Buffer =>
  Buffer.from(res.json.mock.calls[0][0].data.pdf, 'base64');

/** 1ページ目に描いた文字の [大きさ, 左, 下] を、描いた順に取り出す */
async function drawnText(pdf: Buffer): Promise<{ size: number; x: number; y: number }[]> {
  const doc = await PDFDocument.load(pdf);
  const contents = doc.getPage(0).node.get(PDFName.of('Contents'));
  const resolved = doc.context.lookup(contents);
  const refs = resolved instanceof PDFArray ? resolved.asArray() : [contents!];
  const text = refs
    .map((ref) => doc.context.lookup(ref))
    .filter((s): s is PDFRawStream => s instanceof PDFRawStream)
    .map((s) => Buffer.from(decodePDFRawStream(s).decode()).toString('latin1'))
    .join('\n');
  const pattern = /([\d.]+) Tf[\s\S]*?1 0 0 1 ([-\d.]+) ([-\d.]+) Tm/g;
  return [...text.matchAll(pattern)].map((m) => ({
    size: Number(m[1]),
    x: Number(m[2]),
    y: Number(m[3]),
  }));
}

describe('封筒の調整が最後まで届く', () => {
  beforeEach(() => jest.clearAllMocks());

  it('PDFの文字の大きさと位置に効き、書類にも保存される', async () => {
    mockPrisma.document.create.mockResolvedValue({ id: DOC_UUID });
    const res = buildResponse();
    await generatePdf(
      {
        body: {
          templateType: 'envelope-base',
          templateData: { recipientName: NAME, ...ADJUST },
        },
      } as Request,
      res as unknown as Response
    );

    expect(res.status).toHaveBeenCalledWith(201);
    const first = (await drawnText(pdfFrom(res)))[0]!;
    expect(first.size).toBeCloseTo(14, 3);
    expect(first.y).toBeCloseTo(820 + (10 * 72) / 25.4 - 14 * 0.88, 1);
    expect(mockPrisma.document.create.mock.calls[0][0].data.template_data).toMatchObject({
      recipientName: NAME,
      ...ADJUST,
    });
  });

  it('保存した書類の再発行（封筒に文字だけ印刷）でも効く', async () => {
    mockPrisma.document.findFirst.mockResolvedValue({
      id: DOC_UUID,
      name: '封筒書',
      template_type: 'envelope-letter',
      template_data: { recipientName: NAME, ...ADJUST },
    });
    const res = buildResponse();
    await regeneratePdf(
      { params: { id: DOC_UUID }, body: { textOnly: true } } as unknown as Request,
      res as unknown as Response
    );

    expect(res.status).toHaveBeenCalledWith(200);
    const first = (await drawnText(pdfFrom(res)))[0]!;
    expect(first.size).toBeCloseTo(11, 3);
  });

  it('調整しなくても、長い会社名のPDFはロゴにかからない', async () => {
    mockPrisma.document.create.mockResolvedValue({ id: DOC_UUID });
    const res = buildResponse();
    await generatePdf(
      {
        body: {
          templateType: 'envelope-base',
          templateData: { recipientName: '株式会社見本サービスセンター 様' },
        },
      } as Request,
      res as unknown as Response
    );

    const drawn = await drawnText(pdfFrom(res));
    expect(drawn.length).toBeGreaterThan(0);
    drawn.forEach(({ y }) => expect(y).toBeGreaterThan(ENVELOPE_BASE_LOGO.top));
  });

  it('宛名の2行目もPDFに刷られ、書類に保存される', async () => {
    mockPrisma.document.create.mockResolvedValue({ id: DOC_UUID });
    const res = buildResponse();
    const templateData = { recipientName: '株式会社見本', recipientName2: '見本 太郎 様' };
    await generatePdf(
      { body: { templateType: 'envelope-base', templateData } } as Request,
      res as unknown as Response
    );

    const drawn = await drawnText(pdfFrom(res));
    const chars = Array.from(templateData.recipientName + templateData.recipientName2);
    expect(drawn).toHaveLength(chars.length);
    expect(mockPrisma.document.create.mock.calls[0][0].data.template_data).toMatchObject(
      templateData
    );
  });

  it('保存した2行の宛名は、再発行でも2行になる', () => {
    const raw = { recipientName: '株式会社見本', recipientName2: '見本 太郎 様' };
    expect(parseTemplateData('envelope-letter', raw)).toMatchObject(raw);
    expect(parseTemplateData('permit', raw)).not.toHaveProperty('recipientName2');
  });

  it('許可証には封筒の調整を混ぜない', () => {
    expect(parseTemplateData('permit', { permitNumber: 'P-1', ...ADJUST })).toEqual({
      permitNumber: 'P-1',
    });
  });
});
