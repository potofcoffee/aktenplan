import { PlanSearch } from './search.js';
import type { PlanSnapshot } from './types.js';

export interface PlanService {
  readonly snapshot: PlanSnapshot;
  readonly search: PlanSearch;
}
export function createPlanService(snapshot: PlanSnapshot): PlanService {
  return Object.freeze({ snapshot, search: new PlanSearch(snapshot) });
}
