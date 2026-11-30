import test from "node:test";
import assert from "node:assert/strict";
import {createCaptionProvider, createGeminiCompleter, DEFAULT_GEMINI_MODEL} from "../supabase/functions/caption-generation-v2/ai-providers.mjs";
import {generateCaption} from "../supabase/functions/caption-generation-v2/caption-engine.mjs";

const sid = "12345678-1234-1234-1234-123456789abc";
const mid = "22345678-1234-1234-1234-123456789abc";
const source = {id:sid,source_ref:"Synthetic library notice",facts:"The synthetic library opens at 9 a.m.",verified_by:"fixture",verified_at:"2026-11-20T00:00:00Z",revoked_at:null};
const correction = {id:"32345678-1234-1234-1234-123456789abc",source_id:sid,field:"time",corrected_value:"10 a.m.",verified_by:"fixture",verified_at:"2026-11-21T00:00:00Z",revoked_at:null};
const message = {id:mid,status:"approved",wording_locked:true,exact_text:"Test-only approved reference",claim_type:"commitment",verification_status:"not_required",updated_at:"2026-11-20T00:00:00Z"};
const reply = {disposition:"draft",caption:"The synthetic library opens at 10 a.m.",claims:[{claim:"The synthetic library opens at 10 a.m.",source_ids:[sid]}],uncertainties:[]};
const sample = {model:DEFAULT_GEMINI_MODEL,instructions:"Report verified facts only",input:"{}",schema:{type:"object",properties:{caption:{type:"string"}},required:["caption"]}};
test("Gemini adapter sends schema and system instructions with a server-side key, not in URL", async () => {
 let called=0;
 const complete=createGeminiCompleter({key:"synthetic-not-a-real-key",request:async(url,init)=>{
   called++;
   assert.match(url,/gemini-3\.5-flash-lite:generateContent$/);
   assert.ok(!url.includes("synthetic-not-a-real-key"));
   assert.equal(init.headers["x-goog-api-key"],"synthetic-not-a-real-key");
   const body=JSON.parse(init.body);
   assert.deepEqual(body.generationConfig.responseJsonSchema,sample.schema);
   assert.equal(body.generationConfig.responseMimeType,"application/json");
   assert.equal(body.systemInstruction.parts[0].text,sample.instructions);
   assert.equal(body.contents[0].parts[0].text,sample.input);
   assert.equal(body.tools,undefined);
   return {ok:true,json:async()=>({candidates:[{finishReason:"STOP",content:{parts:[{text:JSON.stringify({caption:"Synthetic"})}]}}]})};
 }});
 assert.deepEqual(await complete(sample),{caption:"Synthetic"});assert.equal(called,1);
});
test("free Gemini model is default, no paid fallback",()=>{
 const p=createCaptionProvider({geminiApiKey:"test"});
 assert.equal(p.provider,"gemini");assert.equal(p.model,DEFAULT_GEMINI_MODEL);
 assert.throws(()=>createCaptionProvider({provider:"openai",model:"gpt-4.1",openAiApiKey:"test"}),/paid_model_not_approved/);
 assert.throws(()=>createCaptionProvider({provider:"gemini",model:"gemini-4-carbon",geminiApiKey:"test"}),/paid_model_not_approved/);
 assert.throws(()=>createCaptionProvider({provider:"unknown",geminiApiKey:"test"}),/unsupported_provider/);
 assert.throws(()=>createCaptionProvider({geminiApiKey:""}),/generation_not_configured/);
});
test("Gemini HTTP quota/error never retries or switches to a paid provider",async()=>{
 let calls=0;
 const p=createCaptionProvider({geminiApiKey:"test",request:async()=>{calls++;return {ok:false,status:429}}});
 await assert.rejects(()=>p.complete({...sample,model:p.model}),/model_request_failed_429/);
 assert.equal(calls,1);
});
test("Gemini rejected, partial, and malformed output fails closed",async()=>{
 const outputs=[
   {candidates:[{finishReason:"MAX_TOKENS",content:{parts:[{text:'{"caption":"x"}'}]}}]},
   {candidates:[{finishReason:"STOP",content:{parts:[{text:"{oops"}]}}]},
   {candidates:[]},
 ];
 for(const output of outputs) {
   const complete=createGeminiCompleter({key:"test",request:async()=>({ok:true,json:async()=>output})});
   await assert.rejects(()=>complete(sample),/model_incomplete|invalid_model_response/);
 }
});
test("synthetic corrected facts and approved bank references survive review-only persistence",async()=>{
 let captured;
 const db={
  sources:async()=>[source],
  preferences:async()=>[{preference_key:"length",preference_value:"brief",confirmed_by:"fixture",confirmed_at:"2026-11-20T00:00:00Z"}],
  corrections:async()=>[correction],messages:async()=>[message],
  save:async(draft,expected)=>{captured={draft,expected};return {id:"synthetic-draft"};}
 };
 let prompts=0;
 const result=await generateCaption({
  sourceIds:[sid],messageIds:[mid],model:DEFAULT_GEMINI_MODEL,db,
  complete:async({input,schema})=>{
   prompts++;const data=JSON.parse(input);
   assert.equal(data.verified_corrections[0].corrected_value,"10 a.m.");
   assert.equal(data.sources[0].facts,source.facts);
   assert.equal(data.messaging_references,undefined);
   assert.equal(schema.properties.disposition.enum[1],"hold");
   return reply;
  }
 });
 assert.equal(prompts,1);
 assert.equal(result.caption,reply.caption);
 assert.equal(result.ready_to_stage,false);
 assert.equal(result.requires_human_review,true);
 assert.equal(captured.draft.status,"review");
 assert.deepEqual(captured.draft.result,reply);
 assert.equal(captured.draft.context_snapshot.messaging_references[0].exact_text,message.exact_text);
 assert.equal(captured.expected.corrections[0].id,correction.id);
});
test("invalid claim source blocks persistence",async()=>{
 let stored=false;
 const db={sources:async()=>[source],preferences:async()=>[],corrections:async()=>[],messages:async()=>[],save:async()=>{stored=true;return {id:"x"}}};
 await assert.rejects(()=>generateCaption({sourceIds:[sid],model:"mock",db,complete:async()=>({...reply,claims:[{claim:"Wrong evidence",source_ids:[mid]}]})}),/unsupported_source_claim/);
 assert.equal(stored,false);
});
