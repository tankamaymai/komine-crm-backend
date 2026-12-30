/**
 * 請求書（護持費のお知らせ）一括印刷の対象抽出ロジック
 *
 * 契約者には、請求年が来た年にだけ請求書を送る（毎年・五年一回・十年一回）。
 * 請求年数 0 は永代（一度だけ払う人）なので対象にしない。
 * どこまで請求済みかは `management_fees.last_billing_month`（YYYYMM）が唯一の情報源で、
 *
 *     次回の請求年 = 最終請求月の年 + 請求年数
 *
 * で判定する。移行データには `"0"` `"毎年"` `"要確認"` のような非数値が混ざるため、
 * 読めない値は「対象年を決められない」とみなして必ず除外する（誤送付を避けるため、
 * 迷ったら落とす側に倒す）。
 *
 * DB 非依存の純関数として切り出し、単体テストで対象判定を固定する。
 */

import type { BulkInvoiceTarget } from '@komine/types';
import {
  existingBillingCoverage,
  type ExistingMgmtBilling,
} from '../billings/managementFeeBillingService';

/**
 * 対象年の判定に必要な management_fees の項目。
 *
 * 宛名や区画名を含まないのは、全契約分（数千件）を読むのがこの段階だけで、
 * 表示用の情報まで一緒に引くと転送量が跳ね上がるため。
 */
export interface BulkInvoiceFeeRow {
  contractPlotId: string;
  /** 請求年数。移行データのため文字列（`"10"` `"5"` `"毎年"` など） */
  billingYears: string | null;
  /** 請求月。移行データのため文字列（`"3"` `"0"` `"4月"` など） */
  billingMonth: string | null;
  /** 最終請求月 `"202103"` */
  lastBillingMonth: string | null;
  /** 管理料。移行データのため文字列 */
  managementFee: string | null;
}

/** 対象が確定してから引く、宛名・区画の表示情報 */
export interface BulkInvoiceContractDetail {
  contractPlotId: string;
  customerId: string | null;
  customerName: string | null;
  customerNameKana: string | null;
  areaName: string | null;
  plotNumber: string | null;
  displayNumber: string | null;
}

/** management_fees + 契約区画 + 契約者を結合した、対象判定に必要な生データ */
export interface BulkInvoiceSourceRow extends BulkInvoiceFeeRow, BulkInvoiceContractDetail {}

/** 請求年が来ていると判定された 1 件（宛名はまだ付いていない） */
export interface BulkInvoiceBillableFee {
  contractPlotId: string;
  billingYears: number;
  billingMonth: number | null;
  /** 最終請求月 `"2021-03"` */
  lastBillingMonth: string | null;
  targetYear: number;
  amount: number;
  nextNoticeDate: string;
  overdue: boolean;
}

export interface SelectBulkInvoiceTargetsOptions {
  /** 請求対象年 */
  year: number;
  /** 請求月。null なら月で絞り込まない */
  month: number | null;
  /** 対象とする請求年数 */
  billingYears: number[];
  /** 対象年より前の請求漏れも含める */
  includeOverdue: boolean;
}

/** `"202603"` を年月に分解する。桁数・月が不正なら null */
export function parseYearMonth(
  raw: string | null | undefined
): { year: number; month: number } | null {
  if (!raw || !/^\d{6}$/.test(raw)) return null;

  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(4, 6));
  if (month < 1 || month > 12) return null;

  return { year, month };
}

/** 次回の請求年（= 最終請求月の年 + 請求年数）。最終請求月が読めなければ null */
export function computeNextBillingYear(
  lastBillingMonth: string | null | undefined,
  billingYears: number
): number | null {
  const parsed = parseYearMonth(lastBillingMonth);
  return parsed ? parsed.year + billingYears : null;
}

/** 請求書本文の「次回の◯◯には」に入れる年月表記 */
export function formatNextNoticeDate(year: number, month: number | null): string {
  return month === null ? `${year}年` : `${year}年${month}月`;
}

/** 移行データの緩い文字列を整数に変換する。数字だけで構成されていなければ null */
function parseLooseInt(raw: string | null | undefined): number | null {
  const s = (raw ?? '').trim();
  if (!/^\d+$/.test(s)) return null;
  return Number(s);
}

/**
 * 請求年が来ている護持費を抽出する。management_fees だけで判定できる段階。
 */
export function selectBillableFees(
  rows: BulkInvoiceFeeRow[],
  options: SelectBulkInvoiceTargetsOptions
): BulkInvoiceBillableFee[] {
  const allowedYears = new Set(options.billingYears);
  const fees: BulkInvoiceBillableFee[] = [];

  for (const row of rows) {
    const billingYears = parseLooseInt(row.billingYears);
    if (billingYears === null || !allowedYears.has(billingYears)) continue;

    const billingMonth = parseLooseInt(row.billingMonth);
    const normalizedMonth =
      billingMonth !== null && billingMonth >= 1 && billingMonth <= 12 ? billingMonth : null;
    if (options.month !== null && normalizedMonth !== options.month) continue;

    const targetYear = computeNextBillingYear(row.lastBillingMonth, billingYears);
    if (targetYear === null) continue;

    const overdue = targetYear < options.year;
    if (targetYear !== options.year && !(overdue && options.includeOverdue)) continue;

    const amount = parseLooseInt(row.managementFee);
    if (amount === null || amount <= 0) continue;

    const lastBillingMonth = parseYearMonth(row.lastBillingMonth);

    fees.push({
      contractPlotId: row.contractPlotId,
      billingYears,
      billingMonth: normalizedMonth,
      lastBillingMonth: lastBillingMonth
        ? `${lastBillingMonth.year}-${String(lastBillingMonth.month).padStart(2, '0')}`
        : null,
      targetYear,
      amount,
      nextNoticeDate: formatNextNoticeDate(targetYear + billingYears, normalizedMonth),
      overdue,
    });
  }

  return fees;
}

