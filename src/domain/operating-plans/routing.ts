export type TaskRouting = {
  config_id?: string;
  plan_name?: string;
  plan_version?: number;
  station_name?: string;
  previous_station_name?: string;
  changed_at?: string;
  origin_station_id?: string;
  origin_station_name?: string;
  transfer_station_id?: string;
  transfer_station_name?: string;
  transfer_distance_km?: number;
  travel_minutes?: number;
  outbound_km?: number | null;
  return_km?: number | null;
};

export function currentOperatingDate(now = new Date()) {
  const vietnam = new Date(now.valueOf() + 7 * 3600000);
  if (vietnam.getUTCHours() < 8) vietnam.setUTCDate(vietnam.getUTCDate() - 1);
  return vietnam.toISOString().slice(0, 10);
}
