/**
 * 区画図用: 区の物理区画に契約・予約を重ねる
 */
import { Prisma, PrismaClient } from '@prisma/client';

import { PLOT_MAP_SPECS, PlotMapId } from './plotMapSpecs';

export type { PlotMapId };

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface PlotMapOverlayItem {
  id: string;
  plotNumber: string;
  displayNumber: string | null;
  areaName: string;
  areaSqm: number;
  overlayStatus: 'vacant' | 'reserved' | 'contracted';
  contractorName: string | null;
  reservationDate: string | null;
  contractPlotId: string | null;
}

function toIsoDate(value: Date | null): string | null {
  if (!value) return null;
  return value.toISOString().slice(0, 10);
}

function contractorName(roles: Array<{ customer: { name: string } | null }>): string | null {
  return roles[0]?.customer?.name ?? null;
}

interface OverlayContract {
  contract_status: string;
  reservation_date: Date | null;
}

/** 区画の状態を決めている契約。空きなら null */
function overlayContract<T extends OverlayContract>(
  contracts: T[]
): { status: 'contracted' | 'reserved'; contract: T } | null {
  const active = contracts.find((contract) => contract.contract_status === 'active');
  if (active) return { status: 'contracted', contract: active };
  const reserved = contracts.find(
    (contract) => contract.reservation_date != null && contract.contract_status !== 'terminated'
  );
  return reserved ? { status: 'reserved', contract: reserved } : null;
}

export function overlayStatusOf(contracts: OverlayContract[]): PlotMapOverlayItem['overlayStatus'] {
  return overlayContract(contracts)?.status ?? 'vacant';
}

/** 区画に契約・予約・契約者名を重ねるために読む項目 */
export const OVERLAY_PLOT_INCLUDE = {
  contractPlots: {
    where: { deleted_at: null },
    select: {
      id: true,
      contract_status: true,
      reservation_date: true,
      contract_area_sqm: true,
      saleContractRoles: {
        where: { deleted_at: null, role: 'contractor' },
        select: { customer: { select: { name: true } } },
      },
    },
  },
} satisfies Prisma.PhysicalPlotInclude;

type OverlayPlot = Prisma.PhysicalPlotGetPayload<{ include: typeof OVERLAY_PLOT_INCLUDE }>;

export function toOverlayItem(plot: OverlayPlot): PlotMapOverlayItem {
  const current = overlayContract(plot.contractPlots);
  return {
    id: plot.id,
    plotNumber: plot.plot_number,
    displayNumber: plot.display_number,
    areaName: plot.area_name,
    areaSqm: Number(plot.area_sqm),
    overlayStatus: current?.status ?? 'vacant',
    contractorName: current ? contractorName(current.contract.saleContractRoles) : null,
    reservationDate: current ? toIsoDate(current.contract.reservation_date) : null,
    contractPlotId: current?.contract.id ?? null,
  };
}

export async function getPlotMapOverlays(
  prisma: DbClient,
  options: { mapId: PlotMapId }
): Promise<PlotMapOverlayItem[]> {
  const spec = PLOT_MAP_SPECS[options.mapId];
  if (!spec) return [];

  const plots = await prisma.physicalPlot.findMany({
    where: {
      deleted_at: null,
      OR: [
        { area_name: { in: spec.areaNames } },
        ...spec.displayPrefixes.map((prefix) => ({
          display_number: { startsWith: prefix, mode: 'insensitive' as const },
        })),
      ],
    },
    include: OVERLAY_PLOT_INCLUDE,
  });

  return plots.map(toOverlayItem);
}
