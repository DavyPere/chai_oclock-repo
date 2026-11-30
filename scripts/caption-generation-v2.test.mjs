import test from "node:test";
import assert from "node:assert/strict";
import {generateCaption} from "../supabase/functions/caption-generation-v2/caption-engine.mjs";
import {selectMessagingReferences} from "../supabase/functions/caption-generation-v2/messaging-references.mjs";
const sid="12345678-1234-1234-1234-123456789abc", mid="22345678-1234-1234-1234-123456789abc";
const source={id:sid,source_ref:"Synthetic library notice",facts:"The library opens at 10 a.m.",verified_at:"2026-01-01",verified_by:"test",revoked_at:null};
const message={id:mid,status:"approved",wording_locked:true,claim_type:"commitment",verification_status:"not_required",exact_text:"Synthetic commitment",updated_at:"2026-01-01"};
function fixture(){
 let saved, calls=0;
 const db={sources:async()=>[source],preferences:async()=>[{preference_key:"length",preference_value:"brief",confirmed_by:"test",confirmed_at:"2026-01-01"}],corrections:async()=>[],messages:async()=>[message],save:async body=>{saved=body;return {id:"draft-fixture"}}};
 const complete=async({input})=>{calls++;const data=JSON.parse(input);assert.equal(data.format.length,"brief");assert.equal(data.messaging_references,undefined);assert.ok(!input.includes(message.exact_text));return {disposition:"draft",caption:source.facts,claims:[{claim:source.facts,source_ids:[sid]}],uncertainties:[]}};
 return {db,complete,get saved(){return saved},get calls(){return calls}};
}
test("approved references preserved separately from generated reporting",async()=>{const f=fixture();const result=await generateCaption({sourceIds:[sid],messageIds:[mid],model:"mock",db:f.db,complete:f.complete});assert.equal(result.messaging_references[0].exact_text,message.exact_text);assert.equal(result.messaging_references[0].evidence_of_completion,false);assert.equal(f.saved.context_snapshot.messaging_references[0].id,mid);assert.equal(result.ready_to_stage,false);});
test("missing source prevents generation",async()=>{const f=fixture();f.db.sources=async()=>[];await assert.rejects(()=>generateCaption({sourceIds:[sid],model:"mock",db:f.db,complete:f.complete}),/verified_sources_unavailable/);assert.equal(f.calls,0);});
test("unapproved or unlocked reference denied",()=>{for(const row of [{...message,status:"draft"},{...message,wording_locked:false}])assert.throws(()=>selectMessagingReferences([mid],[row]),/messaging_reference_unavailable/);});
test("changed bank reference blocks draft saving",async()=>{const f=fixture();let n=0;f.db.messages=async()=>[n++?{...message,updated_at:"2026-02-01"}:message];await assert.rejects(()=>generateCaption({sourceIds:[sid],messageIds:[mid],model:"mock",db:f.db,complete:f.complete}),/context_changed_retry/);assert.equal(f.saved,undefined);});
test("unsupported source ID blocks draft saving",async()=>{const f=fixture();await assert.rejects(()=>generateCaption({sourceIds:[sid],model:"mock",db:f.db,complete:async()=>({disposition:"draft",caption:"Test",claims:[{claim:"Test",source_ids:[mid]}],uncertainties:[]})}),/unsupported_source_claim/);assert.equal(f.saved,undefined);});
