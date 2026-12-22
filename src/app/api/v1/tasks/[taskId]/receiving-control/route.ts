import { NextResponse } from 'next/server';
import { z } from 'zod';
import { MAX_RECEIVING_NOTE_LENGTH } from '@/domain/task/vehicleReceivingControl';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { toReceivingControl } from '@/infrastructure/vehicle-signals/receivingControls';

const input = z.object({
  locked: z.boolean(),
  note: z.string().trim().max(MAX_RECEIVING_NOTE_LENGTH),
  updatedAt: z.string().datetime({ offset: true }).nullable(),
});

const failure = (status: number, message: string) => NextResponse.json({ error: { message } }, { status });

export async function PUT(request: Request, { params }: { params: Promise<{ taskId: string }> }) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'admin' && actor.role !== 'dieu_phoi') return failure(403, 'Chỉ điều phối và admin được khóa xe và sửa ghi chú.');
    const { taskId } = await params;
    const body = input.safeParse(await request.json().catch(() => null));
    if (!z.string().uuid().safeParse(taskId).success || !body.success) return failure(400, 'Thông tin xe hoặc ghi chú không hợp lệ.');

    const { data, error } = await createServiceRoleClient().rpc('set_vehicle_receiving_control', {
      p_actor_id: actor.userId, p_task_id: taskId, p_locked: body.data.locked,
      p_note: body.data.note, p_updated_at: body.data.updatedAt,
    }).single();
    if (!error && data) return NextResponse.json({ control: toReceivingControl(data) });
    if (error?.message.includes('TASK_ACTION_FORBIDDEN')) return failure(403, 'Xe này không thuộc trạm bạn được phân công.');
    if (error?.message.includes('RECEIVING_CONTROL_CHANGED')) return failure(409, 'Khóa hoặc ghi chú đã được người khác cập nhật. Hãy mở lại xe để chỉnh sửa.');
    if (error?.message.includes('TASK_NOT_FOUND')) return failure(404, 'Xe không còn trong Bảng tài hiện tại.');
    if (error?.code === 'PGRST202') return failure(503, 'Cần cập nhật cơ sở dữ liệu để dùng khóa nhận xe.');
    console.error('Vehicle receiving control failed', { code: error?.code });
    return failure(500, 'Chưa lưu được khóa và ghi chú. Hãy thử lại.');
  } catch (error) {
    if (error instanceof UnauthenticatedError) return failure(401, 'Bạn cần đăng nhập.');
    throw error;
  }
}
