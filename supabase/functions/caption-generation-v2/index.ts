import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {generateCaption,createRestStore,createOpenAICompleter} from "./caption-engine.mjs";
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
async function equalSecret(a:string,b:string){
 const enc=new TextEncoder();
 const [x,y]=await Promise.all([a,b].map(async v=>new Uint8Array(await crypto.subtle.digest("SHA-256",enc.encode(v)))));
 let n=0;for(let i=0;i<x.length;i++)n|=x[i]^y[i];return n===0;
}
Deno.serve(async(req)=>{
 if(req.method!=="POST")return json(405,{error:"method_not_allowed"});
 // Explicit deployment gate: no generation until operational controls are verified.
 if(Deno.env.get("CHAI_CAPTION_ENABLED")!=="true")return json(503,{error:"generation_disabled"});
 const expected=Deno.env.get("CHAI_CAPTION_GENERATION_KEY")??"";
 if(expected.length<32)return json(503,{error:"not_configured"});
 const supplied=req.headers.get("x-chai-generation-key")??"";
 if(!supplied||supplied.length>256||!(await equalSecret(supplied,expected)))return json(401,{error:"unauthorized"});
 const url=Deno.env.get("SUPABASE_URL"),dbKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),model=Deno.env.get("CHAI_CAPTION_MODEL"),aiKey=Deno.env.get("OPENAI_API_KEY");
 if(!url||!dbKey||!model||!aiKey)return json(503,{error:"not_configured"});
 try{
  if(Number(req.headers.get("content-length")??0)>16384)return json(413,{error:"request_too_large"});
  const raw=await req.text();if(new TextEncoder().encode(raw).length>16384)return json(413,{error:"request_too_large"});
  let body;try{body=JSON.parse(raw)}catch{return json(400,{error:"invalid_json"})}
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["source_ids","message_ids"].includes(k))||!Array.isArray(body.source_ids)||(body.message_ids!==undefined&&!Array.isArray(body.message_ids)))return json(400,{error:"invalid_request"});
  const result=await generateCaption({sourceIds:body.source_ids,messageIds:body.message_ids??[],db:createRestStore({url,key:dbKey}),model,complete:createOpenAICompleter({key:aiKey})});
  return json(201,result);
 }catch(e){
  const code=e instanceof Error?e.message:"internal_error";
  if(["invalid_source_ids","invalid_message_ids"].includes(code))return json(400,{error:code});
  if(["verified_sources_unavailable","messaging_reference_unavailable","context_changed_retry","conflicting_verified_corrections","conflicting_confirmed_preferences"].includes(code))return json(409,{error:code});
  console.error("caption generation request failed");
  return json(502,{error:"generation_failed"});
 }
});
