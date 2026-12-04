import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

import { generateCaption, createRestStore } from "../caption-generation-v2/caption-engine.mjs";
import { createCaptionProvider } from "../caption-generation-v2/ai-providers.mjs";
import { handlePostReview } from "./post-review.ts";
import { handleCaptionLibrary } from "./caption-library.ts";
import { handleManifestoCaptions } from "./manifesto-captions.ts";
import { retryReworkCapacity } from "./rework-retry.mjs";

async function startCaptionRework(supabase:ReturnType<typeof admin>,id:string) {
  const {data:attempt,error}=await supabase.rpc("caption_start_rework",{p_id:id});
  if(error) throw error;
  if(!attempt) return false;
  EdgeRuntime.waitUntil(runCaptionRework(supabase,id,attempt));
  return true;
}

async function runCaptionRework(supabase:ReturnType<typeof admin>,id:string,attempt:string) {
  let stage="loading";
  let holdReason="";
  async function setStage(value:string) {
    stage=value;
    const {data,error}=await supabase.from("caption_rework")
      .update({stage,updated_at:new Date().toISOString()}).eq("original_id",id)
      .eq("attempt_id",attempt).eq("status","working").select("original_id");
    if(error) throw Error("database_request_failed");
    if(!data?.length) throw Error("rework_cancelled");
  }
  try {
    const [{data:draft,error:draftError},{data:decision,error:decisionError}]=await Promise.all([
      supabase.from("caption_context_drafts").select("source_ids,context_snapshot,result").eq("id",id).is("deleted_at",null).single(),
      supabase.from("caption_review_decisions").select("note").eq("draft_id",id).eq("decision","request_changes").single(),
    ]);
    if(draftError||decisionError||!draft||!decision) throw Error("rework_context_unavailable");
    await setStage("checking_sources");
    const {data:sourceIds,error:sourceError}=await supabase.rpc("caption_rework_source_ids",{p_id:id});
    if(sourceError||!sourceIds?.length) throw Error("verified_sources_unavailable");
    const model=createCaptionProvider({provider:"gemini",model:"gemini-3.1-flash-lite",geminiApiKey:Deno.env.get("GEMINI_API_KEY"),
      request:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(25000)})});
    const db=createRestStore({url:Deno.env.get("SUPABASE_URL"),key:Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")});
    await setStage("generating");
    await generateCaption({
      sourceIds,
      messageIds:(draft.context_snapshot.messaging_references??[]).map((item:{id:string})=>item.id),
      model:model.model,
      db:{...db,save:async (body,expected)=>{
        await setStage("saving");
        const snapshot={...body.context_snapshot};
        if(draft.context_snapshot.manifesto) snapshot.manifesto=draft.context_snapshot.manifesto;
        const {data,error}=await supabase.rpc("caption_finish_rework",{
          p_id:id,p_attempt:attempt,p_draft:{...body,context_snapshot:snapshot},p_expected:expected,
        });
        if(error||!data) throw Error("rework_changed");
        return {id:data};
      }},
      complete:async args=>{
        let instructions=args.instructions;
        if(draft.context_snapshot.manifesto) {
          instructions=instructions.split("\n").filter((rule:string)=>
            !rule.startsWith("You are a factual public-information editor.")&&
            !rule.startsWith("Use first person only for documented participation")).join("\n");
          instructions+="\nWrite in David Pere’s authorised voice about his documented manifesto commitment. Use first person when the review asks for a personal voice. Follow an explicit reviewer request for another voice or person. Speak naturally to one reader.";
        }
        instructions+="\nApply the reviewer’s requested tone, voice and structure to the supported content. Use the prior caption and review note as editorial context. Use only the verified sources for factual reporting. Preserve exact proposal names and distinguish plans from current conditions. A separately sourced proposal can be described as a proposed action, with its own attribution. If part of the request introduces an unsupported current condition, omit that condition, return a revised draft using the supported commitment, and explain the omitted detail in uncertainties. Return hold only when the verified material cannot support any meaningful revision. Do not discard supported tone or commitment changes because an optional detail lacks verification.";
        let reply=await retryReworkCapacity(()=>model.complete({...args,instructions,
          input:JSON.stringify({...JSON.parse(args.input),revision_request:decision.note,previous_caption:draft.result.caption}),
        }),()=>setStage("retrying_provider"));
        if(reply.disposition==="draft") {
          await setStage("checking_revision");
          reply=await retryReworkCapacity(()=>model.complete({...args,
            instructions:instructions+"\nPerform a final source-grounding review of caption_to_check. Use only the verified source facts and corrections supplied in this request. Preserve the supported commitment and personal voice. Remove every claim about existing infrastructure, current use, past construction or present conditions that the sources do not establish. A proposed action establishes intention only. In particular, a proposal to equip ICT hubs does not establish that those hubs are already built, unused or underutilised. Return a corrected draft with supported source-linked claims, and record any unsupported details removed in uncertainties. Do not preserve a factual claim merely because it appeared in caption_to_check. Return hold only if no meaningful supported caption remains.",
            input:JSON.stringify({...JSON.parse(args.input),caption_to_check:reply.caption}),
          }),()=>setStage("retrying_provider"));
        }
        if(reply.disposition!=="draft") {
          holdReason=Array.isArray(reply.uncertainties)?reply.uncertainties.join(" ").slice(0,1500):"Verified source details are needed.";
          throw Error("rework_held");
        }
        return reply;
      },
    });
  } catch(error) {
    const message=error instanceof Error?error.message:"internal_error";
    if(message==="rework_cancelled") return;
    const code=/^model_request_failed_50[0234]$/.test(message)?"provider_busy":message.includes("429")?"quota_reached":message==="rework_held"?"needs_sources":
      message.includes("403")||message.includes("401")?"provider_auth_failed":
      message.includes("context_changed")||message==="rework_changed"?"context_changed":
      message.includes("verified_sources")?"sources_unavailable":
      message.includes("database_request")?"database_unavailable":
      message.includes("model_")||message.includes("invalid_model")?"model_response_failed":"generation_failed";
    const diagnostic=/^(model_|invalid_model_)[a-zA-Z_0-9]+$/.test(message)?message:null;
    await supabase.from("caption_rework").update({status:"failed",stage,error_code:code,error_detail:holdReason||diagnostic,
      next_retry_at:code==="quota_reached"?new Date(Date.now()+60000).toISOString():null,updated_at:new Date().toISOString()})
      .eq("original_id",id).eq("attempt_id",attempt).eq("status","working");
    console.warn("caption_rework_failed",code,stage);
  }
}

