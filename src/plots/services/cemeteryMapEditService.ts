/**
 * 霊園の地図: 職員が地図を直す（場所を決める・枠を足す・分ける・元に戻す）
 *
 * 直したあとは自動の結びつきも作り直す。その時、直していない区画の場所が巻き添えで
 * 変わらないよう、外れてしまう物は元の場所のまま職員の結びつきとして残す。
 */
import type { Prisma, PrismaClient } from '@prisma/client';

import { ConflictError, NotFoundError, ValidationError } from '../../middleware/errorHandler';
import {
  CemeteryMapBase,
  linkedAs,
  lockCemeteryMap,
  pairKey,
  relinkInTransaction,
} from './cemeteryMapLinkService';
import type { FramePlotLink } from './cemeteryMapMatching';

type Tx = Prisma.TransactionClient;
export type Corners = Array<[number, number]>;

export interface SetFramePlotsInput {
  /** 画面が読んだ時の枠の更新日時。違っていれば、ほかの人が先に直している */
  updatedAt: string;
  /** この枠につなぐ区画の全部。空なら番号による自動の結びつきに戻る */
  physicalPlotIds: string[];
  /** 新しく加える区画の、今の場所も残す（二つの枠にまたがるお墓） */
  keepOthers?: boolean;
}

export interface AddFrameInput {
  sectionKey: string;
  label: string | null;
  corners: Corners;
  physicalPlotIds: string[];
  keepOthers?: boolean;
}

export interface SplitFrameInput {
  updatedAt: string;
  parts: Array<{ label: string | null; corners: Corners; physicalPlotIds: string[] }>;
}

export interface EditResult {
  /** 直したあとに選んで見せる枠 */
  frameIds: string[];
}

interface EditContext {
  tx: Tx;
  staffId: number;
  /** わざと外した結びつき。巻き添えで外れた物と区別する */
  released: Set<string>;
}

/** これより狭い枠は、押せず見えないので足させない（地図の点の単位） */
const MIN_AREA = 1;
/** お墓の枠一つにつなげる区画の数。施設の枠には、多くの区画がまとめて入る */
const MAX_GRAVE_PLOTS = 20;

const CHANGED_BY_OTHERS =
  'ほかの人が先にこの場所を直しています。地図を読み直してから、もう一度お試しください';

async function activeLinks(tx: Tx): Promise<FramePlotLink[]> {
  const rows = await tx.cemeteryMapFramePlot.findMany({
    where: { frame: { deleted_at: null }, physicalPlot: { deleted_at: null } },
    select: { frame_id: true, physical_plot_id: true },
  });
  return rows.map((row) => ({ frameId: row.frame_id, plotId: row.physical_plot_id }));
}

async function loadPlots(tx: Tx, ids: string[]) {
  const plots = await tx.physicalPlot.findMany({
    where: { id: { in: ids }, deleted_at: null },
    select: { id: true, area_name: true, display_number: true, plot_number: true },
  });
  return new Map(plots.map((plot) => [plot.id, plot]));
}

async function linkByStaff({ tx, staffId }: EditContext, links: FramePlotLink[]): Promise<void> {
  if (links.length === 0) return;
  const plots = await loadPlots(tx, [...new Set(links.map((link) => link.plotId))]);
  await tx.cemeteryMapFramePlot.createMany({
    data: links.map((link) => {
      const plot = plots.get(link.plotId);
      if (!plot) throw new ValidationError('選んだ区画が台帳に見つかりません');
      return {
        frame_id: link.frameId,
        physical_plot_id: link.plotId,
        source: 'staff',
        linked_as: linkedAs(plot),
        created_by: staffId,
      };
    }),
  });
}

