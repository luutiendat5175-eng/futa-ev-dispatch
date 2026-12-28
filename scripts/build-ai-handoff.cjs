// Only selected source/configuration; never packages credentials, operational files or browser profiles.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=process.cwd(),base=path.join(root,'deliverables','FUTA-EV-Dispatch-ban-giao-20261229');
fs.mkdirSync(base,{recursive:true});
const list=execFileSync('git',['ls-files','--cached','--others','--exclude-standard','-z'],{encoding:'utf8'}).split('\0').filter(Boolean);
const fixed=new Set(['package.json','package-lock.json','tsconfig.json','next.config.ts','eslint.config.mjs','AGENTS.md','.gitignore']);
const scriptNames=new Set(['sync-futa-charging.mjs','register-futa-charging-job.ps1','build-ai-handoff.cjs','test-roster-date-view.cjs','test-roster-date-ui.cjs','test-audit-database.cjs','test-audit-apis.cjs','run-audit-load.cjs','test-early-proof-load.cjs','test-operating-plan-workbooks.cjs','test-numbered-scenario-import.cjs','test-auth-read-cache.cjs','test-roster-receive.cjs','test-photo-flow.cjs','test-attendance-atomic-ui.cjs','test-map-rollback-ui.cjs']);
const allowed=file=>!/(^|\/)(\.env[^/]*|credentials?[^/]*|.*\.pem)$/.test(file) && (
 fixed.has(file)||file.startsWith('docs/ban-giao-ai/')||file.startsWith('.github/workflows/')||
 (file.startsWith('src/')&&/\.(ts|tsx|css)$/.test(file))||
 (file.startsWith('public/')&&!/\.(xlsx|csv|json)$/i.test(file))||
 (file.startsWith('supabase/migrations/')&&file.endsWith('.sql'))||
 (/^supabase\/(releases|verification)\/202612(28|29).*\.sql$/.test(file))||
 (file.startsWith('scripts/')&&(scriptNames.has(path.basename(file))||file.startsWith('scripts/lib/'))));
const excerpts=[
 ['Ngày ca','src/domain/operating-plans/routing.ts'],['Ngữ cảnh chọn ngày/import','src/domain/operating-plans/viewContext.ts'],
 ['Ma trận quyền','src/shared/permissions/permissionMatrix.ts'],['Chặn nhận ca khác, cho hoàn tất chuyến cũ','supabase/migrations/202612290001_dated_roster_receipt_guard.sql'],
 ['Thông báo lỗi','src/shared/errors/operationError.ts'],['Xử lý proxy trả HTML/text','src/shared/http/readApiJson.ts'],
];
const code='# Trích mã nguồn từ bản bàn giao\n\nCác đoạn dưới lấy nguyên từ file trong gói `source/`. Chỉ là điểm bắt đầu đọc; cần xem toàn bộ migration và API liên quan. Không phải toàn bộ hệ thống.\n\n'+excerpts.map(([title,file])=>'## '+title+'\n\nNguồn: `'+file+'`\n\n```'+(file.endsWith('.sql')?'sql':'typescript')+'\n'+fs.readFileSync(file,'utf8').trim()+'\n```\n').join('\n');
fs.writeFileSync('docs/ban-giao-ai/06-TRICH-MA-NGUON.md',code);
list.push('docs/ban-giao-ai/06-TRICH-MA-NGUON.md');
const entries=[];
for(const file of [...new Set(list)].filter(allowed).sort()){
 const source=path.resolve(root,file); if(!source.startsWith(root+path.sep)||!fs.statSync(source).isFile())throw Error('Unsafe source path');
 const destination=path.join(base,file.startsWith('docs/ban-giao-ai/')?file.slice('docs/ban-giao-ai/'.length):'source/'+file);
 fs.mkdirSync(path.dirname(destination),{recursive:true});const data=fs.readFileSync(source);fs.writeFileSync(destination,data);
 entries.push({path:path.relative(base,destination).replaceAll('\\','/'),bytes:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex')});
}
const manifest={builtAt:new Date().toISOString(),commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),uncommitted:!!execFileSync('git',['diff','--name-only'],{encoding:'utf8'}).trim(),scope:'Selected source, migrations, documentation, mock tests. No secrets or production data.',files:entries};
fs.writeFileSync(path.join(base,'MANIFEST.json'),JSON.stringify(manifest,null,2));
console.log(JSON.stringify({directory:base,files:entries.length,bytes:entries.reduce((sum,item)=>sum+item.bytes,0),commit:manifest.commit,uncommitted:manifest.uncommitted}));
