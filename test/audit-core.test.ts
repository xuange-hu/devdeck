import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseWindowsOutput, parseLsofOutput, parseSsOutput } from '../src/core/ports.js';
const serverSrc=readFileSync(new URL('../src/core/server.ts',import.meta.url),'utf8');
const portsSrc=readFileSync(new URL('../src/core/ports.ts',import.meta.url),'utf8');
test('Restored port snapshot uses the same identity key as a live scan',()=>{
 assert.match(serverSrc,/entryKey\(\{[^}]*pid: e\.pid[^}]*\}\)/);
});
test('SSE client teardown releases the server close listener',()=>{
 assert.match(serverSrc,/server\.off\("close", close\)/);
});
test('System command runner bounds stdout instead of relying on the default buffer',()=>{
 assert.match(portsSrc,/maxBuffer: EXEC_MAX_BUFFER/);
});
test('Failed process enumeration is cached so scans do not respawn PowerShell',()=>{
 assert.match(portsSrc,/PROC_FAIL_CACHE_TTL/);
 assert.match(portsSrc,/procFailedAt = Date\.now\(\)/);
});
test('Windows retains distinct owners of identical listening endpoints',()=>{
 const data='TCP 127.0.0.1:8080 0.0.0.0:0 LISTENING 100\nTCP 127.0.0.1:8080 0.0.0.0:0 LISTENING 200';
 assert.equal(parseWindowsOutput(data,'',new Map()).length,2);
});
test('Windows rejects malformed ports and invalid process identifiers',()=>{
 for(const [port,pid] of [[0,1],[65536,1],[8080,-1],[8080,4294967296]]) {
 assert.equal(parseWindowsOutput(`TCP 127.0.0.1:${port} 0.0.0.0:0 LISTENING ${pid}`,'',new Map()).length,0);
 }
});
test('ss ignores non-listening TCP connections',()=>{
 assert.equal(parseSsOutput('tcp ESTAB 0 0 127.0.0.1:8080 127.0.0.1:9999 users:(("node",pid=10,fd=2))').length,0);
});
test('lsof preserves IPv6 listener address',()=>{
 const rows=parseLsofOutput('p10\ncnode\nn[::1]:8080','tcp');
 assert.equal(rows.length,1); assert.equal(rows[0]?.address,'[::1]'); assert.equal(rows[0]?.port,8080);
});