const SESSION_SECONDS = 60 * 60 * 24 * 30;
const ALLOWED_ORIGINS = new Set([
  "https://davypere.github.io",
  "http://localhost:8000",
  "http://127.0.0.1:8000",
]);

function admin() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Supabase server credentials unavailable.");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomToken(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return Array.from(data)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function cors(req: Request) {
  const origin = req.headers.get("origin") || "";
  const allowed = ALLOWED_ORIGINS.has(origin) ? origin : "";
  return {
    ...(allowed ? { "access-control-allow-origin": allowed } : {}),
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers":
      "content-type,x-chai-dashboard-session",
    "access-control-max-age": "600",
    "vary": "Origin",
  };
}

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...cors(req),
    },
  });
}

async function authenticate(
  req: Request,
  supabase: ReturnType<typeof admin>,
) {
  const raw = req.headers.get("x-chai-dashboard-session")?.trim();
  if (!raw) return null;

  const hash = await sha256Hex(raw);
  const now = new Date().toISOString();
  const { data, error } = await supabase
    .from("dashboard_sessions")
    .select("id,actor,expires_at")
    .eq("token_hash", hash)
    .eq("actor", "mobile-review-dashboard-v3")
    .gt("expires_at", now)
    .maybeSingle();

  if (error || !data) return null;

  await supabase
    .from("dashboard_sessions")
    .update({ last_used_at: now })
    .eq("id", data.id);

  return { ...data, tokenHash: hash };
}

async function setupSession(
  setupToken: string,
  supabase: ReturnType<typeof admin>,
) {
  const tokenHash = await sha256Hex(setupToken);
  const now = new Date().toISOString();

  const { data: setup, error } = await supabase
    .from("dashboard_setup_tokens")
    .select("id")
    .eq("token_hash", tokenHash)
    .is("used_at", null)
    .gt("expires_at", now)
    .maybeSingle();

  if (error || !setup) return null;

  const { data: consumed, error: consumeError } = await supabase
    .from("dashboard_setup_tokens")
    .update({ used_at: now })
    .eq("id", setup.id)
    .is("used_at", null)
    .select("id")
    .maybeSingle();

  if (consumeError || !consumed) return null;

  const rawSession = randomToken(32);
  const sessionHash = await sha256Hex(rawSession);
  const expiresAt = new Date(
    Date.now() + SESSION_SECONDS * 1000,
  ).toISOString();

  const { error: sessionError } = await supabase
    .from("dashboard_sessions")
    .insert({
      token_hash: sessionHash,
      actor: "mobile-review-dashboard-v3",
      expires_at: expiresAt,
      last_used_at: now,
    });

  if (sessionError) return null;

  return { session_token: rawSession, expires_at: expiresAt };
}

async function queueData(supabase: ReturnType<typeof admin>) {
  const { data: packages, error } = await supabase
    .from("content_packages")
    .select(
      "id,edition,content_type,headline,poster_text,caption,render_payload,status,approved_at,created_at,updated_at,image_asset_id,submitted_by,intake_metadata",
    )
    .in("status", ["review", "approved"])
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) throw error;

  const packageIds = (packages || []).map((p) => p.id);
  const assetIds = (packages || [])
    .map((p) => p.image_asset_id)
    .filter(Boolean);

  let jobs: any[] = [];
  if (packageIds.length) {
    const { data, error: jobsError } = await supabase
      .from("render_jobs")
      .select(
        "id,content_package_id,status,error_message,canva_design_id,canva_edit_url,canva_view_url,created_at,updated_at",
      )
      .in("content_package_id", packageIds)
      .order("created_at", { ascending: false });

    if (jobsError) throw jobsError;
    jobs = data || [];
  }

  const latestJobByPackage = new Map<string, any>();
  for (const job of jobs) {
    if (!latestJobByPackage.has(job.content_package_id)) {
      latestJobByPackage.set(job.content_package_id, job);
    }
  }

  const sourcesByPackage = new Map<string, any[]>();
  if (packageIds.length) {
    const { data: sources, error: sourcesError } = await supabase
      .from("content_package_sources")
      .select(
        "id,content_package_id,source_type,source_title,source_url,source_reference,published_at,verification_status,verification_notes,created_at",
      )
      .in("content_package_id", packageIds)
      .order("created_at", { ascending: true });

    if (sourcesError) throw sourcesError;

    for (const source of sources || []) {
      const list = sourcesByPackage.get(source.content_package_id) || [];
      list.push(source);
      sourcesByPackage.set(source.content_package_id, list);
    }
  }

  const assetById = new Map<string, any>();
  if (assetIds.length) {
    const { data: assets, error: assetsError } = await supabase
      .from("assets")
      .select("id,storage_bucket,storage_path,mime_type")
      .in("id", assetIds);

    if (assetsError) throw assetsError;

    for (const asset of assets || []) {
      const { data: signed } = await supabase.storage
        .from(asset.storage_bucket)
        .createSignedUrl(asset.storage_path, 60 * 15);

      assetById.set(asset.id, {
        ...asset,
        signed_url: signed?.signedUrl || null,
      });
    }
  }

  return (packages || []).map((pkg) => ({
    ...pkg,
    render_job: latestJobByPackage.get(pkg.id) || null,
    sources: sourcesByPackage.get(pkg.id) || [],
    image_asset: pkg.image_asset_id
      ? assetById.get(pkg.image_asset_id) || null
      : null,
  }));
}

