/**
 * 霊園の地図: 用意したファイルから地図の形を取り込む
 *
 * 何度でも取り込み直せる。職員が直した枠・決めた結びつきと食い違う時は、何も変えずに止める。
 */
import { isDeepStrictEqual } from 'node:util';

import type { Prisma, PrismaClient } from '@prisma/client';

import type { CemeteryMapFile } from '../../validations/cemeteryMapValidation';
import {
  CemeteryMapBase,
  RelinkResult,
  chunk,
  lockCemeteryMap,
  relinkInTransaction,
} from './cemeteryMapLinkService';

export interface ImportResult extends RelinkResult {
  created: number;
  updated: number;
  /** ファイルから無くなり、使わない印を付けた枠 */
  retired: number;
  /** 職員が直しているので、触れなかった枠 */
  kept: number;
}

export interface CemeteryMapConflict {
  sourceKey: string;
  sectionKey: string;
  label: string | null;
}

/** 取り込むと、職員が決めた内容が消えてしまう時の例外 */
export class CemeteryMapConflictError extends Error {
  constructor(readonly conflicts: CemeteryMapConflict[]) {
    super(`職員が決めた内容と食い違う枠が${conflicts.length}件あるため、取り込みを止めました`);
    this.name = 'CemeteryMapConflictError';
  }
}

/** お試しの時に、書いた内容を全部取り消すための印 */
class DryRunRollback extends Error {
  constructor(readonly result: ImportResult) {
    super('dry run');
  }
}

const CHUNK = 500;

async function saveMap(tx: Prisma.TransactionClient, file: CemeteryMapFile): Promise<string> {
  const base: CemeteryMapBase = {
    shapes: file.base,
    landmarks: file.landmarks,
    sections: file.sections,
  };
  const wanted = { name: file.name, width: file.width, height: file.height, base };
  const saved = await tx.cemeteryMap.findFirst();
  const data = { ...wanted, base: base as unknown as Prisma.InputJsonValue };
  if (!saved) return (await tx.cemeteryMap.create({ data })).id;

  const { name, width, height } = saved;
  if (!isDeepStrictEqual({ name, width, height, base: saved.base }, wanted)) {
    await tx.cemeteryMap.update({ where: { id: saved.id }, data });
  }
  return saved.id;
}

function frameColumns(file: CemeteryMapFile) {
  const sections = new Map(file.sections.map((section) => [section.key, section]));
  return file.frames.map((frame) => ({
    source_key: frame.sourceKey,
    kind: frame.kind as string,
    section_key: frame.sectionKey,
    label: frame.label,
    corners: frame.corners as Prisma.JsonArray,
    plot_map_id:
      frame.kind === 'facility' ? (sections.get(frame.sectionKey)?.plotMapIds[0] ?? null) : null,
    unsellable: frame.unsellable,
    deleted_at: null as Date | null,
  }));
}

async function saveFrames(tx: Prisma.TransactionClient, mapId: string, file: CemeteryMapFile) {
  const saved = await tx.cemeteryMapFrame.findMany({ where: { source_key: { not: null } } });
  const savedByKey = new Map(saved.map((frame) => [frame.source_key, frame]));
  const wanted = frameColumns(file);
  const wantedKeys = new Set<string | null>(wanted.map((frame) => frame.source_key));

  const gone = saved.filter((frame) => !wantedKeys.has(frame.source_key) && !frame.deleted_at);
  if (gone.length > 0) {
    const staffLinks = await tx.cemeteryMapFramePlot.findMany({ where: { source: 'staff' } });
    const linked = new Set(staffLinks.map((link) => link.frame_id));
    const splits = await tx.cemeteryMapFrame.findMany({
      where: { parent_id: { not: null }, deleted_at: null },
    });
    const parents = new Set(splits.map((frame) => frame.parent_id));
    const conflicts = gone.filter(
      (frame) => frame.edited_by !== null || linked.has(frame.id) || parents.has(frame.id)
    );
    if (conflicts.length > 0) {
      throw new CemeteryMapConflictError(
        conflicts.map((frame) => ({
          sourceKey: frame.source_key ?? '',
          sectionKey: frame.section_key,
          label: frame.label,
        }))
      );
    }
    for (const part of chunk(gone, CHUNK)) {
      await tx.cemeteryMapFrame.updateMany({
        where: { id: { in: part.map((frame) => frame.id) } },
        data: { deleted_at: new Date() },
      });
    }
  }

  const toCreate = wanted.filter((frame) => !savedByKey.has(frame.source_key));
  for (const part of chunk(toCreate, CHUNK)) {
    await tx.cemeteryMapFrame.createMany({
      data: part.map((frame) => ({ ...frame, map_id: mapId })),
    });
  }

  let updated = 0;
  let kept = 0;
  for (const frame of wanted) {
    const before = savedByKey.get(frame.source_key);
    if (!before) continue;
    if (before.edited_by !== null) {
      kept += 1;
      continue;
    }
    const { source_key, kind, section_key, label, corners, plot_map_id, unsellable, deleted_at } =
      before;
    const current = {
      source_key,
      kind,
      section_key,
      label,
      corners,
      plot_map_id,
      unsellable,
      deleted_at,
    };
    if (isDeepStrictEqual(current, frame)) continue;
    await tx.cemeteryMapFrame.update({ where: { id: before.id }, data: frame });
    updated += 1;
  }
  return { created: toCreate.length, updated, retired: gone.length, kept };
}

/** dryRun の時は、同じ処理をしてから全部取り消し、件数だけ返す */
export async function importCemeteryMap(
  prisma: PrismaClient,
  file: CemeteryMapFile,
  { dryRun }: { dryRun: boolean }
): Promise<ImportResult> {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await lockCemeteryMap(tx);
        const mapId = await saveMap(tx, file);
        const frames = await saveFrames(tx, mapId, file);
        const links = await relinkInTransaction(tx);
        if (!links) throw new Error('取り込んだ地図が見つかりません');
        const result = { ...frames, ...links };
        if (dryRun) throw new DryRunRollback(result);
        return result;
      },
      { timeout: 120_000, maxWait: 10_000 }
    );
  } catch (error) {
    if (error instanceof DryRunRollback) return error.result;
    throw error;
  }
}
