async function initialisePostWorkspace(root, {draftId = null, embedded = false, canPair = true} = {}) {
const API = 'https://jrdtelveihwusdtpgnks.supabase.co/functions/v1/review-dashboard-api';
const SESSION_KEY = 'chai_oclock_review_session_v3';
const byId = id => root.querySelector('#' + id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const formatTime = value => new Intl.DateTimeFormat('en-KE', {dateStyle:'medium', timeStyle:'short', timeZone:'Africa/Nairobi'}).format(new Date(value));
const kenyaDate = () => new Intl.DateTimeFormat('en-CA', {year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Africa/Nairobi'}).format(new Date());
const sharingView = !embedded && new URLSearchParams(location.search).get('view') === 'sharing';
let posts = [], groups = [], dailyRequests = [], filter = sharingView ? 'all' : 'review', offset = 0;
let selectedId = new URLSearchParams(location.search).get('post');
let composerObjectUrl;

async function request(action, body, query = {}) {
  const headers = {'x-chai-dashboard-session':localStorage.getItem(SESSION_KEY) || ''};
  const options = {headers, cache:'no-store'};
  if (body !== undefined) {
    options.method = 'POST';
    options.body = body instanceof FormData ? body : JSON.stringify(body);
    if (!(body instanceof FormData)) headers['content-type'] = 'application/json';
  }
  const response = await fetch(API + '?' + new URLSearchParams({action,...query}), options);
  const data = await response.json();
  if (response.status === 401) {
    localStorage.removeItem(SESSION_KEY);
    byId('workspace').hidden = true;
    byId('access').hidden = false;
    throw Error('Reviewer access has expired. Open Caption Studio to reconnect.');
  }
  if (!response.ok) throw Error(data.error || 'The request could not be completed. Try again.');
  return data;
}

async function withProgress(button, status, message, operation) {
  button.disabled = true;
  status.textContent = message;
  const spinner = document.createElement('span');
  spinner.className = 'spinner';
  spinner.setAttribute('aria-hidden','true');
  status.prepend(spinner);
  try { await operation(); }
  catch (error) { status.textContent = error.message; }
  finally { spinner.remove(); button.disabled = false; }
}

async function loadLibrary(append = false) {
  const data = await request('post-library', undefined, {offset:String(append ? offset : 0), ...(draftId ? {draft_id:draftId} : {})});
  if (embedded) {
    let page = data;
    while (page.has_more) {
      page = await request('post-library',undefined,{offset:String(data.items.length),draft_id:draftId});
      data.items.push(...page.items);
    }
    data.has_more = false;
  }
  posts = append ? [...posts,...data.items] : data.items;
  offset = append ? offset + data.items.length : data.items.length;
  groups = data.groups;
  dailyRequests = data.requests;
  byId('more').hidden = !data.has_more;
  if (selectedId && !posts.some(post => post.id === selectedId)) {
    const selected = await request('post-library', undefined, {id:selectedId, ...(draftId ? {draft_id:draftId} : {})});
    posts.push(...selected.items);
  }
  if (embedded) {
    selectedId = posts.some(post => post.id === selectedId) ? selectedId : posts[0]?.id;
    const selector = byId('pair-selector');
    selector.hidden = !posts.length;
    selector.querySelector('select').innerHTML = posts.map(post => '<option value="'+post.id+'">'+escapeHtml(post.post_code+' · '+(post.status==='review'?'Photo review needed':post.status))+'</option>').join('');
    selector.querySelector('select').value = selectedId || '';
    selector.querySelector('select').onchange = async event => {
      selectedId = event.target.value;
      renderLibrary();
      try { await renderDetail(); } catch (error) { byId('feedback').textContent = error.message; }
    };
  } else renderDaily();
  renderLibrary();
  if (selectedId) await renderDetail();
  else if (embedded) byId('feedback').textContent='Attach a photo to prepare this caption for final post approval.';
}

function renderDaily() {
  const today = dailyRequests.find(item => item.request_date === kenyaDate());
  const outstanding = dailyRequests.filter(item => !item.completed_at).length;
  const currentHour = Number(new Intl.DateTimeFormat('en-GB',{hour:'2-digit',hourCycle:'h23',timeZone:'Africa/Nairobi'}).format(new Date()));
  const slotHours = [6,9,12,15,18];
  const currentSlot = slotHours.findLast(hour => hour <= currentHour);
  byId('daily').innerHTML = '<div class="daily-layout"><div><h2>Daily preparation</h2><p>' +
    (today ? today.completed_at ? 'Today’s preparation is marked complete.' : 'Today’s photo and caption preparation request is open.' : 'The next daily preparation request opens at 6 a.m. Kenya time.') +
    '</p><p class="muted">'+outstanding+' open request'+(outstanding===1?'':'s')+' in the past seven days. Daily requests open at 6 a.m.</p></div>'+
    (today && !today.completed_at ? '<button id="daily-complete">Mark preparation complete</button>' : '')+
    '</div><div class="schedule" aria-label="Posting timetable in Kenya time">'+slotHours.map((hour,index)=>'<span class="'+(hour===currentSlot && currentHour<20?'due':'')+'">'+['6 a.m.','9 a.m.','Noon','3 p.m.','6 p.m.'][index]+'</span>').join('')+'</div><p class="muted">Kenya time · Posting window closes at 8 p.m.</p>';
  const complete = byId('daily-complete');
  if (complete) complete.onclick = () => withProgress(complete, byId('feedback'), 'Saving preparation status…', async () => {
    await request('post-daily-complete',{date:today.request_date});
    await loadLibrary();
    byId('feedback').textContent = 'Preparation marked complete.';
  });
}

function renderLibrary() {
  const term = byId('search').value.trim().toLowerCase();
  const matches = posts.filter(post => (!sharingView || post.share_count>0) && (filter==='all' || post.status===filter) &&
    [post.post_code,post.caption_text].some(value=>value.toLowerCase().includes(term)));
  if (sharingView) matches.sort((a,b) => Date.parse(b.last_shared_at)-Date.parse(a.last_shared_at));
  byId('post-grid').innerHTML = matches.map(post => '<a class="post-card" href="./?view=captions&amp;caption='+post.draft_id+'&amp;post='+post.id+'">'+
    (post.image_url ? '<img src="'+escapeHtml(post.image_url)+'" alt="Photo paired with '+escapeHtml(post.post_code)+'" loading="lazy">' : '<p class="warning">Photo unavailable</p>')+
    '<div class="card-body"><div class="card-top"><span class="post-code">'+escapeHtml(post.post_code)+'</span><span class="badge '+post.status+'">'+escapeHtml(post.status==='review'?'To review':post.status)+'</span></div>'+
    (!post.evidence_current ? '<span class="warning">Evidence changed · New review needed</span>' : '')+
    '<p>'+escapeHtml(post.caption_text)+'</p><span class="counts">'+post.share_count+' confirmed group posts · '+post.group_count+' distinct groups</span><span class="open-label">Open post</span></div></a>').join('');
  byId('library-status').textContent = matches.length ? matches.length+' posts shown' : (sharingView ? 'No confirmed shares among the loaded posts. Load older posts below when available.' : 'No posts in this view. Pair a caption and photo to start.');
  byId('library').hidden = embedded || Boolean(selectedId);
  byId('detail').hidden = !selectedId;
}

async function openComposer() {
  if (composerObjectUrl) URL.revokeObjectURL(composerObjectUrl);
  composerObjectUrl = undefined;
  byId('composer').hidden = false;
  byId('composer').textContent = 'Loading captions and photos…';
  byId('composer').scrollIntoView({behavior:'smooth',block:'start'});
  const [drafts,photos] = await Promise.all([request('caption-review'),request('post-photos')]);
  let captions = drafts.items;
  let draftOffset = captions.length;
  while (draftOffset && draftOffset % 100 === 0) {
    const page = await request('caption-review',undefined,{offset:String(draftOffset)});
    captions.push(...page.items);
    if (page.items.length<100) break;
    draftOffset+=page.items.length;
  }
  captions = captions.filter(item => (!draftId || item.id === draftId) && item.result.disposition==='draft' && item.approval_available &&
    (!item.decision || item.decision==='approve') && !item.sources.some(source=>/^Synthetic /i.test(source.source_ref)||source.verified_by?.startsWith('fixture-')));
  if (!captions.length) {
    byId('composer').innerHTML = '<h2>No eligible captions yet</h2><p>A draft needs current verified sources before it can be paired for review.</p><a href="./?view=captions">Open caption review</a>';
    return;
  }
  byId('composer').innerHTML = '<form id="pair-form"><div class="card-top"><h2>Pair a caption and photo</h2><button id="cancel-pair" type="button">Cancel</button></div><div class="button-row"><a class="button" href="https://drive.google.com/drive/folders/1Ws2EZQHBh2B_Uz8CeDbt-UAHoe7BGsrO" target="_blank" rel="noopener noreferrer">Open Google Drive photo folder ↗</a></div><p class="muted">Download your chosen photo from Drive, then upload it below. On iPhone, you can also use Browse to choose Google Drive in Files.</p><label>Caption<select name="draft" required>'+captions.map((item,index)=>'<option value="'+item.id+'">'+escapeHtml((index+1)+'. '+item.result.caption.slice(0,110))+'</option>').join('')+'</select></label><label>Upload a photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label><p class="muted">Or choose an uploaded photograph.</p><div class="photo-options">'+photos.items.map((photo,index)=>'<button type="button" data-asset="'+photo.id+'" aria-pressed="false"><img src="'+escapeHtml(photo.url)+'" alt="Choose uploaded photo '+(index+1)+'" loading="lazy"></button>').join('')+'</div><button id="clear-photo" type="button" hidden>Cancel photo selection</button><div class="composer-preview"><img hidden alt="Selected photo for this post"><p class="full-caption"></p></div><label class="check"><input type="checkbox" name="cleared" required> I confirm the selected photo is cleared to use.</label><div class="button-row"><button class="primary" type="submit">Save pair for review</button></div><p role="status"></p></form>';
  const form = byId('pair-form');
  const status = form.querySelector('[role=status]');
  const image = form.querySelector('.composer-preview img');
  const caption = form.querySelector('.full-caption');
  let assetId, localPhoto;
  const clearPhoto = byId('clear-photo');
  function clearPhotoSelection() {
    if (composerObjectUrl) URL.revokeObjectURL(composerObjectUrl);
    composerObjectUrl = undefined;
    assetId = null;
    localPhoto = null;
    form.elements.photo.value = '';
    image.removeAttribute('src');
    image.hidden = true;
    clearPhoto.hidden = true;
    form.elements.cleared.checked = false;
    for (const choice of form.querySelectorAll('[data-asset]')) choice.setAttribute('aria-pressed', 'false');
    status.textContent = '';
  }
  clearPhoto.onclick = () => {
    clearPhotoSelection();
    form.elements.photo.focus();
    status.textContent = 'Photo selection cancelled. Choose another photo.';
  };
  function updateCaption() { caption.textContent = captions.find(item=>item.id===form.elements.draft.value).result.caption; }
  form.elements.draft.onchange = updateCaption;
  const requestedDraft = draftId || new URLSearchParams(location.search).get('draft');
  if (captions.some(item=>item.id===requestedDraft)) form.elements.draft.value=requestedDraft;
  updateCaption();
  if (embedded) form.elements.draft.closest('label').hidden = true;
  for (const button of form.querySelectorAll('[data-asset]')) button.onclick = () => {
    if (composerObjectUrl) URL.revokeObjectURL(composerObjectUrl);
    composerObjectUrl = undefined;
    clearPhoto.hidden = false;
    status.textContent = '';
    assetId=button.dataset.asset; localPhoto=null; form.elements.photo.value='';
    image.src=photos.items.find(photo=>photo.id===assetId).url; image.hidden=false;
    for (const choice of form.querySelectorAll('[data-asset]')) choice.setAttribute('aria-pressed',String(choice===button));
    form.elements.cleared.checked=false;
  };
  form.elements.photo.onchange = () => {
    const file=form.elements.photo.files[0];
    assetId=null; localPhoto=null; image.hidden=true; image.removeAttribute('src'); form.elements.cleared.checked=false;
    clearPhoto.hidden = true;
    status.textContent = '';
    for (const choice of form.querySelectorAll('[data-asset]')) choice.setAttribute('aria-pressed','false');
    if (composerObjectUrl) URL.revokeObjectURL(composerObjectUrl);
    composerObjectUrl = undefined;
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size>12*1024*1024) {status.textContent='Choose a JPEG, PNG or WebP photo up to 12 MB.';return;}
    localPhoto=file; composerObjectUrl=URL.createObjectURL(file); image.src=composerObjectUrl; image.hidden=false;
    clearPhoto.hidden = false;
  };
  byId('cancel-pair').onclick = () => {
    clearPhotoSelection();
    byId('composer').hidden = true;
    byId('new-post').focus();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if ((!assetId && !localPhoto) || !image.complete || !image.naturalWidth) {status.textContent='Choose a photograph and wait for its preview.';return;}
    const draft=captions.find(item=>item.id===form.elements.draft.value);
    const uploadFile=localPhoto;
    const controls=Array.from(form.elements);
    const button=form.querySelector('[type=submit]');
    void withProgress(button,status,'Saving caption and photo…',async()=>{
      controls.forEach(control=>control.disabled=true);
      try {
        if (!assetId) {const upload=new FormData();upload.set('file',uploadFile);assetId=(await request('post-upload',upload)).asset_id;}
        const created=await request('post-create',{draft_id:draft.id,revision:draft.revision,asset_id:assetId,cleared:true});
        if (embedded) {
          selectedId = created.id;
          byId('composer').hidden = true;
          await loadLibrary();
          byId('detail').scrollIntoView({behavior:'smooth',block:'start'});
        } else location.href='./?view=captions&caption='+encodeURIComponent(draft.id)+'&post='+encodeURIComponent(created.id);
      } finally { controls.forEach(control=>control.disabled=false); }
    });
  };
}

async function renderDetail() {
  const post=posts.find(item=>item.id===selectedId);
  if (!post) {byId('detail').textContent='This post is unavailable.';return;}
  byId('detail').innerHTML = '<div class="detail-top"><a href="./posts.html">All caption and photo pairs</a><span class="post-code">'+escapeHtml(post.post_code)+'</span></div><article class="panel"><div class="card-top"><h2>'+escapeHtml(post.post_code)+'</h2><span class="badge '+post.status+'">'+escapeHtml(post.status==='review'?'To review':post.status)+'</span></div>'+
    (!post.evidence_current?'<p class="warning">The caption’s evidence or review status changed. Create a new pair from a current draft before staging.</p>':'')+
    '<div class="post-preview">'+(post.image_url?'<img src="'+escapeHtml(post.image_url)+'" alt="Photo paired with '+escapeHtml(post.post_code)+'">':'<p class="warning">Photo unavailable. Refresh to retry.</p>')+'<div><p class="full-caption">'+escapeHtml(post.caption_text)+'</p><p class="muted">This ID identifies this exact caption revision and photograph.</p><a href="./?view=captions&caption='+post.draft_id+'">Open caption evidence and change requests</a></div></div><div id="post-actions"></div></article><section class="panel"><h2>Sharing history</h2><p>'+post.share_count+' confirmed group posts · '+post.group_count+' distinct groups'+(post.last_shared_at?' · Last shared '+escapeHtml(formatTime(post.last_shared_at)):'')+'</p><p>This photo appears in '+post.photo_share_count+' confirmed group posts across all its caption pairs.</p><p class="muted">Counts come from your confirmed entries. Audience views and analytics are awaiting connection.</p><div id="share-history">Loading history…</div></section>';
  if (embedded) byId('detail').querySelector('.post-preview a').remove();
  if (post.status==='review') mountDecision(post);
  if (post.status==='approved') mountSharing(post);
  if (post.status==='rejected') byId('post-actions').innerHTML='<p class="warning">This pair was rejected. Select a different photo or a revised caption to create a new post.</p>';
  await loadHistory(post.id);
}

function mountDecision(post) {
  byId('post-actions').innerHTML='<form id="review-form" class="review-form"><label>Reviewer name<input name="reviewer" maxlength="100" autocomplete="name" required></label><label>Review note<textarea name="note" rows="3" maxlength="2000"></textarea></label><div class="button-row"><button type="submit" value="approve" class="primary" disabled>Approve caption and photo</button><button type="submit" value="reject">Reject pair</button></div><p role="status"></p></form>';
  const form=byId('review-form');
  const photo=byId('detail').querySelector('.post-preview>img');
  const approve=form.querySelector('[value=approve]');
  function updateApproval() { approve.disabled=!post.evidence_current || !photo?.naturalWidth; }
  if (photo) {photo.onload=updateApproval;photo.onerror=updateApproval;}
  updateApproval();
  form.onsubmit = event => {
    event.preventDefault();
    const button=event.submitter;
    const payload={id:post.id,decision:button.value,reviewer:form.elements.reviewer.value.trim(),note:form.elements.note.value};
    void withProgress(button,form.querySelector('[role=status]'),'Saving post decision…',async()=>{
      const buttons=form.querySelectorAll('button');buttons.forEach(item=>item.disabled=true);
      try {
        await request('post-decision',payload);
        await loadLibrary();
        if (embedded) document.dispatchEvent(new CustomEvent('chai-caption-updated'));
      }
      finally {buttons.forEach(item=>item.disabled=false);updateApproval();}
    });
  };
}

function mountSharing(post) {
  byId('post-actions').innerHTML='<div class="review-form"><h3>Approved post</h3><p class="muted">Approved '+escapeHtml(formatTime(post.reviewed_at))+' by '+escapeHtml(post.reviewed_by)+'.</p><div class="button-row"><button id="copy-caption">Copy caption</button><button id="share-post" disabled>Preparing photo…</button></div><p id="send-status" role="status"></p><form id="stage-form"><label>Staging shortcut edition<select name="edition"><option value="morning">Morning</option><option value="evening">Evening</option></select></label><button type="submit" '+(!post.evidence_current?'disabled':'')+'>Send this pair to staging</button><p role="status"></p></form></div><form id="share-form" class="review-form"><h3>Confirm where you shared it</h3><p>After posting in WhatsApp, select the groups that received this exact caption and photo.</p><div class="share-groups">'+groups.map(group=>'<label class="check"><input type="checkbox" name="group" value="'+group.id+'">'+escapeHtml(group.name)+'</label>').join('')+'</div><button type="submit" class="primary">Record confirmed shares</button><p role="status"></p></form><form id="group-form"><label>Add a WhatsApp group<input name="groupName" maxlength="100" placeholder="Group name or internal label" required></label><button type="submit">Add group</button><p role="status"></p></form>';
  byId('copy-caption').onclick=()=>withProgress(byId('copy-caption'),byId('send-status'),'Copying…',async()=>{await navigator.clipboard.writeText(post.caption_text);byId('send-status').textContent='Caption copied.';});
  const stageForm=byId('stage-form');
  stageForm.onsubmit=event=>{
    event.preventDefault();
    const edition=stageForm.elements.edition.value;
    void withProgress(stageForm.querySelector('button'),stageForm.querySelector('[role=status]'),'Sending pair to staging…',async()=>{
      await request('post-stage',{id:post.id,edition});
      stageForm.querySelector('[role=status]').textContent=post.post_code+' is ready in '+edition+' staging. Run your iPhone staging shortcut for that edition.';
    });
  };
  let shareRequest;
  const form=byId('share-form');
  form.onchange=()=>{shareRequest=null;};
  form.onsubmit=event=>{
    event.preventDefault();
    const selected=Array.from(form.querySelectorAll('input:checked')).map(input=>input.value);
    const status=form.querySelector('[role=status]');
    if (!selected.length) {status.textContent='Select at least one group that received the post.';return;}
    shareRequest ||= {id:post.id,request_id:crypto.randomUUID(),group_ids:selected,shared_at:new Date().toISOString()};
    void withProgress(form.querySelector('button'),status,'Recording confirmed shares…',async()=>{
      await request('post-share',shareRequest);
      await loadLibrary();
      byId('feedback').textContent='Confirmed sharing history saved for '+post.post_code+'.';
    });
  };
  const groupForm=byId('group-form');
  groupForm.onsubmit=event=>{event.preventDefault();void withProgress(groupForm.querySelector('button'),groupForm.querySelector('[role=status]'),'Adding group…',async()=>{
    await request('post-group',{name:groupForm.elements.groupName.value.trim()});await loadLibrary();
  });};
  void prepareShare(post);
}

async function prepareShare(post) {
  const button=byId('share-post');
  try {
    if (!post.image_url) throw Error('Photo unavailable. Refresh to retry.');
    const response=await fetch(post.image_url);
    if (!response.ok) throw Error('Photo download failed. Refresh to retry.');
    const blob=await response.blob();
    const ext={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[blob.type];
    if (!ext) throw Error('Photo format unavailable. Use the staging shortcut.');
    const file=new File([blob],post.post_code+'.'+ext,{type:blob.type});
    button.disabled=false;
    const canShare=navigator.canShare?.({files:[file],text:post.caption_text});
    button.textContent=canShare?'Share photo and caption':'Download photo';
    button.onclick=async()=>{
      try {
        if (canShare) {
          await navigator.share({files:[file],text:post.caption_text});
          byId('send-status').textContent='Check that WhatsApp received both the photo and caption, then record the groups after sending.';
        } else {
          const objectUrl=URL.createObjectURL(file), link=document.createElement('a');
          link.href=objectUrl;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(objectUrl),60000);
          byId('send-status').textContent='Photo downloaded. Copy the caption and share them in WhatsApp, then confirm the groups below.';
        }
      } catch(error) {if(error.name!=='AbortError')byId('send-status').textContent='Sharing could not open. Use Copy caption and the staging shortcut.';}
    };
  } catch(error) {button.textContent='Photo unavailable';byId('send-status').textContent=error.message;}
}

async function loadHistory(id) {
  const data=await request('post-history',undefined,{id});
  byId('share-history').innerHTML=data.items.length?data.items.map(batch=>'<div class="history-entry '+(batch.voided_at?'voided':'')+'"><strong>'+escapeHtml(formatTime(batch.shared_at))+'</strong><p>'+batch.caption_share_events.map(event=>escapeHtml(event.caption_whatsapp_groups.name)).join(', ')+'</p>'+(batch.voided_at?'<p class="muted">Entry undone</p>':'<button data-undo="'+batch.id+'">Undo entry</button>')+'</div>').join(''):'<p>No confirmed shares recorded yet.</p>';
  for (const button of byId('share-history').querySelectorAll('[data-undo]')) button.onclick=()=>withProgress(button,byId('feedback'),'Undoing sharing entry…',async()=>{
    await request('post-share-undo',{id:button.dataset.undo});await loadLibrary();byId('feedback').textContent='Sharing entry undone.';
  });
}

byId('new-post').disabled = !canPair;
byId('new-post').onclick=()=>openComposer().catch(error=>{byId('composer').textContent=error.message;});
byId('refresh').onclick=()=>withProgress(byId('refresh'),byId('feedback'),'Refreshing…',async()=>{await loadLibrary();byId('feedback').textContent='Posts refreshed.';});
byId('more').onclick=()=>withProgress(byId('more'),byId('feedback'),'Loading older posts…',async()=>{await loadLibrary(true);byId('feedback').textContent='Older posts loaded.';});
byId('search').oninput=renderLibrary;
for (const button of byId('filters').querySelectorAll('button')) button.onclick=()=>{
  filter=button.dataset.filter;
  for (const choice of byId('filters').querySelectorAll('button')) choice.setAttribute('aria-pressed',String(choice===button));
  renderLibrary();
};
async function start() {
  if (!localStorage.getItem(SESSION_KEY)) {byId('access').hidden=false;return;}
  byId('workspace').hidden=false;
  if (sharingView) {
    document.title='Sharing history · Chai O’Clock Media';
    root.querySelector('.page-heading h1').textContent='Sharing history';
    root.querySelector('.page-heading p:last-child').textContent='Confirmed WhatsApp group shares for each caption and photograph.';
    byId('new-post').hidden=true;
    byId('filters').hidden=true;
  }
  try {
    if (!embedded && new URLSearchParams(location.search).has('draft')) {
      location.replace('./?view=captions&caption='+encodeURIComponent(new URLSearchParams(location.search).get('draft'))+'&attach=1#caption-photo-review');
      return;
    }
    await loadLibrary();
    if (embedded && canPair && new URLSearchParams(location.search).get('attach') === '1') await openComposer();
    if (!embedded && selectedId) {
      const post = posts.find(item => item.id === selectedId);
      if (post) location.replace('./?view=captions&caption='+encodeURIComponent(post.draft_id)+'&post='+encodeURIComponent(post.id));
    }
  } catch(error) {byId('feedback').textContent=error.message;}
}
await start();

}

export async function mountCaptionPostWorkspace(root, draftId, {canPair = true} = {}) {
  root.className = "caption-post-workspace";
  root.innerHTML = `<section id="access" hidden><p>Reviewer access expired. Reconnect from Settings.</p></section>
    <section id="workspace" hidden><div class="page-heading"><div><h2>Photo and final post approval</h2><p>Pair this exact caption revision with a photo before staging.</p></div><button id="new-post" class="primary">Attach a photo</button></div>
    <label id="pair-selector" hidden>Saved caption and photo pair<select aria-label="Saved caption and photo pair"></select></label>
    <section id="composer" class="panel" hidden></section><section id="detail" hidden></section>
    <section id="library" hidden><div id="filters"></div><input id="search" aria-label="Search pairs"><button id="refresh">Refresh</button><div id="post-grid"></div><p id="library-status"></p><button id="more" hidden>More</button></section></section>
    <p id="feedback" role="status" aria-live="polite"></p>`;
  await initialisePostWorkspace(root, {draftId, embedded:true, canPair});
}

if (document.querySelector("body > main #post-grid")) void initialisePostWorkspace(document);