/**
 * 宛名・区画情報を合流させ、封入しやすいよう区画順に並べて返す。
 *
 * 宛名が引けない区画は請求書を送れないため落とす。
 */
export function attachContractDetails(
  fees: BulkInvoiceBillableFee[],
  details: BulkInvoiceContractDetail[]
): BulkInvoiceTarget[] {
  const byContractPlotId = new Map(details.map((d) => [d.contractPlotId, d]));
  const targets: BulkInvoiceTarget[] = [];

  for (const fee of fees) {
    const detail = byContractPlotId.get(fee.contractPlotId);
    const customerName = (detail?.customerName ?? '').trim();
    if (customerName === '') continue;

    targets.push({
      ...fee,
      customerId: detail?.customerId ?? null,
      customerName,
      customerNameKana: detail?.customerNameKana ?? null,
      areaName: detail?.areaName ?? null,
      plotNumber: detail?.plotNumber ?? null,
      displayNumber: detail?.displayNumber ?? null,
    });
  }

  return targets.sort(compareByPlotOrder);
}

/**
 * 一括印刷の対象を抽出し、封入しやすいよう区画順に並べて返す。
 */
export function selectBulkInvoiceTargets(
  rows: BulkInvoiceSourceRow[],
  options: SelectBulkInvoiceTargetsOptions
): BulkInvoiceTarget[] {
  return attachContractDetails(selectBillableFees(rows, options), rows);
}

/**
 * 区画順（区名 → 区画番号）。番号は "2" が "10" より先に来るよう数値順で比較する。
 *
 * 表示番号を先に見るのは、封入時に突き合わせるのが台帳と同じ「区画番号」であるため。
 * 内部の plot_number は移行データだと `legacy-671` のような通番で、この順に並べても
 * 現場の並びとは一致しない。
 */
function compareByPlotOrder(a: BulkInvoiceTarget, b: BulkInvoiceTarget): number {
  const compare = (x: string | null, y: string | null): number =>
    (x ?? '').localeCompare(y ?? '', 'ja', { numeric: true });

  return (
    compare(a.areaName, b.areaName) ||
    compare(a.displayNumber, b.displayNumber) ||
    compare(a.plotNumber, b.plotNumber) ||
    a.contractPlotId.localeCompare(b.contractPlotId)
  );
}

/** 管理料請求の年と、入金済みかどうか */
export interface MgmtBillingWithPaid extends ExistingMgmtBilling {
  paid: boolean;
}

/**
 * 済んでいる年のぶんだけ、請求の対象年を先へ進める。
 *
 * 入金や「この月の請求を作る」では最終請求月が動かない。そのため最終請求月だけで
 * 数えると、去年分を払った毎年払いの人が「去年分は支払済み」として落ち、今年分の
 * 請求書が届かなくなる。
 *
 * 毎年払いは、未入金でも請求済みの年なら進める（古い年は未収金一覧で追えるため、
 * 今年は今年分を送る）。5年・10年は、入金済みの時だけ進める。
 *
 * 指定した年より先へは進めない。
 */
export function advanceSettledYears(
  fees: BulkInvoiceBillableFee[],
  billingsByPlot: Map<string, MgmtBillingWithPaid[]>,
  year: number
): BulkInvoiceBillableFee[] {
  return fees.map((fee) => {
    const settled = (billingsByPlot.get(fee.contractPlotId) ?? []).filter(
      (b) => b.paid || fee.billingYears === 1
    );
    let targetYear = fee.targetYear;
    while (
      targetYear + fee.billingYears <= year &&
      existingBillingCoverage(settled, targetYear) === 'covered'
    ) {
      targetYear += fee.billingYears;
    }
    if (targetYear === fee.targetYear) return fee;

    return {
      ...fee,
      targetYear,
      nextNoticeDate: formatNextNoticeDate(targetYear + fee.billingYears, fee.billingMonth),
      overdue: targetYear < year,
    };
  });
}

/**
 * 前受済みの区画を対象から落とす（#6）
 *
 * 対象年の判定は management_fees.last_billing_month に依存しており、前受金を
 * 登録しても最終請求月は動かない。そのままだと前受済みの顧客に請求書が届くため、
 * 対象年をカバーする入金済みの管理料請求があれば落とす。
 *
 * 除外の鍵は「入金済み」であって「請求が存在する」ではない。未入金の請求まで
 * 含めると、窓口で当年分だけ起票した区画へ請求書が届かなくなる（送るべき人へ
 * 届かない方が業務上の損失が大きい）。
 *
 * 年が判定できない請求（use_start_year が NULL）しか無い区画は、カバーの有無を
 * 機械判定できないので残す。いずれも送るべき人へ届かない方が損失が大きい。
 */
export function excludePrepaidFees(
  fees: BulkInvoiceBillableFee[],
  paidBillingsByPlot: Map<string, ExistingMgmtBilling[]>
): BulkInvoiceBillableFee[] {
  return fees.filter((fee) => {
    const billings = paidBillingsByPlot.get(fee.contractPlotId);
    if (!billings) return true;
    return existingBillingCoverage(billings, fee.targetYear) !== 'covered';
  });
}
