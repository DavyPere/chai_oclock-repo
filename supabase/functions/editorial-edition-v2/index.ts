import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.57.0";

function reply(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status, headers: {"content-type":"application/json; charset=utf-8","cache-control":"no-store"}
  });
}
async function sameSecret(supplied: string, expected: string) {
  const encoder = new TextEncoder();
  const [a,b] = await Promise.all([supplied,expected].map(async v =>
    new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(v)))));
  let mismatch=0;
  for(let i=0;i<a.length;i++) mismatch |= a[i]^b[i];
  return mismatch===0;
}
// Private review API only. No AI generation, Drive download, staging or publishing.
Deno.serve(async (req: Request) => {
  if(req.method!=="POST") return reply(405,{error:"method_not_allowed"});
  const supplied=req.headers.get("x-chai-editor-key")??"";
  const expected=Deno.env.get("CHAI_EDITOR_REVIEW_KEY")??"";
  if(expected.length<32) return reply(503,{error:"not_configured"});
  if(!supplied || supplied.length>256 || !(await sameSecret(supplied,expected)))
    return reply(401,{error:"unauthorized"});
  const url=Deno.env.get("SUPABASE_URL");
  const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url || !key) return reply(503,{error:"not_configured"});
  const len=Number(req.headers.get("content-length")??0);
  if(len>65536) return reply(413,{error:"request_too_large"});
  let body: Record<string,unknown>;
  try {
    const raw=await req.text();
    if(new TextEncoder().encode(raw).byteLength>65536) return reply(413,{error:"request_too_large"});
    const obj=JSON.parse(raw);
    if(!obj || typeof obj!=="object" || Array.isArray(obj)) return reply(400,{error:"invalid_request"});
    body=obj;
  } catch { return reply(400,{error:"invalid_json"}); }
  const action=body.action;
  if(typeof action!=="string" || !["create","revise","review","get"].includes(action))
    return reply(400,{error:"unsupported_action"});
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  // This credential identifies the designated editor role; never accept a caller-supplied reviewer name.
  const {data,error}=await db.rpc("editorial_edition_action",{
    p_action:action,p_body:body,p_actor:"designated_editor"
  });
  if(error) {
    if(error.code==="P0002") return reply(404,{error:"not_found"});
    if(error.code==="40001" || error.code==="23505") return reply(409,{error:"revision_or_slot_conflict"});
    if(error.code?.startsWith("22") || error.code?.startsWith("23"))
      return reply(400,{error:"invalid_fields_or_review_confirmation"});
    console.error("editorial-edition-v2 RPC error code",error.code);
    return reply(500,{error:"internal_error"});
  }
  return reply(action==="create"?201:200,data);
});
