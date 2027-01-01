/**
 * Plot Controllers Index
 * すべてのプロットコントローラー関数をエクスポート
 */

export { getPlots } from './getPlots';
export { getGraveClassifications } from './getGraveClassifications';
export { getPlotById } from './getPlotById';
export { createPlot } from './createPlot';
export { createPhysicalPlot } from './createPhysicalPlot';
export { createPhysicalPlotsBulk } from './createPhysicalPlotsBulk';
export { updatePlot } from './updatePlot';
export { deletePlot } from './deletePlot';
export { restoreContract } from './restoreContract';
export { terminateContract } from './terminateContract';
export { terminateAllByContractor } from './terminateAllByContractor';
export { changeContractor } from './changeContractor';
export { getPlotContracts } from './getPlotContracts';
export { createPlotContract } from './createPlotContract';
export { getPlotInventory } from './getPlotInventory';

// 在庫管理API
export { getInventorySummary } from './getInventorySummary';
export { getInventoryPeriods } from './getInventoryPeriods';
export { getInventorySections } from './getInventorySections';
export { getInventoryAreas } from './getInventoryAreas';
export { getVacantPlots } from './getVacantPlots';
export { getContractorPlots } from './getContractorPlots';
export { getPlotMap } from './getPlotMap';
export { putPlotMapPositions } from './putPlotMapPositions';
export {
  getCemeteryMap,
  getCemeteryMapStatus,
  getCemeteryMapFrame,
  searchCemeteryMap,
  locateCemeteryMap,
  getUnplacedCemeteryPlots,
  putCemeteryMapFramePlots,
  postCemeteryMapFrame,
  postCemeteryMapFrameSplit,
  deleteCemeteryMapFrame,
} from './cemeteryMap';
export { getInventoryMonthlyReport } from './getInventoryMonthlyReport';
export { getInventoryVacantLedger, getInventorySalesLedger } from './getInventoryLedger';

// 履歴管理API
export { getPlotHistory } from './getPlotHistory';
