/**
 * 霊園の地図の窓口
 */
import { Request, Response } from 'express';

import {
  getCemeteryMap,
  getCemeteryMapFrame,
  getCemeteryMapStatus,
} from '../../src/plots/controllers/cemeteryMap';
import * as service from '../../src/plots/services/cemeteryMapService';
import { cemeteryMapFrameParamsSchema } from '../../src/validations/cemeteryMapValidation';

jest.mock('../../src/db/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/plots/services/cemeteryMapService');

function buildResponse() {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  return { res: { status, json } as unknown as Response, status, json };
}
const request = (params = {}) => ({ params }) as unknown as Request;

describe('霊園の地図の窓口', () => {
  it('地図がまだない時も 200 で map: null を返す', async () => {
    jest.mocked(service.getCemeteryMap).mockResolvedValue(null);
    const { res, status, json } = buildResponse();
    await getCemeteryMap(request(), res);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ success: true, data: { map: null } });
  });

  it('枠ごとの状態を返す', async () => {
    jest.mocked(service.getCemeteryMapStatuses).mockResolvedValue({ f1: 'vacant' });
    const { res, status, json } = buildResponse();
    await getCemeteryMapStatus(request(), res);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ success: true, data: { statuses: { f1: 'vacant' } } });
  });

  it('枠が無ければ 404', async () => {
    jest.mocked(service.getCemeteryMapFrame).mockResolvedValue(null);
    const { res, status, json } = buildResponse();
    await getCemeteryMapFrame(request({ frameId: 'f1' }), res);
    expect(service.getCemeteryMapFrame).toHaveBeenCalledWith(expect.anything(), 'f1');
    expect(status).toHaveBeenCalledWith(404);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'NOT_FOUND' }),
      })
    );
  });

  it.each([
    ['地図', getCemeteryMap, 'getCemeteryMap'],
    ['状態', getCemeteryMapStatus, 'getCemeteryMapStatuses'],
    ['枠', getCemeteryMapFrame, 'getCemeteryMapFrame'],
  ] as const)('%sを読めない時は 500', async (_name, controller, method) => {
    jest.mocked(service[method]).mockRejectedValue(new Error('読めない'));
    const { res, status } = buildResponse();
    await controller(request({ frameId: 'f1' }), res);
    expect(status).toHaveBeenCalledWith(500);
  });

  it('枠の指定は決まった形だけを通す', () => {
    expect(cemeteryMapFrameParamsSchema.safeParse({ frameId: '1' }).success).toBe(false);
    expect(
      cemeteryMapFrameParamsSchema.safeParse({ frameId: '6f1f7a52-6f0e-4b0e-9d0e-0f6a5b1c2d3e' })
        .success
    ).toBe(true);
  });
});
