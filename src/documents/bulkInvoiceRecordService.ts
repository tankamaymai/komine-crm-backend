/**
 * 請求書の一括印刷に伴う DB への書き込み
 *
 * - `saveBulkInvoiceDocuments`: 印刷した請求書を、一人ひとりの書類履歴に残す
 * - `recordBulkInvoiceBillings`: 請求（Billing）を起票し、最終請求月を進める
 *
 * この2つを分けているのは、試し刷りや刷り直しで請求が増えないようにするため。
 * 請求の起票は、担当者が「請求として記録する」を押した時だけ行う。
 */

import { Request } from 'express';
import { BillingCategory, BillingRecordStatus, Prisma } from '@prisma/client';
import {
  BULK_INVOICE_DEFAULT_MONTH,
  type BulkInvoiceTarget,
  type InvoiceTemplateData,
} from '@komine/types';
import prisma from '../db/prisma';
import {
  recordDocumentCreated,
  recordDocumentUpdated,
  recordEntityCreated,
  recordEntityUpdated,
} from '../plots/services/historyService';
import { recalculateContractPlotPaymentStatus } from '../plots/services/paymentStatusService';
import { existingBillingCoverage } from '../billings/managementFeeBillingService';

/** 数百件を1つのトランザクションで書くため、既定の5秒では足りない */
const TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 120_000 };

const DOCUMENT_NAME_PREFIX = '護持費のお知らせ（一括印刷）';
const DOCUMENT_NAME_MAX_LENGTH = 200;

export interface BulkInvoiceReviewItem {
  contractPlotId: string;
  displayNumber: string | null;
  customerName: string;
}

export interface RecordBulkInvoiceResult {
  /** 新しく請求データを作った件数 */
  recorded: number;
  /** 新しく作った請求の合計（円） */
  totalAmount: number;
  /** 同じ請求が既にあったので、最終請求月だけ進めた件数 */
  alreadyBilled: number;
  /** 既に記録済みなどで、対象ではなくなっていた件数 */
  skipped: number;
  /** 既存の請求と食い違うため、何も変えなかった人 */
  needsReview: BulkInvoiceReviewItem[];
}

const noticeMonth = (target: BulkInvoiceTarget): number =>
  target.billingMonth ?? BULK_INVOICE_DEFAULT_MONTH;

function documentName(target: BulkInvoiceTarget): string {
  return `${DOCUMENT_NAME_PREFIX}_${target.targetYear}年${noticeMonth(target)}月分_${target.customerName}`.slice(
    0,
    DOCUMENT_NAME_MAX_LENGTH
  );
}

/**
 * 印刷した請求書を書類履歴に残す。
 *
 * 同じ区画・同じ年分の一括印刷の書類があれば中身を更新する（刷り直すたびに
 * 増えないようにするため）。送付済みの書類は送った時の控えなので書き換えない。
 */
export async function saveBulkInvoiceDocuments(
  targets: BulkInvoiceTarget[],
  toTemplateData: (target: BulkInvoiceTarget) => InvoiceTemplateData,
  req: Request
): Promise<number> {
  const generatedAt = new Date();
  const createdBy = req.user?.name || req.user?.email || 'system';

  await prisma.$transaction(async (tx) => {
    const existing = await tx.document.findMany({
      where: {
        deleted_at: null,
        template_type: 'invoice',
        status: { not: 'sent' },
        contract_plot_id: { in: targets.map((t) => t.contractPlotId) },
        name: { startsWith: DOCUMENT_NAME_PREFIX },
      },
      select: {
        id: true,
        contract_plot_id: true,
        name: true,
        status: true,
        generated_at: true,
      },
    });
    const reusable = new Map(
      existing
        .filter((d) => d.status !== 'sent')
        .map((d) => [`${d.contract_plot_id}|${d.name}`, d] as const)
    );

    for (const target of targets) {
      const name = documentName(target);
      const templateData = toTemplateData(target) as unknown as Prisma.InputJsonValue;
      const before = reusable.get(`${target.contractPlotId}|${name}`);

      if (before) {
        const updated = await tx.document.update({
          where: { id: before.id },
          data: {
            customer_id: target.customerId,
            status: 'generated',
            template_data: templateData,
            generated_at: generatedAt,
          },
        });
        await recordDocumentUpdated(
          tx,
          { status: before.status, generated_at: before.generated_at },
          { status: updated.status, generated_at: updated.generated_at },
          updated.id,
          updated.contract_plot_id,
          req
        );
        continue;
      }

      const created = await tx.document.create({
        data: {
          contract_plot_id: target.contractPlotId,
          customer_id: target.customerId,
          type: 'invoice',
          name,
          status: 'generated',
          mime_type: 'application/pdf',
          template_type: 'invoice',
          template_data: templateData,
          generated_at: generatedAt,
          created_by: createdBy,
        },
      });
      await recordDocumentCreated(tx, created, req);
    }
  }, TRANSACTION_OPTIONS);

  return targets.length;
}

