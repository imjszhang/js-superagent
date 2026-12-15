import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir,hostname} from 'node:os';
import {spawnSync} from 'node:child_process';
import {join} from 'node:path';
import {Store} from '../src/store.mjs';
import {Effects} from '../src/effects.mjs';
import {inspectDatabase,createDatabaseBackup} from '../src/database-maintenance.mjs';
import {runtimeOwner,inspectRuntimeOwner,sameRuntimeOwner,isCurrentRuntimeOwner,nativeGuardianOwners,registerChildOwner,addGuardianOwner} from '../src/runtime-owner.mjs';
const previousBoot='11111111-1111-4111-8111-111111111111';
const renamed=()=>({...runtimeOwner(),host:'prior-network-name'});
const exited=()=>({...renamed(),bootSessionId:previousBoot});
function fixture(t) {const root=mkdtempSync(join(tmpdir(),'business-owner-'));const path=join(root,'state.sqlite');const store=new Store(path);t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});return {root,path,store};}
test('durable business owner identity survives rename and classifies reboot, reuse, foreign and incomplete evidence',()=>{
 const owner=renamed();assert.equal(inspectRuntimeOwner(owner),'alive');assert.equal(isCurrentRuntimeOwner(owner),true);
 assert.equal(inspectRuntimeOwner(exited()),'dead');assert.equal(inspectRuntimeOwner({...owner,birth:'previous-incarnation'}),'dead');
 for(const patch of [{machineId:`sha256:${'f'.repeat(64)}`},{pidNamespace:'pid:[999]'},{identityVersion:3},{bootSessionId:undefined},{unknown:true}]) {
  assert.equal(inspectRuntimeOwner({...owner,...patch}),'unknown');assert.equal(sameRuntimeOwner({...owner,...patch},{pid:owner.pid,host:owner.host}),false);
 }
 assert.equal(inspectRuntimeOwner({pid:process.pid,host:'old-network-name'}),'unknown');
});
test('effects write stable claims, do not steal a renamed live claim, and recover only proven old-boot claims',async t=>{
 const {store}=fixture(t);const effects=new Effects(store);effects.enqueue('work','one',{});
 let release;const running=effects.runNext({work:()=>new Promise(done=>{release=done;})});
 const claim=effects.list()[0];assert.equal(claim.owner.identityVersion,2);
 store.db.prepare('UPDATE effects SET owner=? WHERE seq=?').run(JSON.stringify({...claim.owner,host:'changed'}),claim.seq);
 assert.equal(effects.recover(),0);assert.equal(await effects.runNext({work:()=>assert.fail('must not steal')}),false);
 release();await running;
 for(const [key,owner] of [['old',exited()],['foreign',{...exited(),machineId:`sha256:${'f'.repeat(64)}`}],['legacy',{pid:process.pid,host:'old-network-name'}]]) {
  effects.enqueue('work',key,{});store.db.prepare('UPDATE effects SET token=?,owner=? WHERE key=?').run('claim',JSON.stringify(owner),key);
 }
 assert.equal(effects.recover(),1);assert.equal(effects.list().find(x=>x.key==='old').token,null);
 assert.ok(effects.list().find(x=>x.key==='foreign').token);assert.ok(effects.list().find(x=>x.key==='legacy').token);
});
test('database maintenance shares stable identity recovery and never converts foreign absence into stopped proof',async t=>{
 const {store,path}=fixture(t);store.setMeta('coordinator:owner',renamed());
 assert.equal(inspectDatabase(path).owners[0].state,'alive');
 await assert.rejects(createDatabaseBackup({path,assertStopped:()=>true}),/live or unverifiable/);
 store.setMeta('coordinator:owner',exited());assert.equal(inspectDatabase(path).owners[0].state,'dead');
 const backup=await createDatabaseBackup({path,assertStopped:()=>true});assert.equal(backup.schemaVersion,18);
 store.setMeta('coordinator:owner',{...exited(),machineId:`sha256:${'f'.repeat(64)}`});
 assert.equal(inspectDatabase(path).owners[0].state,'unknown');
 await assert.rejects(createDatabaseBackup({path,assertStopped:()=>true}),/live or unverifiable/);
});
test('native handoff recovery preserves full guardian evidence instead of reconstructing host/PID pairs',()=>{
 const guardian=exited();const record={owner:renamed(),guardianPids:[guardian.pid],guardianOwners:[guardian]};
 assert.deepEqual(nativeGuardianOwners(record),[guardian]);assert.equal(inspectRuntimeOwner(nativeGuardianOwners(record)[0]),'dead');
 assert.equal(inspectRuntimeOwner(nativeGuardianOwners({...record,guardianOwners:undefined})[0]),'unknown');
});
test('guardian registration retains a new process incarnation when its PID appears in old evidence',()=>{
 const previous={...runtimeOwner(),birth:'previous-incarnation'},guardians=[previous];
 const current=registerChildOwner(guardians,process.pid);
 assert.equal(guardians.length,2);assert.equal(sameRuntimeOwner(previous,current),false);
 guardians[1]={...current,host:'renamed'};
 registerChildOwner(guardians,process.pid);assert.equal(guardians.length,2);
});
test('guardian registration preserves an existing live identity on transient unknown capture while failing closed on PID reuse',()=>{
 const live=runtimeOwner(),guardians=[live];
 const kept=registerChildOwner(guardians,process.pid,{capture:pid=>({pid,host:'test',unknown:true})});
 assert.equal(kept,live);assert.equal(guardians.length,1);
 const prior={...runtimeOwner(),birth:'previous-incarnation'},reuse=[prior];
 const unknown=registerChildOwner(reuse,process.pid,{capture:pid=>({pid,host:'test',unknown:true})});
 assert.equal(unknown.unknown,true);assert.equal(reuse.length,2);
 const deduped=registerChildOwner(reuse,process.pid,{capture:pid=>({pid,host:'test',unknown:true})});
 assert.equal(deduped,unknown);assert.equal(reuse.length,2);
});
function deadLocalPid() {
 const res=spawnSync(process.execPath,['-e','process.exit(0)']);
 assert.equal(res.status,0);
 return res.pid;
}
test('registerChildOwner skips ESRCH fallback unknowns, deduplicates by (pid, host), and keeps EPERM fail-closed',()=>{
 const currentHost=hostname(),deadPid=deadLocalPid();
 const esrch=()=>Object.assign(new Error('ESRCH'),{code:'ESRCH'});
 const eperm=()=>Object.assign(new Error('EPERM'),{code:'EPERM'});
 // Absent PID (ESRCH): neither empty nor already-dead full identity appends unknown:true.
 const empty=[];
 assert.equal(registerChildOwner(empty,deadPid,{capture:pid=>({pid,host:currentHost,unknown:true}),kill:()=>{throw esrch();}}),null);
 assert.equal(empty.length,0);
 const withDeadFull=[{...runtimeOwner(),pid:deadPid,birth:'prior-incarnation'}];
 assert.equal(registerChildOwner(withDeadFull,deadPid,{capture:pid=>({pid,host:currentHost,unknown:true}),kill:()=>{throw esrch();}}),null);
 assert.equal(withDeadFull.length,1);
 // Real kernel ESRCH on an exited child PID.
 const realDead=[];
 assert.equal(registerChildOwner(realDead,deadPid,{capture:pid=>({pid,host:currentHost,unknown:true})}),null);
 assert.equal(realDead.length,0);
 // EPERM means a live process exists (different user): must fail closed and deduplicate by (pid, host).
 const perm=[];
 const first=registerChildOwner(perm,4242,{capture:pid=>({pid,host:currentHost,unknown:true}),kill:()=>{throw eperm();}});
 assert.deepEqual(first,{pid:4242,host:currentHost,unknown:true});assert.equal(perm.length,1);
 const second=registerChildOwner(perm,4242,{capture:pid=>({pid,host:currentHost,unknown:true}),kill:()=>{throw eperm();}});
 assert.equal(second,first);assert.equal(perm.length,1);
 // Distinct hosts for the same PID are not conflated.
 const remote=registerChildOwner(perm,4242,{capture:pid=>({pid,host:'remote-host.invalid',unknown:true}),kill:()=>{throw eperm();}});
 assert.deepEqual(remote,{pid:4242,host:'remote-host.invalid',unknown:true});assert.equal(perm.length,2);
 // Existing live identity is preserved even when both capture and inspect transiently fail (inspect !== 'dead').
 const live=runtimeOwner(),unverifiableLive=[live];
 const kept=registerChildOwner(unverifiableLive,process.pid,{capture:pid=>({pid,host:currentHost,unknown:true}),inspect:()=>'unknown'});
 assert.equal(kept,live);assert.equal(unverifiableLive.length,1);
});
test('addGuardianOwner deduplicates unknown placeholders, skips dead local unknowns, and keeps sameRuntimeOwner strict',()=>{
 const currentHost=hostname(),deadPid=deadLocalPid();
 const liveUnknown={pid:process.pid,host:currentHost,unknown:true};
 const deadUnknown={pid:deadPid,host:currentHost,unknown:true};
 const remoteUnknown={pid:deadPid,host:'remote-host.invalid',unknown:true};
 assert.equal(sameRuntimeOwner(liveUnknown,{...liveUnknown}),false);
 const guardians=[];
 assert.equal(addGuardianOwner(guardians,deadUnknown),null);
 assert.equal(guardians.length,0);
 const added=addGuardianOwner(guardians,liveUnknown);
 assert.equal(added,liveUnknown);assert.equal(guardians.length,1);
 assert.equal(addGuardianOwner(guardians,{...liveUnknown}),liveUnknown);
 assert.equal(guardians.length,1);
 assert.equal(addGuardianOwner(guardians,remoteUnknown),remoteUnknown);
 assert.equal(guardians.length,2);
 assert.equal(addGuardianOwner(guardians,{...remoteUnknown}),remoteUnknown);
 assert.equal(guardians.length,2);
 // Full live identity in target prevents appending a matching unknown placeholder.
 const withFull=[runtimeOwner()];
 assert.equal(addGuardianOwner(withFull,{...liveUnknown}),withFull[0]);
 assert.equal(withFull.length,1);
});
test('inspectRuntimeOwner recovers local unknown:true only on kernel ESRCH while failing closed for live, EPERM, remote, and malformed owners',()=>{
 const currentHost=hostname(),deadPid=deadLocalPid();
 const esrch=()=>{throw Object.assign(new Error('ESRCH'),{code:'ESRCH'});};
 const eperm=()=>{throw Object.assign(new Error('EPERM'),{code:'EPERM'});};
 const einval=()=>{throw Object.assign(new Error('EINVAL'),{code:'EINVAL'});};
 // Real host checks.
 assert.equal(inspectRuntimeOwner({pid:deadPid,host:currentHost,unknown:true}),'dead');
 assert.equal(inspectRuntimeOwner({pid:process.pid,host:currentHost,unknown:true}),'unknown');
 assert.equal(inspectRuntimeOwner({pid:deadPid,host:'remote-host.invalid',unknown:true}),'unknown');
 assert.equal(inspectRuntimeOwner({pid:deadPid,host:'',unknown:true}),'unknown');
 assert.equal(inspectRuntimeOwner({pid:deadPid,unknown:true}),'unknown');
 // Injected probe checks for ESRCH vs alive vs EPERM vs unexpected error vs remote host.
 assert.equal(inspectRuntimeOwner({pid:55555,host:'local-host',unknown:true},{host:()=>'local-host',kill:esrch}),'dead');
 assert.equal(inspectRuntimeOwner({pid:55555,host:'local-host',unknown:true},{host:()=>'local-host',kill:()=>{}}),'unknown');
 assert.equal(inspectRuntimeOwner({pid:55555,host:'local-host',unknown:true},{host:()=>'local-host',kill:eperm}),'unknown');
 assert.equal(inspectRuntimeOwner({pid:55555,host:'local-host',unknown:true},{host:()=>'local-host',kill:einval}),'unknown');
 assert.equal(inspectRuntimeOwner({pid:55555,host:'other-host',unknown:true},{host:()=>'local-host',kill:()=>assert.fail('must not probe remote host')}),'unknown');
 // Incomplete/corrupted modern identity marked unknown must never downgrade to host/PID ESRCH recovery.
 const modernUnknown={...runtimeOwner(),pid:deadPid,host:currentHost,unknown:true};
 assert.equal(inspectRuntimeOwner(modernUnknown,{host:()=>currentHost,kill:()=>assert.fail('must not probe modern owner marked unknown')}),'unknown');
 // Safe when passed directly to Array.prototype.map (index/array args ignored).
 assert.deepEqual([{pid:deadPid,host:currentHost,unknown:true},{pid:process.pid,host:currentHost,unknown:true}].map(inspectRuntimeOwner),['dead','unknown']);
});
test('database inspection and backup recover stale local ESRCH unknown guardians while failing closed on live or remote unknowns',async t=>{
 const {store,path}=fixture(t),currentHost=hostname(),deadPid=deadLocalPid();
 const deadV2={...exited(),pid:deadPid,host:currentHost};
 const staleUnknown={pid:deadPid,host:currentHost,unknown:true};
 store.setMeta('execution',{...exited(),guardians:[deadV2,staleUnknown,staleUnknown,staleUnknown]});
 const inspected=inspectDatabase(path);
 assert.ok(inspected.owners.every(item=>item.state==='dead'));
 const backup=await createDatabaseBackup({path,assertStopped:()=>true});
 assert.equal(backup.schemaVersion,18);
 // Live PID with unknown:true stays unknown and blocks maintenance.
 store.setMeta('execution',{...exited(),guardians:[deadV2,{pid:process.pid,host:currentHost,unknown:true}]});
 assert.equal(inspectDatabase(path).owners.some(item=>item.state==='unknown'),true);
 await assert.rejects(createDatabaseBackup({path,assertStopped:()=>true}),/live or unverifiable/);
 // Remote host with dead local PID stays unknown and blocks maintenance.
 store.setMeta('execution',{...exited(),guardians:[deadV2,{pid:deadPid,host:'other-host.invalid',unknown:true}]});
 assert.equal(inspectDatabase(path).owners.some(item=>item.state==='unknown'),true);
 await assert.rejects(createDatabaseBackup({path,assertStopped:()=>true}),/live or unverifiable/);
});
