/**
 * 霊園の地図: 枠と物理区画の結びつきを、台帳の今の番号に合わせて書き直す
 *
 * 自動で結んだもの（source: auto）だけを変え、職員が決めたもの（staff）には触れない。
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import type { CemeteryMapFile } from '../../validations/cemeteryMapValidation';
import { getRequestLogger } from '../../utils/logger';
import { FramePlotLink, matchPlotsToFrames } from './cemeteryMapMatching';

/** 地図のデータベースに入れる土台（枠より下に描くものと、区の一覧） */
export interface CemeteryMapBase {
  shapes: CemeteryMapFile['base'];
  landmarks: CemeteryMapFile['landmarks'];
  sections: CemeteryMapFile['sections'];
}

export interface RelinkResult {
  /** 自動で枠と結びついている区画の数 */
  linkedPlots: number;
  added: number;
  removed: number;
  /** 地図のどの枠とも結びつかない区画の数 */
  unplaced: number;
}

/** 地図を書き換える処理が同時に動かないようにするための番号（他の用途と重ならなければよい） */
const LOCK_KEY = 20261230;
const DELETE_CHUNK = 500;
const CREATE_CHUNK = 1000;

export function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/** この処理が終わるまで、ほかの地図の書き換えを待たせる */
export async function lockCemeteryMap(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_KEY}::bigint)`;
}

interface NamedPlot {
  area_name: string;
  display_number: string | null;
  plot_number: string;
}

/** 職員が場所を決めた時に控えておく、区画の呼び名 */
export const linkedAs = (plot: NamedPlot): string =>
  `${plot.area_name} ${plot.display_number ?? plot.plot_number}`;

/** 職員が場所を決めたあとで、区画の番号か区が変わったか。控えが無い物は調べない */
export const needsCheck = (
  link: { source: string; linked_as: string | null },
  plot: NamedPlot
): boolean => link.source === 'staff' && !!link.linked_as && link.linked_as !== linkedAs(plot);

export const pairKey = (link: FramePlotLink): string => `${link.frameId}\n${link.plotId}`;

/** 先に lockCemeteryMap を済ませてから呼ぶ */
export async function relinkInTransaction(
  tx: Prisma.TransactionClient
): Promise<RelinkResult | null> {
  const map = await tx.cemeteryMap.findFirst({ select: { id: true, base: true } });
  if (!map) return null;
  const { sections } = map.base as unknown as CemeteryMapBase;

  const frames = await tx.cemeteryMapFrame.findMany({
    where: { map_id: map.id, deleted_at: null },
    select: { id: true, kind: true, section_key: true, label: true },
  });
  const plots = await tx.physicalPlot.findMany({
    where: { deleted_at: null },
    select: { id: true, area_name: true, display_number: true, plot_number: true },
  });
  const saved = await tx.cemeteryMapFramePlot.findMany({
    select: { frame_id: true, physical_plot_id: true, source: true },
  });

  // 使わない印の枠には、元に戻す時のために職員の結びつきが残っている
  const activeFrames = new Set(frames.map((frame) => frame.id));
  const byStaff = saved.filter((row) => row.source === 'staff' && activeFrames.has(row.frame_id));
  const staffFrames = new Set(byStaff.map((row) => row.frame_id));
  const staffPlots = new Set(byStaff.map((row) => row.physical_plot_id));

  const { links, unplacedPlotIds } = matchPlotsToFrames(
    sections,
    frames.map((frame) => ({
      id: frame.id,
      kind: frame.kind === 'facility' ? 'facility' : 'grave',
      sectionKey: frame.section_key,
      label: frame.label,
      staffLinked: staffFrames.has(frame.id),
    })),
    plots.map((plot) => ({
      id: plot.id,
      areaName: plot.area_name,
      displayNumber: plot.display_number,
      plotNumber: plot.plot_number,
      staffLinked: staffPlots.has(plot.id),
    }))
  );

  const current = saved
    .filter((row) => row.source === 'auto')
    .map((row) => ({ frameId: row.frame_id, plotId: row.physical_plot_id }));
  const currentKeys = new Set(current.map(pairKey));
  const wantedKeys = new Set(links.map(pairKey));
  const toRemove = current.filter((link) => !wantedKeys.has(pairKey(link)));
  const toAdd = links.filter((link) => !currentKeys.has(pairKey(link)));

  for (const part of chunk(toRemove, DELETE_CHUNK)) {
    await tx.cemeteryMapFramePlot.deleteMany({
      where: {
        source: 'auto',
        OR: part.map((link) => ({ frame_id: link.frameId, physical_plot_id: link.plotId })),
      },
    });
  }
  for (const part of chunk(toAdd, CREATE_CHUNK)) {
    await tx.cemeteryMapFramePlot.createMany({
      data: part.map((link) => ({
        frame_id: link.frameId,
        physical_plot_id: link.plotId,
        source: 'auto',
      })),
      skipDuplicates: true,
    });
  }

  return {
    linkedPlots: new Set(links.map((link) => link.plotId)).size,
    added: toAdd.length,
    removed: toRemove.length,
    unplaced: unplacedPlotIds.length,
  };
}

/** 地図がまだ取り込まれていなければ null */
export async function relinkCemeteryMap(prisma: PrismaClient): Promise<RelinkResult | null> {
  return prisma.$transaction(
    async (tx) => {
      await lockCemeteryMap(tx);
      return relinkInTransaction(tx);
    },
    { timeout: 15_000, maxWait: 5_000 }
  );
}

/**
 * 区画の登録・変更が保存されたあとに呼ぶ。
 * 地図は後からでも結び直せるので、失敗しても登録は成功のままにして、記録だけ残す。
 */
export async function relinkCemeteryMapSafely(prisma: PrismaClient): Promise<void> {
  try {
    await relinkCemeteryMap(prisma);
  } catch (error) {
    getRequestLogger().error({ err: error }, '霊園の地図と区画の結びつけに失敗しました');
  }
}
