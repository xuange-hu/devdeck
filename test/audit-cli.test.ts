import test from 'node:test';
import assert from 'node:assert/strict';
import { csvEscape, toMarkdown, toExcelXml, normalizeConfig } from '../src/core/serialize.js';
import { terminalText, dispWidth } from '../src/core/text.js';
import type { DevDeckConfig } from '../src/core/config.js';
import type { PortEntry } from '../src/core/ports.js';
const base: DevDeckConfig = {favorites:[],ignored:[],customPorts:[],interval:3,scope:'dev',webhookUrl:'',snapshotInterval:0,reportInterval:0};
const row: PortEntry = {port:8080,pid:123,protocol:'tcp',address:'127.0.0.1',process:'node',category:'dev',label:'demo'};
test('CSV guards formulas hidden behind whitespace',()=>{
  for(const value of ['=1+1',' +SUM(A1)','\t@SUM(A1)','\ufeff-1']) assert.ok(csvEscape(value).includes("'"));
});
test('Markdown escapes HTML and pipes without creating new rows',()=>{
  const text=toMarkdown([{...row,process:'<img src=x>|name\nnext'}]);
  assert.ok(!text.includes('<img')); assert.ok(text.includes('\\|')); assert.ok(text.includes('<br>'));
});
test('Excel XML removes forbidden control and surrogate characters',()=>{
  const text=toExcelXml([{...row,process:'a\u0000b\ud800c&d'}]);
  assert.ok(!text.includes('\u0000')); assert.ok(!text.includes('\ud800')); assert.ok(text.includes('&amp;'));
});
test('Terminal removes control sequences and counts composed characters',()=>{
  assert.equal(terminalText('\x1b[31mred\x1b[0m\n'), 'red ');
  assert.equal(dispWidth('e\u0301'),1); assert.equal(dispWidth('中文'),4);
});
test('Config rejects oversized and non-HTTP webhooks',()=>{
  assert.throws(()=>normalizeConfig({webhookUrl:'https://example.com/'+ 'a'.repeat(2048)},base));
  assert.throws(()=>normalizeConfig({webhookUrl:'file:///tmp/x'},base));
  assert.equal(normalizeConfig({interval:Infinity},base).interval,3);
});
