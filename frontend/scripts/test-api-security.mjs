import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

function harness(fetch) {
  const storage = new Map();
  const exports = {};
  const source = readFileSync(new URL('../src/api.ts', import.meta.url), 'utf8').replace('import.meta.env.VITE_API_ORIGIN', "''");
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, {
    exports, fetch, Headers, URLSearchParams, ArrayBuffer, Blob, AbortSignal,
    sessionStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
  });
  return exports;
}
const session = {access_token:'access',refresh_token:'refresh',user:{id:'owner'}};

test('204 and 205 return successfully without JSON decoding', async () => {
  for (const status of [204,205]) {
    const api = harness(async()=>new Response(null,{status}));
    assert.equal(await api.apiJson('notifications/one/read',{method:'POST'}),undefined);
  }
});
test('non-JSON 200 remains an error, not false success', async () => {
  const api = harness(async()=>new Response('<html>wrong host</html>',{headers:{'Content-Type':'text/html'}}));
  await assert.rejects(()=>api.apiJson('tickets/me'), /unexpected response/);
});
test('logout sends refresh credential to server and clears browser identity', async () => {
  let request;
  const api = harness(async(url,init)=>{request={url,init};return new Response(null,{status:204});});
  api.persistSession(session);
  await api.endSession();
  assert.equal(api.getLiveToken(),undefined);
  assert.equal(request.url,'/api/v1/auth/logout');
  assert.equal(JSON.parse(request.init.body).refresh_token,'refresh');
});
test('a delayed refresh cannot sign a logged-out user back in', async () => {
  let release;
  const api = harness(async url => url.endsWith('auth/refresh')
    ? new Promise(resolve=>{release=resolve;}) : new Response(null,{status:401}));
  api.persistSession(session);
  const pending = api.apiJson('tickets/me').catch(error=>error);
  while (!release) await new Promise(resolve=>setImmediate(resolve));
  api.clearSession();
  release(new Response(JSON.stringify({...session,access_token:'rotated'}),{headers:{'Content-Type':'application/json'}}));
  await pending;
  assert.equal(api.getLiveToken(),undefined);
});
