/**
 * 請求書の一括印刷: 書類履歴への保存と「請求として記録する」
 *
 * - 印刷しただけでは請求データも最終請求月も動かさない（試し刷りで請求が増えない）
 * - 記録は2回押しても二重にならない
 */
import { Request, Response } from 'express';

type Row = Record<string, unknown>;

const PLOT_A = '11111111-1111-4111-8111-111111111111';
const PLOT_B = '22222222-2222-4222-8222-222222222222';

const db = { fees: [] as Row[], billings: [] as Row[], documents: [] as Row[] };

const mockPrisma = {
  managementFee: {
    findMany: jest.fn(async () => db.fees.map((f) => ({ ...f }))),
    updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const hit = db.fees.filter(
        (f) =>
          f['contract_plot_id'] === where['contract_plot_id'] &&
          f['last_billing_month'] === where['last_billing_month']
      );
      hit.forEach((f) => Object.assign(f, data));
      return { count: hit.length };
    }),
  },
  contractPlot: {
    findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({
        id,
        physicalPlot: {
          plot_number: id,
          display_number: id === PLOT_A ? 'A-1' : 'A-2',
          area_name: 'A区',
        },
        saleContractRoles: [
          {
            customer: {
              id: `cust-${id}`,
              name: id === PLOT_A ? '見本 太郎' : '見本 花子',
              name_kana: null,
            },
          },
        ],
      }))
    ),
  },
  billing: {
    findMany: jest.fn(async () => db.billings.map((b) => ({ ...b }))),
    create: jest.fn(async ({ data }: { data: Row }) => {
      const row = {
        id: `billing-${db.billings.length + 1}`,
        paid_amount: 0,
        terminated: false,
        ...data,
      };
      db.billings.push(row);
      return row;
    }),
  },
  document: {
    findMany: jest.fn(async () => db.documents.map((d) => ({ ...d }))),
    create: jest.fn(async ({ data }: { data: Row }) => {
      const row = { id: `doc-${db.documents.length + 1}`, ...data };
      db.documents.push(row);
      return row;
    }),
    update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
      const row = db.documents.find((d) => d['id'] === where['id'])!;
      Object.assign(row, data);
      return { ...row };
    }),
  },
  $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockPrisma)),
};

jest.mock('../../src/db/prisma', () => ({
  __esModule: true,
  default: mockPrisma,
  prisma: mockPrisma,
}));

const mockGeneratePdf = jest.fn();
jest.mock('../../src/documents/documentService', () => ({
  generateBulkInvoicePdf: (...args: unknown[]) => mockGeneratePdf(...args),
}));

const mockHistory = {
  recordDocumentCreated: jest.fn(),
  recordDocumentUpdated: jest.fn(),
  recordEntityCreated: jest.fn(),
  recordEntityUpdated: jest.fn(),
};
jest.mock('../../src/plots/services/historyService', () => mockHistory);

const mockRecalculate = jest.fn();
jest.mock('../../src/plots/services/paymentStatusService', () => ({
  recalculateContractPlotPaymentStatus: (...args: unknown[]) => mockRecalculate(...args),
}));

import {
  generateBulkInvoice,
  getBulkInvoiceTargets,
  recordBulkInvoice,
} from '../../src/documents/bulkInvoiceController';

const fee = (contractPlotId: string, over: Row = {}): Row => ({
  id: `fee-${contractPlotId}`,
  contract_plot_id: contractPlotId,
  billing_years: '10',
  billing_month: '3',
  last_billing_month: '201703',
  management_fee: '82800',
  ...over,
});

const call = async (
  handler: (req: Request, res: Response) => Promise<void>,
  input: { body?: unknown; query?: unknown }
) => {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await handler(
    {
      body: input.body ?? {},
      query: input.query ?? {},
      params: {},
      user: { id: 1, name: '担当者', email: 'staff@example.com' },
    } as unknown as Request,
    res as unknown as Response
  );
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
};

