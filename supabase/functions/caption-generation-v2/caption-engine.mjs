import { buildReportingContext } from "./reporting-context.mjs";
import { PROMPT_VERSION, INSTRUCTIONS } from "./prompt.mjs";
import { selectMessagingReferences } from "./messaging-references.mjs";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const schema={type:"object",additionalProperties:false,required:["disposition","caption","claims","uncertainties"],properties:{
 disposition:{type:"string",enum:["draft","hold"]},caption:{type:"string"},
 claims:{type:"array",items:{type:"object",additionalProperties:false,required:["claim","source_ids"],properties:{claim:{type:"string"},source_ids:{type:"array",items:{type:"string"}}}}},
 uncertainties:{type:"array",items:{type:"string"}}
}};
function ensureIds(ids){
 if(!Array.isArray(ids)||ids.length<1||ids.length>10||ids.some(x=>typeof x!=="string"||!UUID.test(x)))throw Error("invalid_source_ids");
 return [...new Set(ids.map(x=>x.toLowerCase()))];
}
export function validateResult(result,ids){
 if(!result||typeof result!=="object"||!["draft","hold"].includes(result.disposition)||typeof result.caption!=="string"||result.caption.length>5000||!Array.isArray(result.claims)||result.claims.length>30||!Array.isArray(result.uncertainties)||result.uncertainties.length>30||result.uncertainties.some(x=>typeof x!=="string"||x.length>1000))throw Error("invalid_model_output");
 for(const c of result.claims){
  if(!c||typeof c.claim!=="string"||!c.claim.trim()||c.claim.length>1000||!Array.isArray(c.source_ids)||!c.source_ids.length||c.source_ids.some(id=>!ids.includes(id)))throw Error("unsupported_source_claim");
 }
 if(result.disposition==="draft"&&(!result.caption.trim()||!result.claims.length))throw Error("missing_claims_or_caption");
 if(result.disposition==="hold"&&(result.caption.trim()||!result.uncertainties.length))throw Error("invalid_hold");
 return {disposition:result.disposition,caption:result.caption,claims:result.claims.map(c=>({claim:c.claim,source_ids:c.source_ids})),uncertainties:result.uncertainties};
}
export async function generateCaption({sourceIds,messageIds=[],db,model,complete}){
 const ids=ensureIds(sourceIds);
 const selected=messageIds.length?ensureIds(messageIds):selectMessagingReferences(messageIds,[]);
 if(typeof model!=="string"||!model.trim())throw Error("model_not_configured");
 const [sources,prefs,corrections,bankRows]=await Promise.all([db.sources(ids),db.preferences(),db.corrections(ids),selected.length?db.messages(selected):[]]);
 const messagingReferences=selectMessagingReferences(selected,bankRows);
 if(!Array.isArray(sources)||sources.length!==ids.length||ids.some(id=>!sources.some(s=>s.id===id&&s.revoked_at===null&&s.verified_at&&s.verified_by&&typeof s.facts==="string"&&s.facts.trim())))throw Error("verified_sources_unavailable");
 const context=buildReportingContext({
   sourceRefs:ids,
   preferences:prefs.map(p=>({key:p.preference_key,value:p.preference_value,confirmed:!!p.confirmed_by&&!!p.confirmed_at})),
   corrections:corrections.filter(c=>c.revoked_at===null&&c.verified_by&&c.verified_at).map(c=>({kind:"factual_correction",verified:true,source_ref:c.source_id,record_id:c.source_id,field:c.field,corrected_value:c.corrected_value}))
 });
 const snapshot={...context,sources:sources.map(s=>({id:s.id,source_ref:s.source_ref,facts:s.facts,verified_at:s.verified_at}))};
 const result=validateResult(await complete({model,instructions:INSTRUCTIONS,input:JSON.stringify(snapshot),schema}),ids);
 // Recheck immutable source/correction snapshot and preference values before saving; any change requires a new draft.
 const [s2,p2,c2,m2]=await Promise.all([db.sources(ids),db.preferences(),db.corrections(ids),selected.length?db.messages(selected):[]]);
 const stable=rows=>JSON.stringify([...rows].sort((a,b)=>String(a.id??a.preference_key).localeCompare(String(b.id??b.preference_key))));
 if(stable(sources)!==stable(s2)||stable(prefs)!==stable(p2)||stable(corrections)!==stable(c2)||stable(bankRows)!==stable(m2))throw Error("context_changed_retry");
 const saved=await db.save({source_ids:ids,context_snapshot:{...snapshot,messaging_references:messagingReferences},result,prompt_version:PROMPT_VERSION,model,status:"review"},{sources,preferences:prefs,corrections,messages:bankRows});
 if(!saved?.id)throw Error("draft_not_persisted");
 return {draft_id:saved.id,prompt_version:PROMPT_VERSION,status:"review",...result,messaging_references:messagingReferences,requires_human_review:true,ready_to_stage:false};
}
export function createRestStore({url,key,request=fetch}){
 const base=url.replace(/\/$/,"")+"/rest/v1/";
 async function call(table,params,body){
   const query=new URLSearchParams(params);
   const response=await request(base+table+"?"+query,{method:body?"POST":"GET",headers:{apikey:key,Authorization:"Bearer "+key,"Content-Type":"application/json",...(body?{Prefer:"return=representation"}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000),redirect:"error"});
   if(!response.ok)throw Error("database_request_failed_"+response.status);
   const rows=await response.json();if(!Array.isArray(rows))throw Error("invalid_database_response");return rows;
 }
 return {
  sources:ids=>call("caption_context_sources",{select:"id,source_ref,facts,verified_by,verified_at,revoked_at",id:"in.("+ids.join(",")+")",revoked_at:"is.null"}),
  preferences:()=>call("caption_context_preferences",{select:"preference_key,preference_value,confirmed_by,confirmed_at"}),
  corrections:ids=>call("caption_context_corrections",{select:"id,source_id,field,corrected_value,verified_by,verified_at,revoked_at",source_id:"in.("+ids.join(",")+")",revoked_at:"is.null"}),
  messages:ids=>call("message_bank_items",{select:"id,status,wording_locked,claim_type,verification_status,exact_text,caption_exact,source_url,source_reference,language_code,updated_at",id:"in.("+ids.join(",")+")",status:"eq.approved",wording_locked:"eq.true"}),
  save:async (body,expected)=>{const rows=await call("rpc/caption_context_save_checked",{},{p_draft:body,p_expected:expected});if(!rows[0]?.id)throw Error("context_changed_retry");return rows[0];}
 };
}
export function createOpenAICompleter({key,request=fetch}){
 return async ({model,instructions,input,schema})=>{
   if(!key)throw Error("generation_not_configured");
   const response=await request("https://api.openai.com/v1/responses",{method:"POST",headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},body:JSON.stringify({model,instructions,input,store:false,max_output_tokens:2000,text:{format:{type:"json_schema",name:"factual_caption",strict:true,schema}}}),signal:AbortSignal.timeout(60000),redirect:"error"});
   if(!response.ok)throw Error("model_request_failed_"+response.status);
   const data=await response.json();
   if(data.status!=="completed")throw Error("model_incomplete");
   const items=(data.output??[]).flatMap(x=>x.type==="message"?(x.content??[]):[]);
   if(items.some(x=>x.type==="refusal"))throw Error("model_refusal");
   const parts=items.filter(x=>x.type==="output_text").map(x=>x.text);
   if(parts.length!==1)throw Error("invalid_model_response");
   return JSON.parse(parts[0]);
 };
}
