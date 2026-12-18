import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source = readFileSync(new URL('../src/lib/api.ts', import.meta.url), 'utf8').replace('import.meta.env.VITE_API_URL', "''");
const js = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}}).outputText;
const {api} = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
for (const status of [503,429,502,504,0,200]) {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (!status) throw new Error('offline');
    return new Response(status===200?'{"ok":true,"data":1}':'Unavailable',{status,headers:{'Retry-After':'37'}});
  };
  const login = api.post('/auth/login',{});
  if(status===200) assert.equal(await login,1);
  else await assert.rejects(login,e=>e.status===status && (status!==429 || e.message.includes('37')));
  assert.equal(calls,1);
}
console.log('6 login cases passed');
