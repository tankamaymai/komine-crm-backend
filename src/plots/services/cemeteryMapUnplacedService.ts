/**
 * 霊園の地図: 場所を職員が決める必要のある区画の一覧
 *
 * どの枠にもつながっていない区画と、場所を決めた後に番号か区が変わった区画を出す。
 */
import type { PrismaClient } from '@prisma/client';

import { CemeteryMapBase, needsCheck } from './cemeteryMapLinkService';
import { findCandidates, MatchPlot } from './cemeteryMapMatching';
import { loadSectionPeriodMap, resolvePeriod } from './inventoryService';
import { OVERLAY_PLOT_INCLUDE, PlotMapOverlayItem, toOverlayItem } from './plotMapService';

export interface UnplacedPlot {
  physicalPlotId: string;
  plotNumber: string;
  displayNumber: string | null;
  areaName: string;
  status: PlotMapOverlayItem['overlayStatus'];
  contractPlotId: string | null;
  contractorName: string | null;
  /** check は、場所を決めた後に番号か区が変わった区画 */
  reason: 'unplaced' | 'check';
  /** unplaced は候補の枠、check は今つながっている枠 */
  frameIds: string[];
}

export interface UnplacedGroup {
  key: string;
  /** 地図の区。地図の区が決まらない時は null */
  sectionKey: string | null;
  title: string;
  period: string;
  plots: UnplacedPlot[];
}

const byNumber = new Intl.Collator('ja', { numeric: true });
const STATUS_ORDER = { contracted: 0, reserved: 1, vacant: 2 } as const;
const numberOf = (plot: UnplacedPlot): string => plot.displayNumber ?? plot.plotNumber;

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

export async function listUnplacedPlots(prisma: PrismaClient): Promise<UnplacedGroup[]> {
  const map = await prisma.cemeteryMap.findFirst({ select: { id: true, base: true } });
  if (!map) return [];
  const { sections } = map.base as unknown as CemeteryMapBase;

  const [frames, links, plots, periods] = await Promise.all([
    prisma.cemeteryMapFrame.findMany({
      where: { map_id: map.id, deleted_at: null },
      select: { id: true, kind: true, section_key: true, label: true },
      orderBy: { id: 'asc' },
    }),
    prisma.cemeteryMapFramePlot.findMany({
      where: { frame: { deleted_at: null } },
      select: { frame_id: true, physical_plot_id: true, source: true, linked_as: true },
    }),
    prisma.physicalPlot.findMany({
      where: { deleted_at: null },
      select: { id: true, area_name: true, display_number: true, plot_number: true },
    }),
    loadSectionPeriodMap(prisma),
  ]);

  const linksByPlot = groupBy(links, (link) => link.physical_plot_id);
  const toCheck = new Map<string, string[]>();
  const listed = plots.filter((plot) => {
    const own = linksByPlot.get(plot.id);
    if (!own) return true;
    const isRenamed = own.some((link) => needsCheck(link, plot));
    if (isRenamed) {
      toCheck.set(
        plot.id,
        own.map((link) => link.frame_id)
      );
    }
    return isRenamed;
  });

  const candidates = findCandidates(
    sections,
    frames.map((frame) => ({
      id: frame.id,
      kind: frame.kind === 'facility' ? 'facility' : 'grave',
      sectionKey: frame.section_key,
      label: frame.label,
      staffLinked: false,
    })),
    listed.map(
      (plot): MatchPlot => ({
        id: plot.id,
        areaName: plot.area_name,
        displayNumber: plot.display_number,
        plotNumber: plot.plot_number,
        staffLinked: false,
      })
    )
  );
  const details = await prisma.physicalPlot.findMany({
    where: { id: { in: listed.map((plot) => plot.id) } },
    include: OVERLAY_PLOT_INCLUDE,
  });

  const sectionByKey = new Map(sections.map((section) => [section.key, section]));
  const sectionOf = (plot: UnplacedPlot) =>
    sectionByKey.get(candidates.get(plot.physicalPlotId)?.sectionKey ?? '');
  const items = details.map((row): UnplacedPlot => {
    const plot = toOverlayItem(row);
    const linked = toCheck.get(plot.id);
    return {
      physicalPlotId: plot.id,
      plotNumber: plot.plotNumber,
      displayNumber: plot.displayNumber,
      areaName: plot.areaName,
      status: plot.overlayStatus,
      contractPlotId: plot.contractPlotId,
      contractorName: plot.contractorName,
      reason: linked ? 'check' : 'unplaced',
      frameIds: linked ?? candidates.get(plot.id)?.frameIds ?? [],
    };
  });

  const sectionOrder = new Map(sections.map((section, index) => [section.key, index]));
  const orderOf = (group: UnplacedGroup) =>
    group.sectionKey === null ? sections.length : (sectionOrder.get(group.sectionKey) ?? 0);

  return [...groupBy(items, (plot) => sectionOf(plot)?.key ?? `台帳:${plot.areaName}`)]
    .map(([key, group]): UnplacedGroup => {
      const [first] = group;
      const section = first && sectionOf(first);
      const areaName = first?.areaName ?? '';
      return {
        key,
        sectionKey: section?.key ?? null,
        title: section?.title ?? areaName,
        period: section?.period ?? resolvePeriod(areaName, periods),
        plots: group.sort(
          (a, b) =>
            STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
            byNumber.compare(numberOf(a), numberOf(b))
        ),
      };
    })
    .sort((a, b) => orderOf(a) - orderOf(b) || byNumber.compare(a.title, b.title));
}
