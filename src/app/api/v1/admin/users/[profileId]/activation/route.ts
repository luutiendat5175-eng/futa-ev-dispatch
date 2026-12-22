import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { generateActivationCode } from '@/infrastructure/auth/passwordActivation';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';

const headers = { 'Cache-Control': 'no-store' };
const failure = (status: number, message: string) => NextResponse.json({ error: { message } }, { status, headers });

export async function POST(request: Request, context: { params: Promise<{ profileId: string }> }) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'admin') return failure(403, 'Chỉ admin được cấp mã kích hoạt.');
    if (!request.headers.get('content-type')?.startsWith('application/json')) return failure(415, 'Yêu cầu không hợp lệ.');
    const { profileId } = await context.params;
    if (!z.string().uuid().safeParse(profileId).success) return failure(400, 'Mã hồ sơ không hợp lệ.');
    const { code, hash } = generateActivationCode();
    const { data: expiresAt, error } = await createServiceRoleClient().rpc('issue_employee_password_activation', {
      p_admin_id: actor.userId, p_profile_id: profileId, p_code_hash: hash,
    });
    if (!error && expiresAt) return NextResponse.json({ code, expiresAt }, { headers });
    if (error?.message === 'ACTIVATION_FORBIDDEN') return failure(403, 'Chỉ admin được cấp mã kích hoạt.');
    if (error?.message === 'ACTIVATION_INACTIVE') return failure(409, 'Nhân viên đang ngừng hoạt động hoặc không còn trong danh sách.');
    if (error?.message === 'ACTIVATION_BUSY') return failure(409, 'Nhân viên đang đặt mật khẩu. Hãy đợi tối đa 2 phút rồi thử lại.');
    return failure(503, 'Chưa cấp được mã. Hãy thử lại hoặc kiểm tra cập nhật cơ sở dữ liệu.');
  } catch (error) {
    if (error instanceof UnauthenticatedError) return failure(401, 'Bạn cần đăng nhập lại.');
    return failure(503, 'Chưa cấp được mã. Hãy thử lại.');
  }
}
