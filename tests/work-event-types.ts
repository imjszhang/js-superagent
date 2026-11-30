import {type HarnessAssessor,type CoordinationInput,type CoordinationEvent,type CoordinationFailureKind,type WorkEventContextContract,createCodexAssessor} from 'js-superagent';
const contract:WorkEventContextContract={kind:'work-event',version:1};
const oldRoles:HarnessAssessor={async assess(){return {kind:'ignore'};}};
const scoped:HarnessAssessor={...oldRoles,workEventContextVersion:1,async handleEvent(input:CoordinationInput){
 if(input.contextContract){const version:1=input.contextContract.version;void version;}
 return {summary:'Observed',actions:[]};
}};
const authority:CoordinationFailureKind='authority';
const builtinVersion:1=createCodexAssessor().workEventContextVersion;
function history(event:CoordinationEvent){
 const details=event.history?.map(item=>({at:item.at,reason:item.error,conflict:item.conflict,retryable:item.retryable}));
 return [details,event.contextContract,event.dependencies,event.historicalDiagnostics];
}
// @ts-expect-error A future contract cannot silently opt into version 1.
const unknownContract:WorkEventContextContract={kind:'work-event',version:2};
// @ts-expect-error Assessor capabilities are exact protocol versions, not booleans.
const badCapability:HarnessAssessor={...oldRoles,workEventContextVersion:true};
void [contract,scoped,authority,builtinVersion,history,unknownContract,badCapability];