/** 地図の書き換えを1件ずつ順番に行い、終わりに自動の結びつきを作り直す */
async function editMap(
  prisma: PrismaClient,
  staffId: number,
  change: (context: EditContext) => Promise<EditResult>
): Promise<EditResult> {
  return prisma.$transaction(
    async (tx) => {
      await lockCemeteryMap(tx);
      const before = await activeLinks(tx);
      const context: EditContext = { tx, staffId, released: new Set() };
      const result = await change(context);

      // 残した結びつきが別の自動の結びつきを外すことがあるので、外れる物が無くなるまで繰り返す
      for (;;) {
        await relinkInTransaction(tx);
        const frames = await tx.cemeteryMapFrame.findMany({
          where: { deleted_at: null },
          select: { id: true },
        });
        const active = new Set(frames.map((frame) => frame.id));
        const now = new Set((await activeLinks(tx)).map(pairKey));
        const lost = before.filter(
          (link) =>
            active.has(link.frameId) &&
            !now.has(pairKey(link)) &&
            !context.released.has(pairKey(link))
        );
        if (lost.length === 0) return result;
        await linkByStaff(context, lost);
      }
    },
    { timeout: 15_000, maxWait: 5_000 }
  );
}

async function findFrame(tx: Tx, frameId: string, updatedAt: string) {
  const frame = await tx.cemeteryMapFrame.findFirst({ where: { id: frameId, deleted_at: null } });
  if (!frame) throw new NotFoundError('地図の枠が見つかりません');
  if (frame.updated_at.getTime() !== new Date(updatedAt).getTime()) {
    throw new ConflictError(CHANGED_BY_OTHERS);
  }
  return frame;
}

/** 分割をさかのぼった元の枠。元に戻す時のため、ここに残した結びつきは消さない */
async function ancestorsOf(tx: Tx, parentId: string | null): Promise<string[]> {
  const ids: string[] = [];
  let next = parentId;
  while (next && !ids.includes(next)) {
    ids.push(next);
    const frame = await tx.cemeteryMapFrame.findFirst({ where: { id: next } });
    next = frame?.parent_id ?? null;
  }
  return ids;
}

/** 区画を今の場所から外す。使わない印の枠に残る結びつきも、戻した時に二重にならないよう消す */
async function releasePlots(
  { tx, released }: EditContext,
  plotIds: string[],
  keepFrameIds: string[]
): Promise<void> {
  if (plotIds.length === 0) return;
  const rows = await tx.cemeteryMapFramePlot.findMany({
    where: { physical_plot_id: { in: plotIds } },
    select: { frame_id: true, physical_plot_id: true },
  });
  const links = rows
    .map((row) => ({ frameId: row.frame_id, plotId: row.physical_plot_id }))
    .filter((link) => !keepFrameIds.includes(link.frameId));
  if (links.length === 0) return;
  links.forEach((link) => released.add(pairKey(link)));
  await tx.cemeteryMapFramePlot.deleteMany({
    where: { OR: links.map((link) => ({ frame_id: link.frameId, physical_plot_id: link.plotId })) },
  });
  // 元の枠を開いたままの人が、古い内容で上書きしないようにする
  await tx.cemeteryMapFrame.updateMany({
    where: { id: { in: links.map((link) => link.frameId) }, deleted_at: null },
    data: { updated_at: new Date() },
  });
}

async function assertPlotsExist(tx: Tx, plotIds: string[]): Promise<void> {
  const plots = await loadPlots(tx, plotIds);
  if (plotIds.some((id) => !plots.has(id))) {
    throw new ValidationError('選んだ区画が台帳に見つかりません');
  }
}

const cross = (a: number[], b: number[], c: number[]): number =>
  ((b[0] ?? 0) - (a[0] ?? 0)) * ((c[1] ?? 0) - (b[1] ?? 0)) -
  ((b[1] ?? 0) - (a[1] ?? 0)) * ((c[0] ?? 0) - (b[0] ?? 0));

function assertCorners(map: { width: number; height: number }, corners: Corners): void {
  if (corners.some(([x, y]) => x < 0 || y < 0 || x > map.width || y > map.height)) {
    throw new ValidationError('枠が地図の外にはみ出しています');
  }
  const turns = corners.map((corner, index) =>
    cross(corner, corners[(index + 1) % 4] ?? corner, corners[(index + 2) % 4] ?? corner)
  );
  const area =
    Math.abs(
      corners.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = corners[(index + 1) % 4] ?? [x, y];
        return sum + x * nextY - nextX * y;
      }, 0)
    ) / 2;
  const sameTurn = turns.every((turn) => turn > 0) || turns.every((turn) => turn < 0);
  if (corners.length !== 4 || !sameTurn || area < MIN_AREA) {
    throw new ValidationError('枠の形が正しくありません');
  }
}

