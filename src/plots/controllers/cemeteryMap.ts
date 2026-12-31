/**
 * 霊園の地図の窓口（読むだけ）
 */
import { Request, Response } from 'express';

import prisma from '../../db/prisma';
import { getRequestLogger } from '../../utils/logger';
import { locateContractPlot } from '../services/cemeteryMapLocateService';
import * as cemeteryMapSearchService from '../services/cemeteryMapSearchService';
import * as cemeteryMapService from '../services/cemeteryMapService';

function sendReadError(res: Response, error: unknown, message: string): void {
  getRequestLogger().error({ err: error }, message);
  res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_SERVER_ERROR', message },
  });
}

/**
 * GET /plots/inventory/cemetery-map
 * 地図の土台と枠。まだ取り込まれていなければ map は null
 */
export async function getCemeteryMap(_req: Request, res: Response): Promise<void> {
  try {
    const map = await cemeteryMapService.getCemeteryMap(prisma);
    res.status(200).json({ success: true, data: { map } });
  } catch (error) {
    sendReadError(res, error, '霊園の地図の取得に失敗しました');
  }
}

/**
 * GET /plots/inventory/cemetery-map/status
 * 枠ごとの今の状態（名前は含めない）
 */
export async function getCemeteryMapStatus(_req: Request, res: Response): Promise<void> {
  try {
    const statuses = await cemeteryMapService.getCemeteryMapStatuses(prisma);
    res.status(200).json({ success: true, data: { statuses } });
  } catch (error) {
    sendReadError(res, error, '霊園の地図の状態の取得に失敗しました');
  }
}

/**
 * GET /plots/inventory/cemetery-map/frames/:frameId
 * 枠につながる区画と契約者名
 */
export async function getCemeteryMapFrame(req: Request, res: Response): Promise<void> {
  try {
    const { frameId } = req.params as Record<string, string>;
    const frame = await cemeteryMapService.getCemeteryMapFrame(prisma, frameId as string);
    if (!frame) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: '指定された枠が見つかりません' },
      });
      return;
    }
    res.status(200).json({ success: true, data: frame });
  } catch (error) {
    sendReadError(res, error, '霊園の地図の枠の取得に失敗しました');
  }
}

/**
 * GET /plots/inventory/cemetery-map/search?q=&page=
 * 案内するお墓の候補（契約中と予約）
 */
export async function searchCemeteryMap(req: Request, res: Response): Promise<void> {
  try {
    const { q, page } = req.query as unknown as { q: string; page: number };
    const data = await cemeteryMapSearchService.searchCemeteryMap(prisma, q, page);
    res.status(200).json({ success: true, data });
  } catch (error) {
    sendReadError(res, error, 'お墓を探せませんでした');
  }
}

/**
 * GET /plots/inventory/cemetery-map/locate?contractPlotId=
 * 1つの契約のお墓の場所。決まっていない時はその理由
 */
export async function locateCemeteryMap(req: Request, res: Response): Promise<void> {
  try {
    const { contractPlotId } = req.query as unknown as { contractPlotId: string };
    const location = await locateContractPlot(prisma, contractPlotId);
    if (!location) {
      res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: '指定された契約が見つかりません' },
      });
      return;
    }
    res.status(200).json({ success: true, data: location });
  } catch (error) {
    sendReadError(res, error, 'お墓の場所の取得に失敗しました');
  }
}
