import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createProjectAgent,openProjectObserver} from './helpers/runtime-fixture.mjs';
import {projectStateDirectory} from '../src/state-paths.mjs';
import {Store} from '../src/store.mjs';
import {CoordinationInbox} from '../src/runtime/coordination.mjs';

function fixture(t){
 const root=mkdtempSync(join(tmpdir(),'work-event-schema-')),runtime=createProjectAgent({projectRoot:root}).init();
 const directory=projectStateDirectory(root),path=join(directory,'state.sqlite'),store=new Store(path);
 store.db.exec('PRAGMA user_version=17');store.setMeta('runtime:minimum-version','0.17.0-alpha.0');
 t.after(async()=>{store.close();await runtime.stop();runtime.close();rmSync(root,{recursive:true,force:true});rmSync(directory,{recursive:true,force:true});});
 return {root,runtime,directory,path,store};
}

test('schema 18 upgrade preserves old result states, sessions, attempts and receipts without replay',t=>{
 const f=fixture(t),inbox=new CoordinationInbox(f.store);
 for(const status of ['recorded','pending','completed','failed','unsupported']){
  const event=inbox.enqueue({id:`old-${status}`,kind:'result',text:'Historical fixture report',requiresCoordination:status!=='recorded'});
  f.store.setMeta(`coordination:event:${event.id}`,{...event,status,generation:4,attempts:2,cycleAttempts:2,
   deadlineAt:'2026-01-01T00:00:00.000Z',nextAt:'2025-12-31T23:59:59.000Z',attemptActive:false,
   history:[{kind:'failure',at:'2025-12-31T23:59:58.000Z',failureKind:'stale',attempt:2}],
   ...(status==='completed'?{receipts:[{id:'coordination:old-completed:0',kind:'notify',result:{receiptId:'original-receipt'}}],error:'Historical conflict',failureKind:'stale'}:{})});
 }
 f.store.setMeta('coordinator:session:old-wide',{driver:'fixture',id:'original-history'});
 const before=f.store.listMeta('coordination:event:');
 assert.equal(f.runtime.upgradeRuntime().schemaVersion,18);
 assert.deepEqual(f.store.listMeta('coordination:event:'),before,'migration must not restart, reset budgets, or rewrite history');
 assert.deepEqual(f.store.getMeta('coordinator:session:old-wide'),{driver:'fixture',id:'original-history'});
 assert.equal(f.store.getMeta('runtime:minimum-version'),'0.18.0-alpha.0');
 assert.equal(f.runtime.materialCapabilities().schemaVersion,15,'material protocol is not database schema');
 const backups=readdirSync(f.directory).filter(name=>name.endsWith('.backup'));
 assert.equal(backups.length,1);const manifest=JSON.parse(readFileSync(join(f.directory,backups[0]+'.json'),'utf8'));
 assert.equal(manifest.schemaVersion,17);assert.equal(manifest.targetVersion,18);
 assert.equal(f.runtime.upgradeRuntime().schemaVersion,18);assert.equal(readdirSync(f.directory).filter(name=>name.endsWith('.backup')).length,1);
 const observer=openProjectObserver({projectRoot:f.root});
 try{assert.deepEqual(observer.findTicketsByHostReferences([]),[]);assert.equal(observer.materialCapabilities().schemaVersion,15);}finally{observer.close();}
 assert.deepEqual(f.store.listMeta('coordination:event:'),before);
});

test('schema 18 fences the frozen schema 17 writer and newer unknown state is not writable',t=>{
 const f=fixture(t);f.runtime.upgradeRuntime();
 // This is the released 0.17 Store guard, before journal/schema writes.
 const old=new DatabaseSync(f.path);try{
  assert.throws(()=>{const version=Number(old.prepare('PRAGMA user_version').get().user_version);if(version>17)throw new Error(`Unsupported state schema: ${version}`);},/Unsupported state schema: 18/);
 }finally{old.close();}
 f.store.db.exec('PRAGMA user_version=19');
 assert.throws(()=>f.store.setMeta('should-not-write',true),/Unsupported state schema: 19/);
 assert.equal(f.store.getMeta('should-not-write'),undefined);
 assert.throws(()=>new Store(f.path),/Unsupported state schema: 19/);
 f.store.db.exec('PRAGMA user_version=18');
});
