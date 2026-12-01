import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const html=readFileSync(new URL('../src/web/index.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
assert.ok(script);
const ast=ts.createSourceFile('ui.js',script,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
const functions=new Map<string,string>();
function visit(node:ts.Node){if(ts.isFunctionDeclaration(node)&&node.name)functions.set(node.name.text,node.getText(ast));ts.forEachChild(node,visit);}
visit(ast);
function run(name:string,args:unknown[],dependencies:string[]=[]):unknown{
 const code=[...dependencies,name].map(n=>{const body=functions.get(n);assert.ok(body,`missing ${n}`);return body;}).join('\n');
 return vm.runInNewContext(code+'\n'+name+'(...args)',{args},{timeout:1000});
}
test('Web script is syntactically valid',()=>{new vm.Script(script);});
test('Web local import rejects malformed groups and invalid preferences',()=>{
 const names=['normalizeRecord','validPort','normalizeNotes','normalizeGroups','normalizeColors','normalizeLocalState'];
 const code=names.map(n=>{const body=functions.get(n);assert.ok(body);return body;}).join('\n');
 const result=vm.runInNewContext(code+'\nnormalizeLocalState(input)',{THEMES:['dark','light'],input:{groups:{bad:'not-an-array'},alerts:[80,80,0],memThreshold:-1,accent:'url(x)',theme:'invalid'}},{timeout:1000});
 assert.equal(result.memThreshold,0);assert.equal(result.accent,undefined);assert.equal(result.theme,undefined);
 assert.equal(JSON.stringify(result.alerts),'[80]');
});
test('Web listener identity distinguishes process ownership',()=>{
 const row={port:8080,protocol:'tcp',address:'127.0.0.1',pid:10};
 assert.notEqual(run('entryKey',[row]),run('entryKey',[{...row,pid:11}]));
});
test('Web escapes executable markup',()=>{assert.equal(run('esc',['<x>&"\'']),'&lt;x&gt;&amp;&quot;&#39;');});
test('Web imported listener validation rejects invalid ports',()=>{
 for(const port of [0,-1,65536,1.5,'8080'])assert.equal(run('normalizePortEntry',[{port}],['validPort']),null);
});
test('Web imported listener fields are normalized',()=>{
 const row=run('normalizePortEntry',[{port:8080,pid:-1,mem:Infinity,process:{},category:'<img>'}],['validPort']) as Record<string,unknown>;
 assert.equal(row.pid,0);assert.equal(row.mem,0);assert.equal(row.process,'unknown');assert.equal(row.category,'other');
});