async function findMap(tx: Tx) {
  const map = await tx.cemeteryMap.findFirst();
  if (!map) throw new NotFoundError('霊園の地図がまだ登録されていません');
  return map;
}

/** 枠につなぐ区画を決める */
export async function setFramePlots(
  prisma: PrismaClient,
  frameId: string,
  input: SetFramePlotsInput,
  staffId: number
): Promise<EditResult> {
  return editMap(prisma, staffId, async (context) => {
    const { tx, released } = context;
    const frame = await findFrame(tx, frameId, input.updatedAt);
    const plotIds = [...new Set(input.physicalPlotIds)];
    if (frame.kind === 'grave' && plotIds.length > MAX_GRAVE_PLOTS) {
      throw new ValidationError(`一つの枠につなげる区画は${MAX_GRAVE_PLOTS}件までです`);
    }
    await assertPlotsExist(tx, plotIds);

    const linked = await tx.cemeteryMapFramePlot.findMany({
      where: { frame_id: frameId },
      select: { physical_plot_id: true, source: true },
    });
    const before = new Set(linked.map((row) => row.physical_plot_id));
    for (const plotId of before) {
      if (!plotIds.includes(plotId)) released.add(pairKey({ frameId, plotId }));
    }
    // 中身を変えずに保存した時は、今の番号で確かめたことにする。
    // ほかの区画を足し引きした時は、前に決めた時の控えを残す。
    // 施設の枠は区画を足しても自動で結び続けるので、自動の物はそのままにする
    const confirmed = before.size === plotIds.length && plotIds.every((id) => before.has(id));
    const kept = linked
      .filter((row) => (row.source === 'staff' ? !confirmed : frame.kind === 'facility'))
      .map((row) => row.physical_plot_id)
      .filter((id) => plotIds.includes(id));
    await tx.cemeteryMapFramePlot.deleteMany({
      where: {
        frame_id: frameId,
        physical_plot_id: {
          in: linked.map((row) => row.physical_plot_id).filter((id) => !kept.includes(id)),
        },
      },
    });

    if (!input.keepOthers) {
      const added = plotIds.filter((id) => !before.has(id));
      await releasePlots(context, added, await ancestorsOf(tx, frame.parent_id));
    }
    await linkByStaff(
      context,
      plotIds.filter((id) => !kept.includes(id)).map((plotId) => ({ frameId, plotId }))
    );
    await tx.cemeteryMapFrame.update({
      where: { id: frameId },
      data: { updated_at: new Date() },
    });
    return { frameIds: [frameId] };
  });
}

/** 地図に無いお墓の枠を足す */
export async function addFrame(
  prisma: PrismaClient,
  input: AddFrameInput,
  staffId: number
): Promise<EditResult> {
  return editMap(prisma, staffId, async (context) => {
    const { tx } = context;
    const map = await findMap(tx);
    const { sections } = map.base as unknown as CemeteryMapBase;
    if (!sections.some((section) => section.key === input.sectionKey)) {
      throw new ValidationError('選んだ区が地図に見つかりません');
    }
    assertCorners(map, input.corners);
    const plotIds = [...new Set(input.physicalPlotIds)];
    await assertPlotsExist(tx, plotIds);

    if (!input.keepOthers) await releasePlots(context, plotIds, []);
    const frame = await tx.cemeteryMapFrame.create({
      data: {
        map_id: map.id,
        kind: 'grave',
        section_key: input.sectionKey,
        label: input.label,
        corners: input.corners,
        edited_by: staffId,
      },
    });
    await linkByStaff(
      context,
      plotIds.map((plotId) => ({ frameId: frame.id, plotId }))
    );
    return { frameIds: [frame.id] };
  });
}

