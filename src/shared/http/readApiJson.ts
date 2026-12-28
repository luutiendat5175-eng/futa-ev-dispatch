/** A proxy timeout/HTML error must never surface as "Unexpected token". */
export async function readApiJson(response: Response) {
  const value = await response.json().catch(() => null);
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const message = response.status === 401 ? 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.'
    : response.status === 403 ? 'Tài khoản chưa có quyền thực hiện thao tác này. Liên hệ admin kiểm tra vai trò và trạm.'
      : response.status === 413 ? 'Dữ liệu gửi lên quá lớn. Hãy giảm số ảnh hoặc số file trong lượt này.'
        : response.status === 429 ? 'Máy chủ đang nhận nhiều yêu cầu. Hãy giữ dữ liệu đã chọn và thử lại sau ít giây.'
          : response.status >= 500 ? 'Chưa nhận được kết quả từ máy chủ. Giữ ảnh/file đã chọn và kiểm tra trạng thái trước khi thử lại.'
            : 'Kết quả trả về chưa hợp lệ. Hãy tải lại danh sách và kiểm tra trước khi thao tác tiếp.';
  throw new Error(message);
}
