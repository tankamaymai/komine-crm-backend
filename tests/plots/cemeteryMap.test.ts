/**
 * 霊園の地図の窓口
 */
import { Request, Response } from 'express';

import {
  getCemeteryMap,
  getCemeteryMapFrame,
  getCemeteryMapStatus,
  locateCemeteryMap,
  searchCemeteryMap,
} from '../../src/plots/controllers/cemeteryMap';
import * as service from '../../src/plots/services/cemeteryMapService';
import * as locateService from '../../src/plots/services/cemeteryMapLocateService';
import * as searchService from '../../src/plots/services/cemeteryMapSearchService';
import {
  cemeteryMapFrameParamsSchema,
  cemeteryMapLocateQuerySchema,
  cemeteryMapSearchQuerySchema,
} from '../../src/validations/cemeteryMapValidation';

jest.mock('../../src/db/prisma', () => ({ __esModule: true, default: {} }));
jest.mock('../../src/plots/services/cemeteryMapService');
jest.mock('../../src/plots/services/cemeteryMapLocateService');
jest.mock('../../src/plots/services/cemeteryMapSearchService');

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

  const queryRequest = (query: object) => ({ query }) as unknown as Request;

  it('探した結果をそのまま返す', async () => {
    const result = { items: [], total: 0, page: 2, pageSize: 8 };
    jest.mocked(searchService.searchCemeteryMap).mockResolvedValue(result);
    const { res, status, json } = buildResponse();
    await searchCemeteryMap(queryRequest({ q: '花子', page: 2 }), res);
    expect(searchService.searchCemeteryMap).toHaveBeenCalledWith(expect.anything(), '花子', 2);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ success: true, data: result });
  });

  it('無い契約の場所を聞かれたら 404', async () => {
    jest.mocked(locateService.locateContractPlot).mockResolvedValue(null);
    const { res, status } = buildResponse();
    await locateCemeteryMap(queryRequest({ contractPlotId: 'c1' }), res);
    expect(locateService.locateContractPlot).toHaveBeenCalledWith(expect.anything(), 'c1');
    expect(status).toHaveBeenCalledWith(404);
  });

  it('お墓の場所を返す', async () => {
    const location = { contractPlotId: 'c1' } as locateService.CemeteryMapLocation;
    jest.mocked(locateService.locateContractPlot).mockResolvedValue(location);
    const { res, status, json } = buildResponse();
    await locateCemeteryMap(queryRequest({ contractPlotId: 'c1' }), res);
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ success: true, data: location });
  });

  it('探せない時・場所を読めない時は 500', async () => {
    jest.mocked(searchService.searchCemeteryMap).mockRejectedValue(new Error('読めない'));
    jest.mocked(locateService.locateContractPlot).mockRejectedValue(new Error('読めない'));
    const search = buildResponse();
    await searchCemeteryMap(queryRequest({ q: 'a', page: 1 }), search.res);
    expect(search.status).toHaveBeenCalledWith(500);
    const locate = buildResponse();
    await locateCemeteryMap(queryRequest({ contractPlotId: 'c1' }), locate.res);
    expect(locate.status).toHaveBeenCalledWith(500);
  });

  it('探す言葉は1〜100文字。空白だけは通さない', () => {
    expect(cemeteryMapSearchQuerySchema.parse({ q: ' 花子　' })).toEqual({ q: '花子', page: 1 });
    expect(cemeteryMapSearchQuerySchema.parse({ q: '花子', page: '3' }).page).toBe(3);
    for (const query of [{}, { q: ' 　' }, { q: 'あ'.repeat(101) }, { q: '花子', page: '0' }]) {
      expect(cemeteryMapSearchQuerySchema.safeParse(query).success).toBe(false);
    }
  });

  it('契約の指定は決まった形だけを通す', () => {
    expect(cemeteryMapLocateQuerySchema.safeParse({ contractPlotId: 'c1' }).success).toBe(false);
  });
});
