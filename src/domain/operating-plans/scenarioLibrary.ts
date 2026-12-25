import { paRowKey, samePaValues, type StoredPaRow } from '@/domain/route/paConfigMerge';

export type Scenario = {
  id: string; number: number; label: string; config_id: string | null; revision: number | null;
  effective_from: string | null; source_name: string | null; row_count: number; missing_distance_rows: number;
};
export const scenarioLabel = (scenario: Pick<Scenario, 'number' | 'label'>) =>
  `PA${scenario.number}${scenario.number === 1 ? ' · Mặc định' : scenario.label ? ` · ${scenario.label}` : ' · Thay thế'}`;

export function diffScenarioRows(current: StoredPaRow[], incoming: StoredPaRow[]) {
  const before = new Map(current.map(row => [paRowKey(row.route_code, row.route_end_key), row]));
  const after = new Map(incoming.map(row => [paRowKey(row.route_code, row.route_end_key), row]));
  return {
    added: incoming.filter(row => !before.has(paRowKey(row.route_code, row.route_end_key))),
    removed: current.filter(row => !after.has(paRowKey(row.route_code, row.route_end_key))),
    changed: incoming.filter(row => {
      const old = before.get(paRowKey(row.route_code, row.route_end_key));
      return old && !samePaValues(old, row);
    }),
  };
}
