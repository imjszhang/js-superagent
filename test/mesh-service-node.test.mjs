import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

test('only an enrolled service requires a private pin, stable Node path and matching PATH', t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'mesh-service-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const node = join(home, '.local/share/js-mesh/node-runtime/current/bin/node');
  const project = createHash('sha256').update(home).digest('hex');
  const file = join(home, '.local/share/js-mesh/project-agent/pins', project+'.json');
  const module = new URL('../src/mesh-service-node.mjs', import.meta.url);
  function tryNode(explicit, search) {
    const js = 'import {meshServiceNode} from '+JSON.stringify(module.href)+
      ';console.log(meshServiceNode(process.cwd(),'+JSON.stringify(explicit)+','+JSON.stringify(search)+'))';
    return spawnSync(process.execPath,['--input-type=module','-e',js],{cwd:home,env:{HOME:home},encoding:'utf8'});
  }
  assert.equal(tryNode(process.execPath).stdout.trim(),'null');
  mkdirSync(dirname(file),{recursive:true});
  writeFileSync(file, JSON.stringify({schemaVersion:1,project,node:'mesh'}), {mode:0o600});
  assert.notEqual(tryNode().status,0);
  mkdirSync(dirname(node),{recursive:true});
  writeFileSync(node,'', {mode:0o700});
  assert.equal(tryNode().stdout.trim(),node);
  assert.equal(tryNode(node,dirname(node)+':/bin').status,0);
  assert.notEqual(tryNode(node,'/bin').status,0);
  assert.notEqual(tryNode(process.execPath).status,0);
  chmodSync(node,0o600);
  assert.notEqual(tryNode().status,0);
  chmodSync(node,0o700);
  chmodSync(file,0o644);
  assert.notEqual(tryNode().status,0);
});
