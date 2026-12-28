import { z } from 'zod';
import type { DutyRosterTripRow, ParseDutyRosterResult } from './parseDutyRosterSheet';

export const MAX_ROSTER_FILES = 50;
// Leave room below the Vercel request limit and count UTF-8 bytes at submission.
export const MAX_ROSTER_PAYLOAD_BYTES = 4_000_000;

const tripSchema = z.object({
  diemDau: z.string().min(1).max(300),
  endOrdinal: z.number().int().min(0).max(1),
  soTai: z.number().finite(),
  gioXB: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  bienSo: z.string().min(1).max(40),
});

const serviceDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
});

const fileSchema = z.object({
  fileName: z.string().min(1).max(255),
  routeCode: z.string().regex(/^\d{1,4}$/),
  date: serviceDateSchema,
  rowsRead: z.number().int().positive(),
  terminals: z.array(z.string().min(1).max(300)).min(1).max(2),
  trips: z.array(tripSchema).min(1).max(5000),
});

export const batchDutyRosterSchema = z.object({
  mode: z.enum(['preview', 'commit']),
  serviceDate: z.union([serviceDateSchema, z.literal('')]),
  files: z.array(fileSchema).min(1).max(MAX_ROSTER_FILES),
  newVehicles: z.array(z.object({
    licensePlate: z.string().min(1).max(40),
    vehicleTypeCode: z.string().max(40),
  })).default([]),
});

export type BatchDutyRosterFile = z.infer<typeof fileSchema>;
export type BatchDutyRosterInput = z.infer<typeof batchDutyRosterSchema>;

export function prepareDutyRosterFile(fileName: string, roster: ParseDutyRosterResult): BatchDutyRosterFile {
  if (!roster.header || roster.errors.length) {
    throw new Error(`File ${fileName}: ${roster.errors.join(' ') || 'Không đọc được bảng tài.'}`);
  }
  const [day, month, year] = roster.header.ngay.split('/');
  const firstTripByPlate = new Map<string, DutyRosterTripRow>();
  const terminals = new Set<string>();
  for (const trip of roster.trips) {
    if (!tripSchema.safeParse(trip).success) {
      throw new Error(`File ${fileName}: Giờ xuất bến, biển số hoặc đầu bến không hợp lệ.`);
    }
    terminals.add(trip.diemDau);
    const first = firstTripByPlate.get(trip.bienSo);
    if (!first || trip.gioXB < first.gioXB) firstTripByPlate.set(trip.bienSo, trip);
  }

  const result = fileSchema.safeParse({
    fileName, routeCode: roster.header.mst,
    date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`,
    rowsRead: roster.trips.length, terminals: [...terminals], trips: [...firstTripByPlate.values()],
  });
  if (!result.success) throw new Error(`File ${fileName}: Kiểm tra mã tuyến và ngày vận doanh trong bảng tài.`);
  return result.data;
}