/**
 * 対象の人の請求を起票し、最終請求月を進める。
 *
 * 最終請求月が「一覧を出した時の値のまま」の人だけを進めることで、2回押したり
 * 2人が同時に押したりしても二重に起票しない。
 *
 * 既存の請求と年は重なるのに金額が違う・年が分からない人は、機械では判断できない
 * ため何も変えずに返す。
 */
export async function recordBulkInvoiceBillings(
  targets: BulkInvoiceTarget[],
  req: Request
): Promise<RecordBulkInvoiceResult> {
  return prisma.$transaction(async (tx) => {
    const result: RecordBulkInvoiceResult = {
      recorded: 0,
      totalAmount: 0,
      alreadyBilled: 0,
      skipped: 0,
      needsReview: [],
    };
    const plotIds = targets.map((t) => t.contractPlotId);

    const fees = await tx.managementFee.findMany({
      where: { contract_plot_id: { in: plotIds }, deleted_at: null },
      select: { id: true, contract_plot_id: true },
    });
    const feeIdByPlot = new Map(fees.map((f) => [f.contract_plot_id, f.id]));

    const billings = await tx.billing.findMany({
      where: {
        contract_plot_id: { in: plotIds },
        deleted_at: null,
        category: BillingCategory.management_fee,
      },
      select: {
        contract_plot_id: true,
        use_start_year: true,
        use_end_year: true,
        amount: true,
        terminated: true,
      },
    });

    for (const target of targets) {
      const feeId = feeIdByPlot.get(target.contractPlotId);
      if (!feeId || !target.customerId || !target.lastBillingMonth) {
        result.skipped++;
        continue;
      }

      const plotBillings = billings.filter((b) => b.contract_plot_id === target.contractPlotId);
      const coverage = existingBillingCoverage(plotBillings, target.targetYear);
      const sameBilling = plotBillings.some(
        (b) => !b.terminated && b.use_start_year === target.targetYear && b.amount === target.amount
      );
      if (coverage === 'needs_review' || (coverage === 'covered' && !sameBilling)) {
        result.needsReview.push({
          contractPlotId: target.contractPlotId,
          displayNumber: target.displayNumber,
          customerName: target.customerName,
        });
        continue;
      }

      const month = noticeMonth(target);
      const before = target.lastBillingMonth.replace('-', '');
      const after = `${target.targetYear}${String(month).padStart(2, '0')}`;
      const claimed = await tx.managementFee.updateMany({
        where: {
          contract_plot_id: target.contractPlotId,
          deleted_at: null,
          last_billing_month: before,
        },
        data: { last_billing_month: after },
      });
      if (claimed.count !== 1) {
        result.skipped++;
        continue;
      }
      await recordEntityUpdated(tx, {
        entityType: 'ManagementFee',
        entityId: feeId,
        contractPlotId: target.contractPlotId,
        beforeRecord: { last_billing_month: before },
        afterRecord: { last_billing_month: after },
        req,
      });

      if (sameBilling) {
        result.alreadyBilled++;
        continue;
      }

      const billing = await tx.billing.create({
        data: {
          contract_plot_id: target.contractPlotId,
          customer_id: target.customerId,
          category: BillingCategory.management_fee,
          amount: target.amount,
          use_start_year: target.targetYear,
          use_end_year: target.targetYear + target.billingYears - 1,
          billing_years: target.billingYears,
          target_month: month,
          billing_date: new Date(Date.UTC(target.targetYear, month - 1, 1)),
          status: BillingRecordStatus.billed,
        },
      });
      await recordEntityCreated(tx, {
        entityType: 'Billing',
        entityId: billing.id,
        contractPlotId: target.contractPlotId,
        afterRecord: {
          category: billing.category,
          amount: billing.amount,
          use_start_year: billing.use_start_year,
          use_end_year: billing.use_end_year,
          status: billing.status,
        },
        req,
      });
      await recalculateContractPlotPaymentStatus(tx, target.contractPlotId);

      result.recorded++;
      result.totalAmount += target.amount;
    }

    return result;
  }, TRANSACTION_OPTIONS);
}
