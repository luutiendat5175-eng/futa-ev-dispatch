import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';

export async function PUT(request: Request, context: { params: Promise<{ tripId: string }> }) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'admin') return NextResponse.json({ error: { message: 'Chỉ admin được duyệt cự ly phát sinh.' } }, { status: 403 });
    const { tripId } = await context.params;
    const body = z.object({ adjustmentKm: z.number().finite().min(-9999999).max(9999999), note: z.string().trim().min(1).max(500) }).safeParse(await request.json().catch(() => null));
    if (!z.string().uuid().safeParse(tripId).success || !body.success) return NextResponse.json({ error: { message: 'Cự ly hoặc lý do không hợp lệ.' } }, { status: 400 });
    const { error } = await createServiceRoleClient().rpc('adjust_trip_distance', { p_actor: actor.userId, p_trip: tripId, p_adjustment: body.data.adjustmentKm, p_note: body.data.note });
    return error ? planErrorResponse(error) : NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}
