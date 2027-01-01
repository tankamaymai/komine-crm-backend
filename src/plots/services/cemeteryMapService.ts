/**
 * 霊園の地図: 画面へ渡す中身
 *
 * 状態は保存せず、読むたびに今の契約から決める。解約や復活のたびに地図を直す必要をなくすため。
 */
import type { PrismaClient } from '@prisma/client';

import { CemeteryMapBase, needsCheck } from './cemeteryMapLinkService';
import { FrameStatus, frameStatus, PlotStatus } from './cemeteryMapStatus';
import {
  OVERLAY_PLOT_INCLUDE,
  overlayStatusOf,
  PlotMapOverlayItem,
  toOverlayItem,
} from './plotMapService';

export interface CemeteryMapFrameShape {
  id: string;
  kind: string;
  sectionKey: string;
  /** 確かめられていない番号は null */
  label: string | null;
  corners: Array<[number, number]>;
}

export interface CemeteryMapData {
  id: string;
  name: string;
  width: number;
  height: number;
  base: CemeteryMapBase;
  updatedAt: string;
  frames: CemeteryMapFrameShape[];
}

export interface CemeteryMapFramePlotItem extends PlotMapOverlayItem {
  /** auto: 番号が合うので自動で結んだ / staff: 職員が決めた */
  linkSource: 'auto' | 'staff';
  /** 職員が決めたあとで、区画の番号か区が変わっている */
  needsCheck: boolean;
}

export interface CemeteryMapFrameDetail {
  id: string;
  kind: string;
  sectionKey: string;
  sectionTitle: string;
  period: string;
  label: string | null;
  status: FrameStatus;
  /** 直す時に一緒に送る。ほかの人が先に直したことに気づくため */
  updatedAt: string;
  /** 元に戻せる操作。もとから地図にある枠は null */
  undo: 'added' | 'split' | null;
  plots: CemeteryMapFramePlotItem[];
}

/** 地図がまだ取り込まれていなければ null */
export async function getCemeteryMap(prisma: PrismaClient): Promise<CemeteryMapData | null> {
  const map = await prisma.cemeteryMap.findFirst();
  if (!map) return null;

  const frames = await prisma.cemeteryMapFrame.findMany({
    where: { map_id: map.id, deleted_at: null },
    select: { id: true, kind: true, section_key: true, label: true, corners: true },
    orderBy: { id: 'asc' },
  });

  return {
    id: map.id,
    name: map.name,
    width: map.width,
    height: map.height,
    base: map.base as unknown as CemeteryMapBase,
    updatedAt: map.updated_at.toISOString(),
    frames: frames.map((frame) => ({
      id: frame.id,
      kind: frame.kind,
      sectionKey: frame.section_key,
      label: frame.label,
      corners: frame.corners as unknown as Array<[number, number]>,
    })),
  };
}

/** 枠ごとの今の状態。契約者名は読み出さない */
export async function getCemeteryMapStatuses(
  prisma: PrismaClient
): Promise<Record<string, FrameStatus>> {
  const [frames, links] = await Promise.all([
    prisma.cemeteryMapFrame.findMany({
      where: { deleted_at: null },
      select: { id: true, unsellable: true },
    }),
    prisma.cemeteryMapFramePlot.findMany({
      where: { frame: { deleted_at: null }, physicalPlot: { deleted_at: null } },
      select: {
        frame_id: true,
        physicalPlot: {
          select: {
            contractPlots: {
              where: { deleted_at: null },
              select: { contract_status: true, reservation_date: true },
            },
          },
        },
      },
    }),
  ]);

  const plotStatuses = new Map<string, PlotStatus[]>();
  for (const link of links) {
    const status = overlayStatusOf(link.physicalPlot.contractPlots);
    const list = plotStatuses.get(link.frame_id);
    if (list) list.push(status);
    else plotStatuses.set(link.frame_id, [status]);
  }

  return Object.fromEntries(
    frames.map((frame) => [
      frame.id,
      frameStatus(plotStatuses.get(frame.id) ?? [], frame.unsellable),
    ])
  );
}

const byNumber = new Intl.Collator('ja', { numeric: true });
const numberOf = (plot: PlotMapOverlayItem): string => plot.displayNumber ?? plot.plotNumber;

/** 1つの枠の詳しい内容。使っていない枠・無い枠は null */
export async function getCemeteryMapFrame(
  prisma: PrismaClient,
  frameId: string
): Promise<CemeteryMapFrameDetail | null> {
  const frame = await prisma.cemeteryMapFrame.findFirst({
    where: { id: frameId, deleted_at: null },
  });
  if (!frame) return null;

  const [map, links] = await Promise.all([
    prisma.cemeteryMap.findFirst({ where: { id: frame.map_id }, select: { base: true } }),
    prisma.cemeteryMapFramePlot.findMany({
      where: { frame_id: frameId, physicalPlot: { deleted_at: null } },
      select: {
        source: true,
        linked_as: true,
        physicalPlot: { include: OVERLAY_PLOT_INCLUDE },
      },
    }),
  ]);

  const base = map?.base as unknown as CemeteryMapBase | undefined;
  const section = base?.sections.find((item) => item.key === frame.section_key);
  const plots = links
    .map(
      (link): CemeteryMapFramePlotItem => ({
        ...toOverlayItem(link.physicalPlot),
        linkSource: link.source === 'staff' ? 'staff' : 'auto',
        needsCheck: needsCheck(link, link.physicalPlot),
      })
    )
    .sort((a, b) => byNumber.compare(numberOf(a), numberOf(b)));

  return {
    id: frame.id,
    kind: frame.kind,
    sectionKey: frame.section_key,
    sectionTitle: section?.title ?? frame.section_key,
    period: section?.period ?? '',
    label: frame.label,
    status: frameStatus(
      plots.map((plot) => plot.overlayStatus),
      frame.unsellable
    ),
    updatedAt: frame.updated_at.toISOString(),
    undo: frame.parent_id ? 'split' : frame.source_key === null ? 'added' : null,
    plots,
  };
}
