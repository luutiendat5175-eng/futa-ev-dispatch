const assert = require('node:assert/strict');
const { chromium } = require('playwright');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const base = process.env.EMPLOYEE_TEST_URL ?? 'http://127.0.0.1:3128';
    const profile = { id: 'c7d72369-6a79-42a1-b19c-f877d0d6ef4b', employee_code: 'LX001', full_name: 'Lái xe thử', role: 'lai_xe', is_active: true };
    const code = '5BC8-2E4A-B8DA-237C-71DE-2743';
    let posted = 0;
    await page.route('**/api/v1/**', async route => {
      const { pathname } = new URL(route.request().url());
      let json = {};
      if (pathname.endsWith('/me')) json = { userId: 'admin', role: 'admin', fullName: 'Admin thử' };
      if (pathname.endsWith('/admin/users')) json = { profiles: [profile], stations: [], assignments: [] };
      if (pathname.endsWith('/activation')) {
        assert.ok(pathname.includes(profile.id));
        json = { code, expiresAt: new Date(Date.now() + 86400000).toISOString() };
      }
      if (pathname.endsWith('/auth/activate')) {
        assert.deepEqual(route.request().postDataJSON(), { employeeCode: profile.employee_code, code, password: 'Mat khau rieng cua toi' });
        posted++;
        json = { ok: true };
      }
      await route.fulfill({ json });
    });
    await page.goto(base + '/admin/users');
    await page.getByRole('button', { name: 'Sửa', exact: true }).click();
    await page.getByRole('button', { name: 'Cấp mã kích hoạt', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Mã kích hoạt' });
    await dialog.getByRole('button', { name: 'Cấp mã', exact: true }).click();
    await dialog.getByLabel('Mã dùng một lần').waitFor();
    assert.equal(await dialog.getByLabel('Mã dùng một lần').inputValue(), code);
    await dialog.getByRole('button', { name: 'Đóng' }).click();
    await dialog.waitFor({ state: 'hidden' });

    await page.goto(base + '/login');
    await page.getByRole('button', { name: 'Kích hoạt hoặc đặt lại mật khẩu' }).click();
    await page.getByLabel('Mã số nhân viên').fill(profile.employee_code);
    await page.getByLabel('Mã kích hoạt').fill(code);
    await page.getByLabel('Mật khẩu mới', { exact: true }).fill('Mat khau rieng cua toi');
    await page.getByLabel('Nhập lại mật khẩu mới').fill('Mot mat khau khac');
    await page.getByRole('button', { name: 'Lưu mật khẩu' }).click();
    await page.getByRole('alert').getByText('Hai mật khẩu chưa khớp.').waitFor();
    assert.equal(posted, 0);
    await page.getByLabel('Nhập lại mật khẩu mới').fill('Mat khau rieng cua toi');
    await page.getByRole('button', { name: 'Lưu mật khẩu' }).click();
    await page.getByRole('status').getByText('Đã lưu mật khẩu. Bạn có thể đăng nhập.').waitFor();
    assert.equal(posted, 1);
    assert.equal(await page.getByLabel('Mật khẩu', { exact: true }).getAttribute('autocomplete'), 'current-password');
    console.log('PASS activation UI: admin issue dialog, code display, employee confirmation validation, return to sign-in');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