/** 1つのお墓の枠を分ける。元の枠は消さず、使わない印を付けて残す */
export async function splitFrame(
  prisma: PrismaClient,
  frameId: string,
  input: SplitFrameInput,
  staffId: number
): Promise<EditResult> {
  return editMap(prisma, staffId, async (context) => {
    const { tx } = context;
    const map = await findMap(tx);
    const frame = await findFrame(tx, frameId, input.updatedAt);
    if (frame.kind !== 'grave') throw new ValidationError('お墓の枠だけを分けられます');
    input.parts.forEach((part) => assertCorners(map, part.corners));
    const assigned = new Set(input.parts.flatMap((part) => part.physicalPlotIds));
    await assertPlotsExist(tx, [...assigned]);

    const linked = await tx.cemeteryMapFramePlot.findMany({
      where: { frame_id: frameId, physicalPlot: { deleted_at: null } },
      select: { physical_plot_id: true },
    });
    const before = linked.map((row) => row.physical_plot_id);
    const homeless = before.filter((id) => !assigned.has(id));
    if (homeless.length > 0) {
      const plots = await loadPlots(tx, homeless);
      const names = [...plots.values()].map((plot) => plot.display_number ?? plot.plot_number);
      throw new ValidationError(
        `つながっている区画（${names.join('、')}）を、分けたあとのどの枠に入れるか選んでください`
      );
    }

    await releasePlots(
      context,
      [...assigned].filter((id) => !before.includes(id)),
      await ancestorsOf(tx, frameId)
    );
    await tx.cemeteryMapFrame.update({
      where: { id: frameId },
      data: { deleted_at: new Date(), edited_by: staffId },
    });
    const frameIds: string[] = [];
    for (const part of input.parts) {
      const created = await tx.cemeteryMapFrame.create({
        data: {
          map_id: map.id,
          kind: 'grave',
          section_key: frame.section_key,
          label: part.label,
          corners: part.corners,
          unsellable: frame.unsellable,
          parent_id: frameId,
          edited_by: staffId,
        },
      });
      frameIds.push(created.id);
      await linkByStaff(
        context,
        [...new Set(part.physicalPlotIds)].map((plotId) => ({ frameId: created.id, plotId }))
      );
    }
    return { frameIds };
  });
}

/** 分けた枠の中に、さらに分けて今も使っている枠があるか */
async function hasActiveSplits(tx: Tx, parentIds: string[]): Promise<boolean> {
  let level = parentIds;
  while (level.length > 0) {
    const children = await tx.cemeteryMapFrame.findMany({
      where: { parent_id: { in: level } },
      select: { id: true, deleted_at: true },
    });
    if (children.some((child) => child.deleted_at === null)) return true;
    level = children.map((child) => child.id);
  }
  return false;
}

/** 職員が足した枠・分けた枠を、する前の状態に戻す */
export async function undoFrame(
  prisma: PrismaClient,
  frameId: string,
  updatedAt: string,
  staffId: number
): Promise<EditResult> {
  return editMap(prisma, staffId, async ({ tx }) => {
    const frame = await findFrame(tx, frameId, updatedAt);
    if (frame.source_key !== null) {
      throw new ValidationError('もとから地図にある枠は消せません');
    }

    const retired = frame.parent_id
      ? await tx.cemeteryMapFrame.findMany({ where: { parent_id: frame.parent_id } })
      : [frame];
    const parent = frame.parent_id
      ? await tx.cemeteryMapFrame.findFirst({ where: { id: frame.parent_id } })
      : null;
    const ids = retired.map((item) => item.id);
    if (await hasActiveSplits(tx, ids)) {
      throw new ConflictError('分けた枠がさらに分けられています。先にそちらを元に戻してください');
    }

    await tx.cemeteryMapFramePlot.deleteMany({ where: { frame_id: { in: ids } } });
    await tx.cemeteryMapFrame.updateMany({
      where: { id: { in: ids }, deleted_at: null },
      data: { deleted_at: new Date(), edited_by: staffId },
    });
    if (!parent) return { frameIds: [] };
    await tx.cemeteryMapFrame.update({
      where: { id: parent.id },
      // 取り込んだままの形に戻るので、次の取り込みでまた直せるようにする
      data: { deleted_at: null, edited_by: parent.source_key === null ? staffId : null },
    });
    return { frameIds: [parent.id] };
  });
}
