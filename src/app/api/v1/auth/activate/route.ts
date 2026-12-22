import { NextResponse } from 'next/server';
import { z } from 'zod';
import { activationCodeKey, employeeCodeKey, passwordRequirements, validActivationCode, validNewPassword } from '@/domain/auth/employeeCredentials';
import { hashActivationCode } from '@/infrastructure/auth/passwordActivation';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';

export const maxDuration = 30;

const headers = { 'Cache-Control': 'no-store' };
const invalidCode = 'MSNV hoặc mã kích hoạt không đúng, đã hết hạn hoặc đã được dùng.';
const input = z.object({ employeeCode: z.string().trim().min(1).max(100), code: z.string().max(80), password: z.string().max(72) });
const failure = (status: number, message: string) => NextResponse.json({ error: { message } }, { status, headers });

export async function POST(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) return failure(415, 'Yêu cầu không hợp lệ.');
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return failure(400, 'Thông tin không hợp lệ.');
  const { employeeCode, password } = body.data;
  if (!validNewPassword(password) || (employeeCode.length >= 4 && password.toUpperCase().includes(employeeCodeKey(employeeCode)))) {
    return failure(400, `${passwordRequirements} Hãy chọn mật khẩu không chứa MSNV.`);
  }
  const code = activationCodeKey(body.data.code);
  if (!validActivationCode(code)) return failure(400, invalidCode);
  const hash = hashActivationCode(code);
  const db = createServiceRoleClient();
  try {
    const { data: profileId, error } = await db.rpc('claim_employee_password_activation', {
      p_employee_code: employeeCodeKey(employeeCode), p_code_hash: hash,
    });
    if (error) return failure(503, 'Chưa kiểm tra được mã. Hãy thử lại.');
    if (!profileId) return failure(400, invalidCode);
    const { error: authError } = await db.auth.admin.updateUserById(profileId, { password });
    const retryPassword = authError?.code === 'weak_password';
    // Leave the claim in place when the Auth outcome is uncertain. A slow
    // upstream password change must not race a new activation.
    if (!authError || retryPassword) {
      await db.rpc('finish_employee_password_activation', { p_profile_id: profileId, p_code_hash: hash, p_retry: retryPassword });
    }
    if (retryPassword) return failure(400, 'Mật khẩu chưa đủ mạnh. Hãy chọn mật khẩu khác.');
    if (authError) return failure(503, 'Chưa xác nhận được mật khẩu mới. Hãy thử đăng nhập hoặc liên hệ admin cấp lại mã.');
    return NextResponse.json({ ok: true }, { headers });
  } catch {
    return failure(503, 'Chưa xác nhận được mật khẩu mới. Hãy thử đăng nhập hoặc liên hệ admin.');
  }
}
