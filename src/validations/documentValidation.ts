/**
 * 書類 / PDF 生成 API の Zod バリデーション。
 *
 * スキーマ本体は `@komine/types/validations` に定義（フロントと共有）。
 * バックでは generatePdf / regeneratePdf エンドポイントで利用する。
 */

import {
  generatePdfRequestSchema,
  invoiceTemplateDataSchema,
  postcardTemplateDataSchema,
  permitTemplateDataSchema,
  paymentGuideTemplateDataSchema,
  bulkInvoiceTargetsQuerySchema,
  generateBulkInvoiceRequestSchema,
  type DocumentTemplateType,
  type GeneratePdfRequestInput,
  type BulkInvoiceTargetsQueryInput,
  type GenerateBulkInvoiceRequestInput,
  type PdfTemplateData,
} from '@komine/types';
import { pickEnvelopeAdjust } from '../documents/envelopeLayout';

export {
  generatePdfRequestSchema,
  invoiceTemplateDataSchema,
  postcardTemplateDataSchema,
  permitTemplateDataSchema,
  paymentGuideTemplateDataSchema,
  bulkInvoiceTargetsQuerySchema,
  generateBulkInvoiceRequestSchema,
};
export type {
  GeneratePdfRequestInput,
  BulkInvoiceTargetsQueryInput,
  GenerateBulkInvoiceRequestInput,
};

const TEMPLATE_DATA_SCHEMAS = {
  invoice: invoiceTemplateDataSchema,
  postcard: postcardTemplateDataSchema,
  permit: permitTemplateDataSchema,
  'envelope-letter': permitTemplateDataSchema,
  'envelope-base': permitTemplateDataSchema,
  'payment-guide': paymentGuideTemplateDataSchema,
} as const;

/**
 * 封筒の「大きさ・位置の調整」と「宛名の2行目」を検証済みデータに戻す。
 * 共有スキーマ（permitTemplateDataSchema）に無い項目なので、検証を通すと消えてしまう。
 */
export function withEnvelopeAdjust(
  templateType: DocumentTemplateType,
  parsed: PdfTemplateData,
  raw: unknown
): PdfTemplateData {
  if (templateType !== 'envelope-letter' && templateType !== 'envelope-base') return parsed;
  const name2 = (raw as { recipientName2?: unknown } | null | undefined)?.recipientName2;
  return {
    ...parsed,
    ...pickEnvelopeAdjust(raw),
    ...(typeof name2 === 'string' && { recipientName2: name2 }),
  } as PdfTemplateData;
}

/**
 * regeneratePdf で DB から復元した template_data を、
 * テンプレート種別に応じてパースする。
 * 不正なら ZodError をスロー。
 */
export function parseTemplateData(
  templateType: DocumentTemplateType,
  raw: unknown
): PdfTemplateData {
  const schema = TEMPLATE_DATA_SCHEMAS[templateType];
  return withEnvelopeAdjust(templateType, schema.parse(raw) as PdfTemplateData, raw);
}