async function fieldReportsData(supabase: ReturnType<typeof admin>) {
  const { data: reports, error } = await supabase
    .from("field_reports")
    .select(
      "id,report_date,activity_type,activity_title,location_name,ward,constituency,participants,purpose,status,submitted_by,content_package_id,photographer_name,photographer_drive_url,created_at,updated_at",
    )
    .order("report_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) throw error;

  const ids = (reports || []).map((r) => r.id);
  const entriesByReport = new Map<string, any[]>();
  const issuesByReport = new Map<string, any[]>();
  const evidenceByReport = new Map<string, any[]>();

  if (ids.length) {
    const [
      { data: entries, error: entriesError },
      { data: issues, error: issuesError },
      { data: evidence, error: evidenceError },
    ] = await Promise.all([
      supabase
        .from("field_report_entries")
        .select(
          "id,field_report_id,entry_type,statement,attribution,verification_status,created_at",
        )
        .in("field_report_id", ids)
        .order("created_at", { ascending: true }),
      supabase
        .from("field_report_issues")
        .select(
          "id,field_report_id,title,description,status,owner,due_date,created_at,updated_at",
        )
        .in("field_report_id", ids)
        .order("created_at", { ascending: true }),
      supabase
        .from("field_report_evidence")
        .select(
          "id,field_report_id,evidence_type,title,source_url,source_reference,asset_id,notes,verification_status,created_at",
        )
        .in("field_report_id", ids)
        .order("created_at", { ascending: true }),
    ]);

    if (entriesError) throw entriesError;
    if (issuesError) throw issuesError;
    if (evidenceError) throw evidenceError;

    for (const item of entries || []) {
      const list = entriesByReport.get(item.field_report_id) || [];
      list.push(item);
      entriesByReport.set(item.field_report_id, list);
    }
    for (const item of issues || []) {
      const list = issuesByReport.get(item.field_report_id) || [];
      list.push(item);
      issuesByReport.set(item.field_report_id, list);
    }
    for (const item of evidence || []) {
      const list = evidenceByReport.get(item.field_report_id) || [];
      list.push(item);
      evidenceByReport.set(item.field_report_id, list);
    }
  }

  const evidenceAssetIds = [
    ...new Set(
      [...evidenceByReport.values()]
        .flat()
        .map((item) => item.asset_id)
        .filter(Boolean),
    ),
  ];

  const evidenceAssetById = new Map<string, any>();
  if (evidenceAssetIds.length) {
    const { data: assets, error: assetsError } = await supabase
      .from("assets")
      .select("id,storage_bucket,storage_path,mime_type")
      .in("id", evidenceAssetIds);

    if (assetsError) throw assetsError;

    for (const asset of assets || []) {
      const { data: signed } = await supabase.storage
        .from(asset.storage_bucket)
        .createSignedUrl(asset.storage_path, 60 * 15);

      evidenceAssetById.set(asset.id, {
        ...asset,
        signed_url: signed?.signedUrl || null,
      });
    }
  }

  return (reports || []).map((report) => ({
    ...report,
    entries: entriesByReport.get(report.id) || [],
    issues: issuesByReport.get(report.id) || [],
    evidence: (evidenceByReport.get(report.id) || []).map((item) => ({
      ...item,
      asset: item.asset_id ? evidenceAssetById.get(item.asset_id) || null : null,
    })),
  }));
}

async function messagingBankData(supabase: ReturnType<typeof admin>) {
  const [
    { data: pillars, error: pillarsError },
    { data: items, error: itemsError },
  ] = await Promise.all([
    supabase
      .from("message_pillars")
      .select("id,slug,name,description,sort_order,active")
      .eq("active", true)
      .order("sort_order", { ascending: true }),
    supabase
      .from("message_bank_items")
      .select(
        "id,message_id,internal_label,category,pillar_id,exact_text,caption_exact,attribution,claim_type,verification_status,source_url,source_reference,source_notes,template_key,image_guidance,status,wording_locked,language_code,presentation_type,manifesto_pair_key,eligible_channels,evidence_required,created_by,reviewed_by,reviewed_at,notes,created_at,updated_at",
      )
      .order("updated_at", { ascending: false })
      .limit(200),
  ]);

  if (pillarsError) throw pillarsError;
  if (itemsError) throw itemsError;

  const itemIds = (items || []).map((item) => item.id);
  const eventsByItem = new Map<string, any[]>();

  if (itemIds.length) {
    const { data: events, error: eventsError } = await supabase
      .from("message_bank_events")
      .select(
        "id,message_bank_item_id,event_type,actor,note,created_at",
      )
      .in("message_bank_item_id", itemIds)
      .order("created_at", { ascending: false });

    if (eventsError) throw eventsError;

    for (const event of events || []) {
      const list = eventsByItem.get(event.message_bank_item_id) || [];
      if (list.length < 5) {
        list.push(event);
        eventsByItem.set(event.message_bank_item_id, list);
      }
    }
  }

  return {
    pillars: pillars || [],
    items: (items || []).map((item) => ({
      ...item,
      events: eventsByItem.get(item.id) || [],
    })),
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors(req) });
  }

  const origin = req.headers.get("origin") || "";
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return json(req, 403, { error: "origin_not_allowed" });
  }

  const supabase = admin();
  const url = new URL(req.url);
  const action = url.searchParams.get("action");

  if (req.method === "GET" && action === "health") {
    return json(req, 200, { ok: true });
  }

  if (req.method === "POST" && action === "setup") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    if (!body?.setup_token || typeof body.setup_token !== "string") {
      return json(req, 400, { error: "missing_setup_token" });
    }

    const session = await setupSession(body.setup_token, supabase);
    if (!session) {
      return json(req, 401, {
        error: "invalid_or_used_setup_token",
      });
    }

    return json(req, 200, { ok: true, ...session });
  }

  const session = await authenticate(req, supabase);
  if (!session) {
    return json(req, 401, { error: "unauthorized" });
  }

  if (action.startsWith("manifesto-")) {
    try {
      const result = await handleManifestoCaptions(req, action, supabase, session, task => EdgeRuntime.waitUntil(task));
      return json(req, result.status, result.body);
    } catch {
      return json(req, 500, {error: "Manifesto captions are unavailable. Try again."});
    }
  }

  if (action.startsWith("idea-") || action === "caption-delete") {
    try {
      const result = await handleCaptionLibrary(req, action, supabase, session);
      return json(req, result.status, result.body);
    } catch {
      return json(req, 500, {error: "Caption library is unavailable. Try again."});
    }
  }

  if (action.startsWith("post-")) {
    try {
      const result = await handlePostReview(req, action, supabase, session);
      return json(req, result.status, result.body);
    } catch {
      return json(req, 500, { error: "Post review is unavailable. Try again." });
    }
  }

  if (action === "caption-photo-picker" && req.method === "GET") {
    const draftId=url.searchParams.get("id");
    const {data:draft,error}=await supabase.from("caption_mobile_review").select("decision,approval_available,sources").eq("id",draftId).maybeSingle();
    if(error) return json(req,400,{error:"caption_unavailable"});
    if(!draft || draft.decision!=="approve" || !draft.approval_available || draft.sources.some((source:{source_ref:string;verified_by:string})=>/^Synthetic /i.test(source.source_ref)||source.verified_by?.startsWith("fixture-"))) return json(req,409,{error:"approval_required"});
    const [{data:assets,error:assetError},{data:staged,error:stageError}]=await Promise.all([
      supabase.from("assets").select("id,storage_path,mime_type").eq("storage_bucket","source-media").eq("asset_type","source_image")
        .in("source",["caption_staging_upload","field_report_upload"]).in("mime_type",["image/jpeg","image/png","image/webp"])
        .order("created_at",{ascending:false}).limit(40),
      supabase.from("caption_staging_packages").select("edition,asset_id,package_id,staged_at").eq("draft_id",draftId).order("staged_at",{ascending:false}).limit(20)
    ]);
    if(assetError||stageError) return json(req,500,{error:"photo_picker_unavailable"});
    const paths=assets.map(asset=>asset.storage_path);
    const {data:links}=paths.length ? await supabase.storage.from("source-media").createSignedUrls(paths,900) : {data:[]};
    const signed=new Map((links??[]).map(link=>[link.path,link.signedUrl]));
    return json(req,200,{drive_url:"https://drive.google.com/drive/folders/1Ws2EZQHBh2B_Uz8CeDbt-UAHoe7BGsrO",
      photos:assets.filter(asset=>signed.get(asset.storage_path)).map(asset=>({id:asset.id,url:signed.get(asset.storage_path)})),staged});
  }

  if (action === "caption-photo-upload" && req.method === "POST") {
    const form=await req.formData().catch(()=>null);
    const file=form?.get("file");
    const draftId=form?.get("id");
    const ext:Record<string,string>={"image/jpeg":"jpg","image/png":"png","image/webp":"webp"};
    if(!(file instanceof File)||!Object.hasOwn(ext,file.type)||file.size<12||file.size>12*1024*1024 || typeof draftId!=="string")
      return json(req,400,{error:"invalid_photo"});
    const {data:draft}=await supabase.from("caption_mobile_review").select("decision,approval_available,sources").eq("id",draftId).maybeSingle();
    if(!draft||draft.decision!=="approve"||!draft.approval_available||draft.sources.some((source:{source_ref:string;verified_by:string})=>/^Synthetic /i.test(source.source_ref)||source.verified_by?.startsWith("fixture-"))) return json(req,409,{error:"approval_required"});
    const header=new Uint8Array(await file.slice(0,12).arrayBuffer());
    const signature=file.type==="image/jpeg"?[255,216,255]:file.type==="image/png"?[137,80,78,71,13,10,26,10]:[82,73,70,70];
    if(!signature.every((value,index)=>header[index]===value) || (file.type==="image/webp" && ![87,69,66,80].every((value,index)=>header[index+8]===value)))
      return json(req,400,{error:"invalid_photo"});
    const objectPath=`caption-staging/${draftId}/${crypto.randomUUID()}.${ext[file.type]}`;
    const media=supabase.storage.from("source-media");
    const {error:uploadError}=await media.upload(objectPath,file,{contentType:file.type,upsert:false});
    if(uploadError) return json(req,500,{error:"photo_upload_failed"});
    const {data:asset,error:assetError}=await supabase.from("assets").insert({storage_bucket:"source-media",storage_path:objectPath,asset_type:"source_image",source:"caption_staging_upload",mime_type:file.type}).select("id").single();
    if(assetError){await media.remove([objectPath]);return json(req,500,{error:"photo_upload_failed"});}
    return json(req,201,{asset_id:asset.id});
  }

  if (action === "caption-stage-photo" && req.method === "POST") {
    const body=await req.json().catch(()=>null);
    const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    if(!body||!uuid.test(body.id)||!uuid.test(body.asset_id)||!/^[0-9a-f]{32}$/.test(body.revision)||
       !["morning","evening"].includes(body.edition)||body.cleared!==true)
       return json(req,400,{error:"invalid_stage_request"});
    const {data:pair,error:pairError}=await supabase.from("caption_posts").select("id")
      .eq("draft_id",body.id).eq("draft_revision",body.revision).eq("asset_id",body.asset_id).eq("status","approved").maybeSingle();
    if(pairError) return json(req,500,{error:"post_review_unavailable"});
    if(!pair) return json(req,409,{error:"paired_review_required",message:"Review and approve the caption and photo together in Posts."});
    const {data,error}=await supabase.rpc("caption_stage_post",{p_post:pair.id,p_edition:body.edition,p_session:session.id});
    if(error) return json(req,500,{error:"staging_failed"});
    const result=data?.[0];
    return json(req,result?.package_id?200:409,result??{outcome:"staging_failed"});
  }

  if (req.method === "POST" && action === "shortcut-sync-key") {
    const body=await req.json().catch(()=>null);
    if(body?.operation==="revoke"){
      const {error}=await supabase.from("sync_clients").update({enabled:false})
        .eq("id",body.client_id).eq("name","iphone-shortcut-"+session.id);
      return error?json(req,500,{error:"key_revoke_failed"}):json(req,200,{ok:true});
    }
    if(body?.operation!=="create")return json(req,400,{error:"invalid_key_operation"});
    const key=randomToken(32);
    const hash=await sha256Hex(key);
    const {data,error}=await supabase.from("sync_clients")
      .insert({name:"iphone-shortcut-"+session.id,token_hash:hash,enabled:true})
      .select("id").single();
    if(error)return json(req,500,{error:"key_create_failed"});
    return json(req,201,{key,client_id:data.id});
  }

  if (req.method === "GET" && action === "queue") {
    try {
      return json(req, 200, { items: await queueData(supabase) });
    } catch (error) {
      return json(req, 500, {
        error: "queue_failed",
        message:
          error instanceof Error
            ? error.message
            : JSON.stringify(error),
      });
    }
  }

  if (req.method === "GET" && action === "field-reports") {
    try {
      return json(req, 200, { items: await fieldReportsData(supabase) });
    } catch (error) {
      return json(req, 500, {
        error: "field_reports_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (req.method === "POST" && action === "field-report") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    const required = [
      "report_date",
      "activity_type",
      "activity_title",
      "location_name",
      "purpose",
      "entries",
    ];

    const missing = required.filter((key) => body?.[key] == null);
    if (missing.length) {
      return json(req, 400, { error: "missing_fields", required: missing });
    }

    if (!Array.isArray(body.entries) || body.entries.length < 1) {
      return json(req, 400, { error: "at_least_one_entry_required" });
    }

    const { data: reportId, error } = await supabase.rpc(
      "create_field_report_v2",
      {
        p_report_date: body.report_date,
        p_activity_type: body.activity_type,
        p_activity_title: body.activity_title,
        p_location_name: body.location_name,
        p_ward: body.ward ?? null,
        p_constituency: body.constituency ?? null,
        p_participants: Array.isArray(body.participants)
          ? body.participants
          : [],
        p_purpose: body.purpose,
        p_entries: body.entries,
        p_issues: Array.isArray(body.issues) ? body.issues : [],
        p_evidence: Array.isArray(body.evidence) ? body.evidence : [],
        p_submitted_by: session.actor,
        p_photographer_name: body.photographer_name ?? null,
        p_photographer_drive_url: body.photographer_drive_url ?? null,
      },
    );

    if (error) {
      return json(req, 400, {
        error: "field_report_create_failed",
        message: error.message,
      });
    }

    return json(req, 201, {
      ok: true,
      field_report_id: reportId,
      status: "saved",
    });
  }

  if (req.method === "POST" && action === "field-report-package") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    if (!body?.field_report_id) {
      return json(req, 400, { error: "field_report_id_required" });
    }

    const { data: packageId, error } = await supabase.rpc(
      "prepare_field_report_package",
      {
        p_field_report_id: body.field_report_id,
        p_actor: session.actor,
      },
    );

    if (error) {
      return json(req, 400, {
        error: "field_report_package_failed",
        message: error.message,
      });
    }

    return json(req, 200, {
      ok: true,
      content_package_id: packageId,
      status: "review",
    });
  }

  if (req.method === "POST" && action === "field-report-photo-upload") {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return json(req, 400, { error: "invalid_multipart_form" });
    }

    const fieldReportId = String(form.get("field_report_id") || "").trim();
    const upload = form.get("file");

    if (!fieldReportId) {
      return json(req, 400, { error: "field_report_id_required" });
    }

    if (!(upload instanceof File)) {
      return json(req, 400, { error: "photo_file_required" });
    }

    const allowedMimeTypes = new Set([
      "image/jpeg",
      "image/png",
      "image/webp",
    ]);

    if (!allowedMimeTypes.has(upload.type)) {
      return json(req, 400, {
        error: "unsupported_photo_type",
        allowed: [...allowedMimeTypes],
      });
    }

    const maxBytes = 12 * 1024 * 1024;
    if (upload.size < 1 || upload.size > maxBytes) {
      return json(req, 400, {
        error: "photo_size_invalid",
        max_bytes: maxBytes,
      });
    }

    const { data: report, error: reportError } = await supabase
      .from("field_reports")
      .select("id,report_date")
      .eq("id", fieldReportId)
      .maybeSingle();

    if (reportError || !report) {
      return json(req, 404, { error: "field_report_not_found" });
    }

    const extByMime: Record<string, string> = {
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
    };

    const reportDate = String(report.report_date || new Date().toISOString().slice(0, 10));
    const year = reportDate.slice(0, 4);
    const month = reportDate.slice(5, 7);
    const objectPath =
      `field-reports/${year}/${month}/${fieldReportId}/${crypto.randomUUID()}.${extByMime[upload.type]}`;

    const { error: uploadError } = await supabase.storage
      .from("source-media")
      .upload(objectPath, upload, {
        contentType: upload.type,
        upsert: false,
      });

    if (uploadError) {
      return json(req, 500, {
        error: "photo_storage_upload_failed",
        message: uploadError.message,
      });
    }

    let assetId: string | null = null;

    try {
      const { data: asset, error: assetError } = await supabase
        .from("assets")
        .insert({
          storage_bucket: "source-media",
          storage_path: objectPath,
          asset_type: "source_image",
          source: "field_report_upload",
          mime_type: upload.type,
          verification_status: "unverified",
        })
        .select("id")
        .single();

      if (assetError) throw assetError;
      assetId = asset.id;

      const title =
        upload.name && upload.name.trim()
          ? upload.name.trim().slice(0, 240)
          : "Uploaded field photo";

      const { data: evidence, error: evidenceError } = await supabase
        .from("field_report_evidence")
        .insert({
          field_report_id: fieldReportId,
          evidence_type: "photo",
          title,
          source_reference: `uploaded-photo:${assetId}`,
          asset_id: assetId,
          notes: "Direct upload from the private Chai O'Clock field reporting dashboard.",
          verification_status: "unverified",
        })
        .select("id,asset_id,title,verification_status")
        .single();

      if (evidenceError) throw evidenceError;

      const { data: signed } = await supabase.storage
        .from("source-media")
        .createSignedUrl(objectPath, 60 * 15);

      return json(req, 201, {
        ok: true,
        evidence: {
          ...evidence,
          signed_url: signed?.signedUrl || null,
        },
      });
    } catch (error) {
      if (assetId) {
        await supabase.from("assets").delete().eq("id", assetId);
      }
      await supabase.storage.from("source-media").remove([objectPath]);

      return json(req, 500, {
        error: "photo_evidence_attach_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (req.method === "POST" && action === "field-report-drive-evidence") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    const fieldReportId = String(body?.field_report_id || "").trim();
    const driveUrl = String(body?.drive_url || "").trim();
    const photographerName = String(body?.photographer_name || "").trim();

    if (!fieldReportId) {
      return json(req, 400, { error: "field_report_id_required" });
    }

    if (!/^https:\/\/drive\.google\.com\//i.test(driveUrl)) {
      return json(req, 400, {
        error: "invalid_google_drive_url",
        message: "Google Drive evidence must begin with https://drive.google.com/",
      });
    }

    const { data: report, error: reportError } = await supabase
      .from("field_reports")
      .select("id")
      .eq("id", fieldReportId)
      .maybeSingle();

    if (reportError || !report) {
      return json(req, 404, { error: "field_report_not_found" });
    }

    const { data: existing, error: existingError } = await supabase
      .from("field_report_evidence")
      .select("id,source_url")
      .eq("field_report_id", fieldReportId)
      .eq("source_url", driveUrl)
      .maybeSingle();

    if (existingError) {
      return json(req, 500, {
        error: "drive_evidence_lookup_failed",
        message: existingError.message,
      });
    }

    let evidence = existing;

    if (!evidence) {
      const { data: inserted, error: insertError } = await supabase
        .from("field_report_evidence")
        .insert({
          field_report_id: fieldReportId,
          evidence_type: "photo",
          title: photographerName
            ? `${photographerName} — Google Drive folder`
            : "Photographer Google Drive folder",
          source_url: driveUrl,
          notes: "Photographer media handoff folder attached from the Evidence section.",
          verification_status: "unverified",
        })
        .select(
          "id,field_report_id,evidence_type,title,source_url,source_reference,asset_id,notes,verification_status,created_at",
        )
        .single();

      if (insertError) {
        return json(req, 500, {
          error: "drive_evidence_insert_failed",
          message: insertError.message,
        });
      }

      evidence = inserted;
    }

    const { error: updateError } = await supabase
      .from("field_reports")
      .update({
        photographer_name: photographerName || null,
        photographer_drive_url: driveUrl,
        updated_at: new Date().toISOString(),
      })
      .eq("id", fieldReportId);

    if (updateError) {
      return json(req, 500, {
        error: "drive_evidence_report_update_failed",
        message: updateError.message,
      });
    }

    return json(req, 200, {
      ok: true,
      evidence,
      photographer_drive_url: driveUrl,
    });
  }

  if (req.method === "GET" && action === "messaging-bank") {
    try {
      return json(req, 200, await messagingBankData(supabase));
    } catch (error) {
      return json(req, 500, {
        error: "messaging_bank_load_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (req.method === "POST" && action === "message-bank-hero-draft") {
    let body: any;
    try { body = await req.json(); }
    catch { return json(req, 400, { error: "invalid_json" }); }

    const id = String(body?.message_bank_item_id || "").trim();
    const channel = String(body?.channel || "FB").toUpperCase();
    if (!/^[0-9a-fA-F-]{36}$/.test(id) || !["FB","WA","IG"].includes(channel)) {
      return json(req, 400, {
        error: "invalid_hero_draft_request",
        message: "Choose an approved Message Bank item and a valid channel.",
      });
    }

    try {
      const { data, error } = await supabase.rpc("create_message_bank_hero_draft", {
        p_message_bank_item_id: id,
        p_channel: channel,
        p_is_test: false,
      });
      if (error) return json(req, 400, { error: "hero_draft_failed", message: error.message });
      const draft = Array.isArray(data) ? data[0] : data;
      return json(req, 201, { ok: true, draft, review_url: "https://davypere.github.io/chai_oclock-repo/" });
    } catch (error) {
      return json(req, 500, {
        error: "hero_draft_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (req.method === "POST" && action === "message-bank-item") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    const { data: itemId, error } = await supabase.rpc(
      "create_message_bank_item",
      {
        p_internal_label: body.internal_label ?? null,
        p_category: body.category ?? "other",
        p_pillar_id: body.pillar_id ?? null,
        p_exact_text: body.exact_text ?? null,
        p_caption_exact: body.caption_exact ?? null,
        p_attribution: body.attribution ?? null,
        p_claim_type: body.claim_type ?? "opinion",
        p_verification_status: body.verification_status ?? "not_required",
        p_source_url: body.source_url ?? null,
        p_source_reference: body.source_reference ?? null,
        p_source_notes: body.source_notes ?? null,
        p_template_key: body.template_key ?? null,
        p_image_guidance: body.image_guidance ?? null,
        p_notes: body.notes ?? null,
        p_actor: session.actor,
      },
    );

    if (error) {
      return json(req, 400, {
        error: "message_bank_create_failed",
        message: error.message,
      });
    }

    return json(req, 201, {
      ok: true,
      message_bank_item_id: itemId,
      status: "draft",
    });
  }

  if (req.method === "POST" && action === "message-bank-item-update") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    if (!body?.id) {
      return json(req, 400, { error: "message_bank_item_id_required" });
    }

    const { error } = await supabase.rpc(
      "update_message_bank_item",
      {
        p_item_id: body.id,
        p_internal_label: body.internal_label ?? null,
        p_category: body.category ?? "other",
        p_pillar_id: body.pillar_id ?? null,
        p_exact_text: body.exact_text ?? null,
        p_caption_exact: body.caption_exact ?? null,
        p_attribution: body.attribution ?? null,
        p_claim_type: body.claim_type ?? "opinion",
        p_verification_status: body.verification_status ?? "not_required",
        p_source_url: body.source_url ?? null,
        p_source_reference: body.source_reference ?? null,
        p_source_notes: body.source_notes ?? null,
        p_template_key: body.template_key ?? null,
        p_image_guidance: body.image_guidance ?? null,
        p_notes: body.notes ?? null,
        p_actor: session.actor,
      },
    );

    if (error) {
      return json(req, 400, {
        error: "message_bank_update_failed",
        message: error.message,
      });
    }

    return json(req, 200, { ok: true });
  }

  if (req.method === "POST" && action === "message-bank-status") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    if (
      !body?.id ||
      !["draft", "review", "approved", "paused", "retired"].includes(
        body?.status,
      )
    ) {
      return json(req, 400, { error: "invalid_message_bank_status_request" });
    }

    const { error } = await supabase.rpc(
      "set_message_bank_status",
      {
        p_item_id: body.id,
        p_status: body.status,
        p_note: body.note ?? null,
        p_actor: session.actor,
      },
    );

    if (error) {
      return json(req, 400, {
        error: "message_bank_status_failed",
        message: error.message,
      });
    }

    return json(req, 200, { ok: true, status: body.status });
  }

  if (req.method === "POST" && action === "field-report-issue-status") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    const allowed = [
      "reported",
      "verified",
      "action_required",
      "in_progress",
      "completed",
      "follow_up_needed",
    ];

    if (!body?.issue_id || !allowed.includes(body?.status)) {
      return json(req, 400, { error: "invalid_issue_status_request" });
    }

    const { data, error } = await supabase
      .from("field_report_issues")
      .update({
        status: body.status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", body.issue_id)
      .select("id,status,updated_at")
      .maybeSingle();

    if (error || !data) {
      return json(req, 400, {
        error: "issue_status_update_failed",
        message: error?.message || "issue not found",
      });
    }

    return json(req, 200, { ok: true, issue: data });
  }

  if (req.method === "POST" && action === "decision") {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json(req, 400, { error: "invalid_json" });
    }

    if (
      !body?.content_package_id ||
      !["approve", "reject"].includes(body?.decision)
    ) {
      return json(req, 400, { error: "invalid_decision_request" });
    }

    const { data, error } = await supabase.rpc("review_content_package", {
      p_content_package_id: body.content_package_id,
      p_decision: body.decision,
      p_note: body.note ?? null,
      p_actor: session.actor,
    });

    if (error) {
      return json(req, 400, {
        error: "review_failed",
        message: error.message,
      });
    }

    return json(req, 200, { ok: true, result: data });
  }

  if (req.method === "GET" && action === "caption-review") {
    const offset=Number(new URL(req.url).searchParams.get("offset")||0);
    if(!Number.isSafeInteger(offset)||offset<0)return json(req,400,{error:"invalid_offset"});
    const {data,error} = await supabase.from("caption_mobile_review").select("*")
      .order("created_at",{ascending:false}).order("id").range(offset,offset+99);
    if (error) return json(req,500,{error:"queue_unavailable"});
    const ids=data.map(item=>item.id);
    if (!ids.length) return json(req,200,{items:[]});
    const {data:reworks,error:reworkError}=await supabase.from("caption_rework")
      .select("original_id,status,replacement_id,updated_at,stage,error_code,error_detail,attempt_count,next_retry_at").or(`original_id.in.(${ids.join(",")}),replacement_id.in.(${ids.join(",")})`);
    if (reworkError) return json(req,500,{error:"queue_unavailable"});
    const statuses=new Map(reworks.map(row=>[row.original_id,row]));
    const revised=new Set(reworks.map(row=>row.replacement_id));
    return json(req,200,{items:data.map(item=>({...item,rework:statuses.get(item.id)??null,is_revision:revised.has(item.id)}))});
  }
  if (action === "caption-revision-comments" && ["GET","POST"].includes(req.method)) {
    const u=new URL(req.url);
    const body=req.method==="POST"?await req.json().catch(()=>null):null;
    const id=req.method==="GET"?u.searchParams.get("id"):body?.id;
    if (typeof id!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return json(req,400,{error:"invalid_revision"});
    const {data:revision,error:lookupError}=await supabase.from("caption_rework").select("replacement_id").eq("replacement_id",id).eq("status","ready").maybeSingle();
    if (lookupError) return json(req,500,{error:"revision_lookup_failed"});
    if (!revision) return json(req,404,{error:"revision_not_found"});
    if (req.method==="GET") {
      const {data,error}=await supabase.from("caption_revision_comments").select("id,reviewer,comment,created_at")
        .eq("draft_id",id).order("created_at",{ascending:false}).order("id").limit(100);
      return error?json(req,500,{error:"comments_unavailable"}):json(req,200,{comments:data});
    }
    const reviewer=typeof body.reviewer==="string"?body.reviewer.trim():"";
    const comment=typeof body.comment==="string"?body.comment.trim():"";
    if (!reviewer||reviewer.length>100||!comment||comment.length>2000) return json(req,400,{error:"invalid_comment"});
    const {error}=await supabase.from("caption_revision_comments").insert({draft_id:id,session_id:session.id,reviewer,comment});
    return error?json(req,500,{error:"comment_save_failed"}):json(req,201,{ok:true});
  }

  if (req.method === "POST" && action === "caption-rework-start") {
    const {id}=await req.json().catch(()=>({}));
    if(typeof id!=="string"||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))return json(req,400,{error:"invalid_caption"});
    try {return json(req,202,{started:await startCaptionRework(supabase,id)});}
    catch {return json(req,500,{error:"rework_start_failed"});}
  }

  if (req.method === "POST" && action === "caption-decision") {
    const b = await req.json().catch(()=>null);
    if (!b || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(b.id) ||
      !/^[0-9a-f]{32}$/.test(b.revision) || !["approve","request_changes","reject"].includes(b.decision) ||
      typeof b.reviewer !== "string" || !b.reviewer.trim() || b.reviewer.length>100 ||
      typeof b.note !== "string" || b.note.length>2000) return json(req,400,{error:"invalid_decision"});
    const {data,error} = await supabase.rpc("caption_mobile_decide",{p_id:b.id,p_revision:b.revision,
      p_decision:b.decision,p_reviewer:b.reviewer,p_note:b.note,p_session:session.id});
    if(error) return json(req,500,{error:"decision_failed"});
    if(data!=="recorded") return json(req,409,{outcome:data});
    if(b.decision==="request_changes") {
      try {return json(req,200,{outcome:data,rework_started:await startCaptionRework(supabase,b.id)});}
      catch {return json(req,200,{outcome:data,rework_started:false});}
    }
    return json(req,200,{outcome:data});
  }

  if (req.method === "POST" && action === "logout") {
    await supabase
      .from("dashboard_sessions")
      .delete()
      .eq("token_hash", session.tokenHash);

    return json(req, 200, { ok: true });
  }

  return json(req, 404, { error: "not_found" });
});
