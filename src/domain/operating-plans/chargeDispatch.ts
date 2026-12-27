export type DispatchChoice = 'auto' | 'return' | 'transfer';
export type StationVehicle = {
  taskId: string; vehicleId: string; plate: string; stationId: string; stationName: string;
  soc: number | null; observedAt: string | null; validSoc: boolean; updatedAt: string;
  choice: DispatchChoice; decision: 'return' | 'transfer' | 'unknown'; reason: string; targetSoc: number;
  destinationName?: string; distanceKm?: number | null;
};
export type ChargeDispatch = {
  serviceDate: string | null; canSetPolicy: boolean;
  policy: { targetSoc: number; maxAgeMinutes: number }; vehicles: StationVehicle[];
};
export type RoadPair = {
  fromKind: 'depot' | 'station'; fromId: string; toKind: 'depot' | 'station'; toId: string;
  fromName: string; toName: string;
  fromLat: number | null; fromLng: number | null; toLat: number | null; toLng: number | null;
};
export const flowLabel = (value: StationVehicle['decision']) =>
  value === 'return' ? 'Trả bãi' : value === 'transfer' ? 'Chuyển trạm' : 'Cần chọn';