beforeEach(() => {
  jest.clearAllMocks();
  db.fees = [fee(PLOT_A), fee(PLOT_B)];
  db.billings = [];
  db.documents = [];
  mockGeneratePdf.mockResolvedValue({ success: true, buffer: Buffer.from('pdf') });
});

describe('一括印刷した請求書を書類履歴に残す', () => {
  it('一人ひとりに、区画と契約者を付けて1件ずつ保存する', async () => {
    const { status, body } = await call(generateBulkInvoice, { body: { year: 2027 } });

    expect(status).toBe(200);
    expect(body.data.savedCount).toBe(2);
    expect(db.documents).toHaveLength(2);
    expect(db.documents[0]).toMatchObject({
      contract_plot_id: PLOT_A,
      customer_id: `cust-${PLOT_A}`,
      type: 'invoice',
      template_type: 'invoice',
      status: 'generated',
      name: '護持費のお知らせ（一括印刷）_2027年3月分_見本 太郎',
      created_by: '担当者',
      template_data: expect.objectContaining({
        customerName: '見本 太郎',
        amount: 82800,
        yearCount: 10,
        nextNoticeDate: '2037年3月',
      }),
    });
    expect(mockHistory.recordDocumentCreated).toHaveBeenCalledTimes(2);
  });

  it('刷り直しても同じ年分の書類は増えず、中身が新しくなる', async () => {
    await call(generateBulkInvoice, { body: { year: 2027 } });
    db.fees[0]!['management_fee'] = '90000';
    await call(generateBulkInvoice, { body: { year: 2027 } });

    expect(db.documents).toHaveLength(2);
    expect(db.documents[0]!['template_data']).toMatchObject({ amount: 90000 });
  });

  it('送付済みにした書類は書き換えず、新しく残す', async () => {
    await call(generateBulkInvoice, { body: { year: 2027, contractPlotIds: [PLOT_A] } });
    db.documents[0]!['status'] = 'sent';
    await call(generateBulkInvoice, { body: { year: 2027, contractPlotIds: [PLOT_A] } });

    expect(db.documents.map((d) => d['status'])).toEqual(['sent', 'generated']);
  });

  it('印刷しただけでは請求データも最終請求月も変えない', async () => {
    await call(generateBulkInvoice, { body: { year: 2027 } });

    expect(db.billings).toHaveLength(0);
    expect(db.fees.map((f) => f['last_billing_month'])).toEqual(['201703', '201703']);
  });

  it('PDFが作れなかったときは書類も残さない', async () => {
    mockGeneratePdf.mockResolvedValue({ success: false, error: '失敗' });
    const { status } = await call(generateBulkInvoice, { body: { year: 2027 } });

    expect(status).toBe(500);
    expect(db.documents).toHaveLength(0);
  });
});

