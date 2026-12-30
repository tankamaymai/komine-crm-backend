/**
 * 霊園の地図: つながる区画の状態から、枠の状態を決める
 */
import type { PlotMapOverlayItem } from './plotMapService';

export type PlotStatus = PlotMapOverlayItem['overlayStatus'];

export type FrameStatus =
  | 'contracted'
  | 'partial'
  | 'reserved'
  | 'vacant'
  | 'unsellable'
  | 'unlinked';

export function frameStatus(plots: PlotStatus[], unsellable: boolean): FrameStatus {
  if (unsellable && !plots.includes('contracted')) return 'unsellable';
  if (plots.length === 0) return 'unlinked';
  if (plots.every((status) => status === 'vacant')) return 'vacant';
  if (plots.includes('vacant')) return 'partial';
  return plots.includes('reserved') ? 'reserved' : 'contracted';
}
