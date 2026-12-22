export type VehicleReceivingControl = { locked: boolean; note: string; updatedAt: string };

export const MAX_RECEIVING_NOTE_LENGTH = 500;

export const isReceivingStage = (status: string) => status === 'chua_sac' || status === 'giao_tram_sac' || status === 'doi_sac';