describe('請求として記録する', () => {
  const record = (ids: string[], over: Row = {}) =>
    call(recordBulkInvoice, { body: { year: 2027, contractPlotIds: ids, ...over } });

  it('選んだ人だけ請求データを作り、最終請求月を進める', async () => {
    const { status, body } = await record([PLOT_A]);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ recorded: 1, totalAmount: 82800, skipped: 0 });
    expect(db.billings).toHaveLength(1);
    expect(db.billings[0]).toMatchObject({
      contract_plot_id: PLOT_A,
      customer_id: `cust-${PLOT_A}`,
      category: 'management_fee',
      amount: 82800,
      use_start_year: 2027,
      use_end_year: 2036,
      billing_years: 10,
      target_month: 3,
      status: 'billed',
      billing_date: new Date(Date.UTC(2027, 2, 1)),
    });
    expect(db.fees.map((f) => f['last_billing_month'])).toEqual(['202703', '201703']);
    expect(mockRecalculate).toHaveBeenCalledWith(mockPrisma, PLOT_A);
    expect(mockHistory.recordEntityCreated).toHaveBeenCalledTimes(1);
    expect(mockHistory.recordEntityUpdated).toHaveBeenCalledTimes(1);
  });

  it('2回押しても請求は二重にならない', async () => {
    await record([PLOT_A]);
    const { body } = await record([PLOT_A]);

    expect(body.data).toMatchObject({ recorded: 0, skipped: 1 });
    expect(db.billings).toHaveLength(1);
  });

  it('読んだ後にほかの人が先に記録していたら作らない', async () => {
    mockPrisma.managementFee.updateMany.mockResolvedValueOnce({ count: 0 });
    const { body } = await record([PLOT_A]);

    expect(body.data).toMatchObject({ recorded: 0, skipped: 1 });
    expect(db.billings).toHaveLength(0);
  });

  it('請求漏れの人は、その人の番だった年で記録する', async () => {
    db.fees = [fee(PLOT_A, { last_billing_month: '201303' })];
    await record([PLOT_A]);

    expect(db.billings[0]).toMatchObject({ use_start_year: 2023, use_end_year: 2032 });
    expect(db.fees[0]!['last_billing_month']).toBe('202303');
  });

  it('同じ年・同じ金額の請求が既にあれば、請求は増やさず最終請求月だけ進める', async () => {
    db.billings = [
      {
        id: 'b0',
        contract_plot_id: PLOT_A,
        use_start_year: 2027,
        use_end_year: 2036,
        amount: 82800,
        paid_amount: 0,
        terminated: false,
        status: 'billed',
      },
    ];
    const { body } = await record([PLOT_A]);

    expect(body.data).toMatchObject({ recorded: 0, alreadyBilled: 1 });
    expect(db.billings).toHaveLength(1);
    expect(db.fees[0]!['last_billing_month']).toBe('202703');
  });

  it.each([
    ['年が分からない請求がある', { use_start_year: null, use_end_year: null, amount: 82800 }],
    ['同じ年に金額の違う請求がある', { use_start_year: 2027, use_end_year: 2027, amount: 8280 }],
  ])('%s人は、何も変えずに確認が必要な人として返す', async (_label, over) => {
    db.billings = [
      {
        id: 'b0',
        contract_plot_id: PLOT_A,
        paid_amount: 0,
        terminated: false,
        status: 'billed',
        ...over,
      },
    ];
    const { body } = await record([PLOT_A]);

    expect(body.data.recorded).toBe(0);
    expect(body.data.needsReview).toEqual([
      { contractPlotId: PLOT_A, displayNumber: 'A-1', customerName: '見本 太郎' },
    ]);
    expect(db.billings).toHaveLength(1);
    expect(db.fees[0]!['last_billing_month']).toBe('201703');
  });

  it('対象の人を指定しないと受け付けない', async () => {
    const { status } = await call(recordBulkInvoice, { body: { year: 2027 } });

    expect(status).toBe(400);
    expect(db.billings).toHaveLength(0);
  });
});

describe('毎年払いの一括印刷', () => {
  it('毎年払いを選ぶと、去年分が入金済みの人に今年分を出す', async () => {
    db.fees = [
      fee(PLOT_A, {
        billing_years: '1',
        billing_month: '10',
        last_billing_month: '202510',
        management_fee: '5000',
      }),
    ];
    db.billings = [
      {
        id: 'b0',
        contract_plot_id: PLOT_A,
        use_start_year: 2026,
        use_end_year: 2026,
        amount: 5000,
        paid_amount: 5000,
        terminated: false,
        status: 'paid',
      },
    ];
    const { body } = await call(getBulkInvoiceTargets, {
      query: { year: '2027', month: '10', billingYears: '1', includeOverdue: 'false' },
    });

    expect(body.data.targets).toHaveLength(1);
    expect(body.data.targets[0]).toMatchObject({ targetYear: 2027, overdue: false, amount: 5000 });
  });
});
