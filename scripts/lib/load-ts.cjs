const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript');
function loadTs(file,overrides={}) {
 const name=path.resolve(file),m=new Module(name,module);m.filename=name;m.paths=Module._nodeModulePaths(path.dirname(name));
 m.require=id=>{
  if(id==='server-only')return {};
  if(overrides[id])return overrides[id];
  if(id.startsWith('@/'))return loadTs('src/'+id.slice(2)+'.ts',overrides);
  if(id.startsWith('.')) { const target=path.resolve(path.dirname(name),id+'.ts'); if(fs.existsSync(target))return overrides['@/'+path.relative(path.resolve('src'),target).replace(/\\/g,'/').replace(/\.ts$/,'')]??loadTs(target,overrides); }
  return Module.createRequire(name)(id);
 };
 m._compile(ts.transpileModule(fs.readFileSync(name,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,name);return m.exports;
}
module.exports={loadTs};
