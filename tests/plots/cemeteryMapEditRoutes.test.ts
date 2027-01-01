/**
 * 霊園の地図を直す窓口: 権限・入力の確認・返事（番号・名前はすべて架空）
 */
import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';

import { ConflictError, errorHandler } from '../../src/middleware/errorHandler';
import plotRoutes from '../../src/plots/plotRoutes';
import * as editService from '../../src/plots/services/cemeteryMapEditService';
import * as unplacedService from '../../src/plots/services/cemeteryMapUnplacedService';

jest.mock('../../src/db/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/plots/services/cemeteryMapEditService');
jest.mock('../../src/plots/services/cemeteryMapUnplacedService');
jest.mock('../../src/middleware/auth', () => ({
  authenticate: (req: Request, _res: Response, next: NextFunction) => {
    req.user = { id: 5, role: req.get('x-role') ?? 'operator' } as unknown as Request['user'];
    next();
  },
}));

const BASE = '/api/v1/plots/inventory/cemetery-map';
const FRAME = '6f1f7a52-6f0e-4b0e-9d0e-0f6a5b1c2d3e';
const PLOT = '7f1f7a52-6f0e-4b0e-9d0e-0f6a5b1c2d3e';
const UPDATED = '2027-01-01T00:00:00.000Z';
const corners = [
  [0, 0],
  [5, 0],
  [5, 5],
  [0, 5],
];
const part = { label: ' 25 ', corners, physicalPlotIds: [PLOT] };
const addBody = { sectionKey: '1-A', label: ' 9 ', corners, physicalPlotIds: [] };

const app = express();
app.use(express.json());
app.use('/api/v1/plots', plotRoutes);
app.use(errorHandler);

const send = (method: 'post' | 'put' | 'delete', path: string, body?: object, role = 'operator') =>
  request(app)[method](`${BASE}${path}`).set('x-role', role).send(body);

describe('霊園の地図を直す窓口', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const name of ['setFramePlots', 'addFrame', 'splitFrame', 'undoFrame'] as const) {
      jest.mocked(editService[name]).mockResolvedValue({ frameIds: [FRAME] });
    }
  });

  it('場所が決まっていない区画の一覧は、見るだけの人も読める', async () => {
    const groups: unplacedService.UnplacedGroup[] = [];
    jest.mocked(unplacedService.listUnplacedPlots).mockResolvedValue(groups);
    const response = await request(app).get(`${BASE}/unplaced`).set('x-role', 'viewer');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { groups } });
  });

  it('枠につなぐ区画を保存し、直した枠を返す', async () => {
    const body = { updatedAt: UPDATED, physicalPlotIds: [PLOT], keepOthers: true };
    const response = await send('put', `/frames/${FRAME}/plots`, body);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { frameIds: [FRAME] } });
    expect(editService.setFramePlots).toHaveBeenCalledWith(expect.anything(), FRAME, body, 5);
  });

  it('枠を足す。番号の前後の空白は取り、空の番号は「番号なし」にする', async () => {
    expect((await send('post', '/frames', addBody)).status).toBe(201);
    expect((await send('post', '/frames', { ...addBody, label: '  ' })).status).toBe(201);
    const labels = jest.mocked(editService.addFrame).mock.calls.map(([, input]) => input.label);
    expect(labels).toEqual(['9', null]);
    expect(jest.mocked(editService.addFrame).mock.calls[0]?.[2]).toBe(5);
  });

  it('枠を分ける', async () => {
    const body = { updatedAt: UPDATED, parts: [part, { ...part, label: '26' }] };
    expect((await send('post', `/frames/${FRAME}/split`, body)).status).toBe(201);
    expect(editService.splitFrame).toHaveBeenCalledWith(
      expect.anything(),
      FRAME,
      {
        updatedAt: UPDATED,
        parts: [
          { ...part, label: '25' },
          { ...part, label: '26' },
        ],
      },
      5
    );
  });

  it('元に戻す', async () => {
    const response = await send('delete', `/frames/${FRAME}?updatedAt=${UPDATED}`);
    expect(response.status).toBe(200);
    expect(editService.undoFrame).toHaveBeenCalledWith(expect.anything(), FRAME, UPDATED, 5);
  });

  const writes = [
    ['put', `/frames/${FRAME}/plots`, { updatedAt: UPDATED, physicalPlotIds: [] }],
    ['post', '/frames', addBody],
    ['post', `/frames/${FRAME}/split`, { updatedAt: UPDATED, parts: [part, part] }],
    ['delete', `/frames/${FRAME}?updatedAt=${UPDATED}`, undefined],
  ] as const;

  it.each(writes)('見るだけの人は直せない（%s %s）', async (method, path, body) => {
    expect((await send(method, path, body, 'viewer')).status).toBe(403);
    for (const name of ['setFramePlots', 'addFrame', 'splitFrame', 'undoFrame'] as const) {
      expect(editService[name]).not.toHaveBeenCalled();
    }
  });

  it('ほかの人が先に直していた時は 409 と、その説明を返す', async () => {
    jest.mocked(editService.setFramePlots).mockRejectedValue(new ConflictError('先に直しています'));
    const response = await send('put', `/frames/${FRAME}/plots`, {
      updatedAt: UPDATED,
      physicalPlotIds: [],
    });
    expect(response.status).toBe(409);
    expect(response.body.error).toMatchObject({ code: 'CONFLICT', message: '先に直しています' });
  });

  it.each([
    ['枠の指定が違う', 'put', '/frames/1/plots', { updatedAt: UPDATED, physicalPlotIds: [] }],
    ['更新日時が無い', 'put', `/frames/${FRAME}/plots`, { physicalPlotIds: [] }],
    ['更新日時が違う', 'delete', `/frames/${FRAME}?updatedAt=x`, undefined],
    [
      '区画の指定が違う',
      'put',
      `/frames/${FRAME}/plots`,
      { updatedAt: UPDATED, physicalPlotIds: ['1'] },
    ],
    ['区画が多すぎる', 'post', '/frames', { ...addBody, physicalPlotIds: Array(21).fill(PLOT) }],
    ['角が3つ', 'post', '/frames', { ...addBody, corners: corners.slice(1) }],
    ['1つに分ける', 'post', `/frames/${FRAME}/split`, { updatedAt: UPDATED, parts: [part] }],
    [
      '5つに分ける',
      'post',
      `/frames/${FRAME}/split`,
      { updatedAt: UPDATED, parts: Array(5).fill(part) },
    ],
  ] as const)('%s時は 400', async (_name, method, path, body) => {
    expect((await send(method, path, body)).status).toBe(400);
  });
});
