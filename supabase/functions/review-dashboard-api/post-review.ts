const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const revision = /^[0-9a-f]{32}$/;
const imageTypes: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
};

export async function handlePostReview(req: Request, action: string, db: any, session: {id: string}) {
  const reply = (status: number, body: unknown) => ({status, body});
  const url = new URL(req.url);
  const body = req.method === 'POST' && action !== 'post-upload'
    ? await req.json().catch(() => null) : null;

  if (action === 'post-library' && req.method === 'GET') {
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return reply(400, {error: 'invalid_offset'});
    const {error: dailyError} = await db.rpc('caption_open_daily_request');
    if (dailyError) throw dailyError;
    const selectedId = url.searchParams.get('id');
    if (selectedId && !uuid.test(selectedId)) return reply(400,{error:'invalid_post'});
    const selectedDraft = url.searchParams.get('draft_id');
    if (selectedDraft && !uuid.test(selectedDraft)) return reply(400,{error:'invalid_draft'});
    const postQuery = db.from('caption_post_library').select('*').order('post_number', {ascending:false});
    if (selectedDraft) postQuery.eq('draft_id',selectedDraft);
    const [posts, groups, requests] = await Promise.all([
      selectedId ? postQuery.eq('id',selectedId) : postQuery.range(offset, offset+49),
      db.from('caption_whatsapp_groups').select('id,name').order('name').limit(1000),
      db.from('caption_daily_requests').select('request_date,requested_at,completed_at').order('request_date', {ascending:false}).limit(7),
    ]);
    if (posts.error || groups.error || requests.error) throw Error('library_unavailable');
    const items = await Promise.all(posts.data.map(async (post: any) => {
      const {data} = await db.storage.from(post.storage_bucket).createSignedUrl(post.storage_path, 900);
      const {storage_bucket, storage_path, ...item} = post;
      return {...item, image_url: data?.signedUrl || null};
    }));
    return reply(200, {items, groups:groups.data, requests:requests.data, has_more:items.length===50});
  }

  if (action === 'post-photos' && req.method === 'GET') {
    const {data, error} = await db.from('assets').select('id,storage_path')
      .eq('storage_bucket','source-media').eq('asset_type','source_image')
      .in('source',['caption_staging_upload','field_report_upload'])
      .in('mime_type',Object.keys(imageTypes)).order('created_at',{ascending:false}).limit(100);
    if (error) throw error;
    if (!data.length) return reply(200,{items:[]});
    const {data: signed, error: signingError} = await db.storage.from('source-media').createSignedUrls(data.map((asset:any)=>asset.storage_path),900);
    if (signingError) throw signingError;
    const links = new Map((signed || []).map((link:any)=>[link.path,link.signedUrl]));
    return reply(200,{items:data.filter((asset:any)=>links.get(asset.storage_path)).map((asset:any)=>({id:asset.id,url:links.get(asset.storage_path)}))});
  }

  if (action === 'post-upload' && req.method === 'POST') {
    const form = await req.formData().catch(()=>null);
    const file = form?.get('file');
    if (!(file instanceof File) || !Object.hasOwn(imageTypes,file.type) || file.size<12 || file.size>12*1024*1024) return reply(400,{error:'Choose a JPEG, PNG or WebP photo up to 12 MB.'});
    const header = new Uint8Array(await file.slice(0,12).arrayBuffer());
    const signature = file.type==='image/jpeg' ? [255,216,255] : file.type==='image/png' ? [137,80,78,71,13,10,26,10] : [82,73,70,70];
    if (!signature.every((value,index)=>header[index]===value) || (file.type==='image/webp' && ![87,69,66,80].every((value,index)=>header[index+8]===value))) return reply(400,{error:'The photo format could not be verified.'});
    const path = `caption-staging/review/${crypto.randomUUID()}.${imageTypes[file.type]}`;
    const media = db.storage.from('source-media');
    const {error: uploadError} = await media.upload(path,file,{contentType:file.type,upsert:false});
    if (uploadError) throw uploadError;
    const {data, error} = await db.from('assets').insert({storage_bucket:'source-media',storage_path:path,asset_type:'source_image',source:'caption_staging_upload',mime_type:file.type}).select('id').single();
    if (error) { await media.remove([path]); throw error; }
    return reply(201,{asset_id:data.id});
  }

  if (action === 'post-create' && req.method === 'POST') {
    if (!body || !uuid.test(body.draft_id) || !uuid.test(body.asset_id) || !revision.test(body.revision) || body.cleared!==true) return reply(400,{error:'Choose a caption, a photo and confirm photo clearance.'});
    const {data,error} = await db.rpc('caption_create_post',{p_draft:body.draft_id,p_revision:body.revision,p_asset:body.asset_id,p_session:session.id});
    return error ? reply(409,{error:'The caption or photo is unavailable. Refresh and review its evidence.'}) : reply(201,{id:data});
  }

  if (action === 'post-decision' && req.method === 'POST') {
    if (!body || !uuid.test(body.id) || !['approve','reject'].includes(body.decision) || typeof body.reviewer!=='string' || !body.reviewer.trim() || body.reviewer.length>100 || typeof body.note!=='string' || body.note.length>2000) return reply(400,{error:'Enter your name and a valid decision.'});
    const {data,error} = await db.rpc('caption_decide_post',{p_post:body.id,p_decision:body.decision,p_reviewer:body.reviewer,p_note:body.note,p_session:session.id});
    return error || data!=='recorded' ? reply(409,{error:'The post changed or was already reviewed. Refresh to see its current state.'}) : reply(200,{outcome:data});
  }

  if (action === 'post-stage' && req.method === 'POST') {
    if (!body || !uuid.test(body.id) || !['morning','evening'].includes(body.edition)) return reply(400,{error:'Choose a post and an edition.'});
    const {data,error} = await db.rpc('caption_stage_post',{p_post:body.id,p_edition:body.edition,p_session:session.id});
    return error || !data?.[0]?.package_id ? reply(409,{error:'Current approval for this caption and photo is required.'}) : reply(200,data[0]);
  }

  if (action === 'post-group' && req.method === 'POST') {
    const name = typeof body?.name==='string' ? body.name.trim() : '';
    if (!name || name.length>100) return reply(400,{error:'Enter a group name up to 100 characters.'});
    const {data,error} = await db.from('caption_whatsapp_groups').insert({name}).select('id,name').single();
    return error ? reply(409,{error:'This group name already exists or could not be saved.'}) : reply(201,data);
  }

  if (action === 'post-share' && req.method === 'POST') {
    if (!body || !uuid.test(body.id) || !uuid.test(body.request_id) || !Array.isArray(body.group_ids) || body.group_ids.length<1 || body.group_ids.length>100 || !body.group_ids.every((id:unknown)=>typeof id==='string'&&uuid.test(id)) || !Number.isFinite(Date.parse(body.shared_at))) return reply(400,{error:'Select the groups where you actually shared this post.'});
    const {data,error} = await db.rpc('caption_record_shares',{p_request:body.request_id,p_post:body.id,p_groups:body.group_ids,p_shared_at:body.shared_at,p_session:session.id});
    return error ? reply(409,{error:'Sharing could not be confirmed. Refresh the history before retrying.'}) : reply(200,{outcome:data});
  }

  if (action === 'post-history' && req.method === 'GET') {
    const id=url.searchParams.get('id');
    if (!id || !uuid.test(id)) return reply(400,{error:'invalid_post'});
    const {data,error} = await db.from('caption_share_batches').select('id,shared_at,recorded_at,voided_at,caption_share_events(caption_whatsapp_groups(name))').eq('post_id',id).order('shared_at',{ascending:false}).limit(100);
    return error ? reply(500,{error:'history_unavailable'}) : reply(200,{items:data});
  }

  if (action === 'post-share-undo' && req.method === 'POST') {
    if (!body || !uuid.test(body.id)) return reply(400,{error:'invalid_share'});
    const {error} = await db.from('caption_share_batches').update({voided_at:new Date().toISOString()}).eq('id',body.id).is('voided_at',null);
    return error ? reply(500,{error:'Could not undo this entry.'}) : reply(200,{ok:true});
  }

  if (action === 'post-daily-complete' && req.method === 'POST') {
    if (!body || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) return reply(400,{error:'invalid_date'});
    const {data,error} = await db.from('caption_daily_requests').update({completed_at:new Date().toISOString(),completed_session:session.id}).eq('request_date',body.date).is('completed_at',null).select('request_date');
    return error || !data?.length ? reply(409,{error:'This request changed. Refresh the page.'}) : reply(200,{ok:true});
  }
  return reply(404,{error:'not_found'});
}
