/**
 * 霊園の地図: 1つの契約のお墓が、地図のどこにあるか
 *
 * 違うお墓へ案内しないため、結びついた枠が無い時は近い場所を当てずに unplaced を返す。
 */
import type { PrismaClient } from '@prisma/client';

import { todayJstAsUtcDate } from '../../utils/dateUtils';
import type { CemeteryMapBase } from './cemeteryMapLinkService';
import { isAreaOf } from './cemeteryMapMatching';
import { loadSectionPeriodMap, resolvePeriod } from './inventoryService';
import { PlotMapOverlayItem, overlayStatusOf } from './plotMapService';

export interface CemeteryMapLocation {
  contractPlotId: string;
  physicalPlotId: string;
  state: 'placed' | 'unplaced' | 'terminated';
  status: PlotMapOverlayItem['overlayStatus'];
  contractorName: string | null;
  period: string;
  /** 地図の区名。地図の区が決まらない時は台帳の区名 */
  sectionTitle: string;
  plotNumber: string;
  displayNumber: string | null;
  /** 印を付ける枠。placed の時だけ入る */
  frameIds: string[];
  /** placed は枠の区。unplaced は、台帳の区名から一つに決まる時だけ */
  sectionKey: string | null;
  facility: boolean;
  /** 施設の中の並びを示す区画図 */
  plotMapId: string | null;
  /** 合祀の予定日を過ぎている（当日を含む） */
  burialDue: boolean;
}

export async function locateContractPlot(
  prisma: PrismaClient,
  contractPlotId: string,
  today: Date = todayJstAsUtcDate()
): Promise<CemeteryMapLocation | null> {
  const contract = await prisma.contractPlot.findFirst({
    where: { id: contractPlotId, deleted_at: null, physicalPlot: { deleted_at: null } },
    select: {
      id: true,
      contract_status: true,
      reservation_date: true,
      physicalPlot: {
        select: { id: true, area_name: true, plot_number: true, display_number: true },
      },
      saleContractRoles: {
        where: { deleted_at: null, role: 'contractor' },
        select: { customer: { select: { name: true } } },
      },
      collectiveBurial: { select: { billing_scheduled_date: true, deleted_at: true } },
    },
  });
  if (!contract) return null;

  const { physicalPlot: plot, collectiveBurial: burial } = contract;
  const [map, periods] = await Promise.all([
    prisma.cemeteryMap.findFirst({ select: { id: true, base: true } }),
    loadSectionPeriodMap(prisma),
  ]);
  const isTerminated = contract.contract_status === 'terminated';
  const links =
    map && !isTerminated
      ? await prisma.cemeteryMapFramePlot.findMany({
          where: { physical_plot_id: plot.id, frame: { deleted_at: null, map_id: map.id } },
          select: {
            frame: { select: { id: true, kind: true, section_key: true, plot_map_id: true } },
          },
        })
      : [];

  const frames = links.map((link) => link.frame);
  const sections = (map?.base as unknown as CemeteryMapBase | undefined)?.sections ?? [];
  const sameArea = sections.filter((section) => section.areas.includes(plot.area_name));
  const section = frames[0]
    ? sections.find((item) => item.key === frames[0]?.section_key)
    : sameArea.length === 1
      ? sameArea[0]
      : undefined;
  // 職員がほかの区の枠につないだ時、案内の紙に違う区の名前を出さない
  const named = section && isAreaOf(section, plot.area_name) ? section : undefined;
  const facility = frames.find((frame) => frame.kind === 'facility');

  return {
    contractPlotId: contract.id,
    physicalPlotId: plot.id,
    state: isTerminated ? 'terminated' : frames.length > 0 ? 'placed' : 'unplaced',
    status: overlayStatusOf([contract]),
    contractorName: contract.saleContractRoles[0]?.customer.name ?? null,
    period: named?.period ?? resolvePeriod(plot.area_name, periods),
    sectionTitle: named?.title ?? plot.area_name,
    plotNumber: plot.plot_number,
    displayNumber: plot.display_number,
    frameIds: frames.map((frame) => frame.id),
    sectionKey: isTerminated ? null : (section?.key ?? null),
    facility: facility != null,
    plotMapId: facility?.plot_map_id ?? null,
    burialDue:
      burial?.billing_scheduled_date != null &&
      burial.deleted_at === null &&
      burial.billing_scheduled_date.getTime() <= today.getTime(),
  };
}
