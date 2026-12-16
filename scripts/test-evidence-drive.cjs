const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

async function compression() {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true, channel: 'msedge' });
  try {
    const page = await browser.newPage();
    const source = fs.readFileSync('src/features/evidence/encodeEvidence.ts', 'utf8').replace(/^import .*;\r?\n/, 'const MAX_EVIDENCE_BYTES = 200000;\n').replace('export async function', 'async function');
    const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    await page.addScriptTag({ content: `${js}\nglobalThis.encodeEvidence = encodeEvidence;` });
    const cases = await page.evaluate(async () => {
      const results = [];
      for (const [w, h] of [[4000, 3000], [3000, 4000], [640, 480], [8, 8]]) {
        const source = document.createElement('canvas'); source.width = w; source.height = h;
        const ctx = source.getContext('2d'), pixels = ctx.createImageData(w, h);
        let seed = 17;
        for (let i = 0; i < pixels.data.length; i += 4) { seed = (seed * 1664525 + 1013904223) >>> 0; pixels.data[i] = seed & 255; pixels.data[i+1] = seed >>> 8 & 255; pixels.data[i+2] = seed >>> 16 & 255; pixels.data[i+3] = 255; }
        ctx.putImageData(pixels, 0, 0);
        for (const worker of [false, true]) {
          const blob = await globalThis.encodeEvidence(source, w, h, ['Xe 50E12345 · Nhân viên', '16/12/2026', 'GPS: 10.123, 106.123'], worker);
          const bitmap = await createImageBitmap(blob);
          results.push({ w, h, worker, size: blob.size, type: blob.type, outputWidth: bitmap.width }); bitmap.close();
        }
      }
      // Reproduce mobile encoders that silently export PNG instead of WebP.
      const toBlob = HTMLCanvasElement.prototype.toBlob;
      const convert = OffscreenCanvas.prototype.convertToBlob;
      try {
        HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) { return toBlob.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality); };
        OffscreenCanvas.prototype.convertToBlob = function(options) { return convert.call(this, { ...options, type: options?.type === 'image/webp' ? 'image/png' : options?.type }); };
        const source = document.createElement('canvas'); source.width = 1600; source.height = 1200;
        const ctx = source.getContext('2d'); ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, 1600, 1200); ctx.fillStyle = '#111'; ctx.font = '80px Arial'; ctx.fillText('ODO 123456', 80, 400);
        for (const worker of [false, true]) {
          const blob = await globalThis.encodeEvidence(source, 1600, 1200, ['Ảnh từ điện thoại'], worker);
          results.push({ worker, mobileFallback: true, size: blob.size, type: blob.type });
        }
      } finally { HTMLCanvasElement.prototype.toBlob = toBlob; OffscreenCanvas.prototype.convertToBlob = convert; }
      return results;
    });
    for (const row of cases) { assert.ok(row.size > 0 && row.size <= 200000, JSON.stringify(row)); assert.equal(row.type, row.mobileFallback ? 'image/jpeg' : 'image/webp'); }
    console.log('PASS compression: 10 cases including unsupported mobile WebP -> JPEG, canvas and OffscreenCanvas, all <= 200000 bytes', cases.map(c => c.size));
  } finally { await browser.close(); }
}
async function drive() {
  const mappings = new Map(); let tokenCalls = 0, folders = 0, uploads = 0, tokenError = null;
  const reservedFiles = new Map(); let loseResponse = false, hideOnce = false;
  const db = { from() { return {
    select() { return { eq(_field, key) { return { maybeSingle: async () => ({ data: mappings.has(key) ? { folder_id: mappings.get(key) } : null }), single: async () => ({ data: { folder_id: mappings.get(key) } }) }; } }; },
    async upsert(row) { if (!mappings.has(row.path)) mappings.set(row.path, row.folder_id); return {}; },
  }; } };
  const filename = path.resolve('src/infrastructure/google-drive/server.ts'), mod = new Module(filename, module);
  mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
  mod.require = name => name === 'server-only' ? {} : name.includes('supabase/server') ? { createServiceRoleClient: () => db } : name.includes('photoLimits') ? { MAX_EVIDENCE_BYTES: 200000 } : require(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, filename);
  const savedFetch = global.fetch;
  const keys = ['GOOGLE_DRIVE_CLIENT_ID', 'GOOGLE_DRIVE_CLIENT_SECRET', 'GOOGLE_DRIVE_REFRESH_TOKEN', 'GOOGLE_DRIVE_ROOT_FOLDER_ID'];
  const oldEnv = keys.map(k => process.env[k]); keys.forEach(k => process.env[k] = 'test-only');
  global.fetch = async (url, init) => {
    if (url.includes('oauth2')) {
      tokenCalls++;
      assert.equal(init.body.get('client_id'), 'test-only');
      assert.equal(init.body.get('client_secret'), 'test-only');
      return tokenError ? Response.json({ error: tokenError, error_description: 'private response not for clients' }, { status: 400 }) : Response.json({ access_token: 'fake-token', expires_in: 3600 });
    }
    if (url.includes('uploadType=multipart')) {
      uploads++; assert.match(init.headers['Content-Type'], /^multipart\/related; boundary=/);
      const content = await init.body.text(); assert.match(content, /Content-Type: application\/json/); assert.match(content, /Content-Type: image\/webp/);
      const metadata = JSON.parse(content.match(/\r\n\r\n(\{[^\r\n]+\})\r\n/)[1]);
      if (metadata.id) {
        if (reservedFiles.has(metadata.id)) return Response.json({}, { status: 409 });
        const data = { id: metadata.id, size: '100', mimeType: 'image/webp', appProperties: metadata.appProperties };
        reservedFiles.set(metadata.id, data);
        if (loseResponse) { loseResponse = false; throw new TypeError('simulated lost Google response'); }
        return Response.json(data);
      }
      return Response.json({ id: `file-${uploads}`, size: '100', mimeType: 'image/webp' });
    }
    if (url.includes('/files/generateIds')) return Response.json({ ids: ['reserved-test-file'] });
    if (!init.method && url.includes('/files/')) {
      const id = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
      if (hideOnce) { hideOnce = false; return Response.json({}, { status: 404 }); }
      return reservedFiles.has(id) ? Response.json(reservedFiles.get(id)) : Response.json({}, { status: 404 });
    }
    folders++; return Response.json({ id: `folder-${folders}` });
  };
  try {
    const photo = new File([new Uint8Array(100)], 'photo.webp', { type: 'image/webp' });
    const input = { taskId: 'task', plate: '50E12345', status: 'giao_tram_sac', photos: [photo, photo, photo, photo, photo] };
    const first = await mod.exports.uploadTaskPhotos(input), second = await mod.exports.uploadTaskPhotos({ ...input, photos: [photo] });
    assert.equal(first.length, 5); assert.equal(second.length, 1); assert.equal(tokenCalls, 1); assert.equal(folders, 3); assert.equal(uploads, 6);
    const reserved = { fileId: await mod.exports.generateDriveFileId(), uploadId: 'upload-test', actorId: 'actor-test', taskId: 'task-test', plate: '50E12345', status: 'chua_sac', photo, recover: false };
    loseResponse = true;
    await assert.rejects(mod.exports.uploadReservedPhoto(reserved), /lost Google response/);
    const uploadedBeforeRecovery = uploads;
    const recovered = await mod.exports.uploadReservedPhoto({ ...reserved, recover: true });
    assert.equal(recovered.id, reserved.fileId);
    assert.equal(uploads, uploadedBeforeRecovery, 'Recover an uploaded file without uploading its bytes again');
    hideOnce = true;
    assert.equal((await mod.exports.uploadReservedPhoto({ ...reserved, recover: true })).id, reserved.fileId, 'HTTP 409 must resolve the existing file');
    assert.equal(reservedFiles.size, 1, 'Interrupted/retried uploads must create one file');
    await assert.rejects(mod.exports.uploadReservedPhoto({ ...reserved, actorId: 'another-actor', recover: true }), /UPLOAD_FAILED/);
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_FOLDER_FAILED:404')).code, 'DRIVE_PERMISSION_FAILED');
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_AUTH_FAILED:invalid_grant')).code, 'DRIVE_TOKEN_INVALID');
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_AUTH_FAILED:invalid_client')).code, 'DRIVE_CLIENT_INVALID');
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_AUTH_FAILED:unauthorized_client')).code, 'DRIVE_CLIENT_INVALID');
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_AUTH_FAILED:503')).code, 'DRIVE_GOOGLE_UNAVAILABLE');
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_UPLOAD_FAILED:storageQuotaExceeded')).code, 'DRIVE_FULL');
    assert.equal(mod.exports.driveErrorMessage(new Error('GOOGLE_DRIVE_INDEX_FAILED')).code, 'DRIVE_INDEX_FAILED');
    process.env.GOOGLE_DRIVE_CLIENT_ID = ' test-only\n';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = ' test-only\n';
    tokenError = 'invalid_grant';
    await assert.rejects(mod.exports.accessToken(true), /AUTH_FAILED:invalid_grant/);
    const afterRevoke = tokenCalls;
    await assert.rejects(mod.exports.accessToken(), /AUTH_FAILED:invalid_grant/);
    assert.equal(tokenCalls, afterRevoke, 'Revoked credentials must fail fast without repeated token exchanges');
    tokenError = 'invalid_client';
    await assert.rejects(mod.exports.accessToken(true), /AUTH_FAILED:invalid_client/);
    tokenError = null;
    assert.equal(await mod.exports.accessToken(true), 'fake-token', 'Explicit recheck must recover after authorization is repaired');
    console.log('PASS Drive: correct multipart, one OAuth exchange and three folder resolutions reused across 6 uploads');
    console.log('PASS reserved Drive IDs: recovery after lost response, HTTP 409 retry, ownership validation, no duplicate file');
    console.log('PASS OAuth: trims configuration, forced recheck detects revoked token, negative cache, invalid client classification, recovery');
  } finally { global.fetch = savedFetch; keys.forEach((key, i) => oldEnv[i] === undefined ? delete process.env[key] : process.env[key] = oldEnv[i]); }
}
(process.argv.includes('--drive-only') ? drive() : compression().then(drive)).catch(error => { console.error(error); process.exitCode = 1; });
