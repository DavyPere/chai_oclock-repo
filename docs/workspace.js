const API = 'https://jrdtelveihwusdtpgnks.supabase.co/functions/v1/review-dashboard-api';
const SESSION_KEY = 'chai_oclock_review_session_v3';
const element = id => document.getElementById(id);
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const isCreate = new URLSearchParams(location.search).get('section') === 'create';
let loading = false;
let poll;

async function request(action, query = {}, body) {
  const headers = {'x-chai-dashboard-session':localStorage.getItem(SESSION_KEY) || ''};
  const options = {headers,cache:'no-store'};
  if (body !== undefined) {
    options.method = 'POST';
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(API+'?'+new URLSearchParams({action,...query}), options);
  const data = await response.json();
  if (response.status === 401) {
    localStorage.removeItem(SESSION_KEY);
    element('workspace').hidden = true;
    element('access').hidden = false;
    throw Error('Reviewer access expired. Reconnect this browser.');
  }
  if (!response.ok) throw Error(data.error || 'The workspace could not load. Try refreshing.');
  return data;
}

async function allCaptions() {
  const items = [];
  let page;
  do {
    page = await request('caption-review',{offset:String(items.length)});
    items.push(...page.items);
  } while (page.items.length === 100);
  return items;
}

function renderDaily(requests) {
  const date = new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',day:'2-digit',timeZone:'Africa/Nairobi'}).format(new Date());
  const today = requests.find(item => item.request_date === date);
  element('daily').innerHTML = '<div class="daily-layout"><div><h2>Daily preparation</h2><p>'+
    (today ? today.completed_at ? 'Today’s preparation is marked complete.' : 'Today’s preparation request is open. Create captions and review the photos for your posts.' : 'Daily preparation requests open at 6 a.m. Kenya time.')+
    '</p></div>'+(today && !today.completed_at ? '<button id="complete-daily">Mark preparation complete</button>' : '')+'</div>'+ 
    '<div class="schedule" aria-label="Posting timetable in Kenya time"><span>6 a.m.</span><span>9 a.m.</span><span>Noon</span><span>3 p.m.</span><span>6 p.m.</span></div><p class="muted">Kenya time · Posting window closes at 8 p.m. Preparation requests need an editor to create and review the posts.</p>';
  const button = element('complete-daily');
  if (button) button.onclick = async () => {
    button.disabled = true;
    element('status').textContent = 'Saving preparation status…';
    try {await request('post-daily-complete',{}, {date});await refresh();}
    catch (error) {element('status').textContent = error.message;button.disabled = false;}
  };
}

function metric(label, count, href) {
  return '<a class="workspace-card" href="'+href+'"><h2>'+label+'</h2><strong>'+count+'</strong><p>Open items</p></a>';
}

async function loadToday() {
  const [captions,library] = await Promise.all([allCaptions(),request('post-library')]);
  const drafts = captions.filter(item => item.result.disposition === 'draft');
  const pending = drafts.filter(item => !item.decision);
  const changes = drafts.filter(item => item.decision === 'request_changes');
  const working = changes.filter(item => item.rework?.status === 'working');
  element('metrics').innerHTML = metric('Caption wording to review',pending.length,'./?view=captions#pending')+
    metric('Changes requested',changes.length,'./?view=captions#request_changes')+
    metric('Approved caption wording',drafts.filter(item => item.decision === 'approve').length,'./?view=captions#approve');
  renderDaily(library.requests);
  element('review-list').innerHTML = pending.slice(0,5).map(item => '<li><a href="./?view=captions&amp;caption='+item.id+'"><span>'+escapeHtml(item.result.caption.split('\n')[0])+'</span><small>Caption wording awaiting review</small></a></li>').join('') || '<li><p>No caption wording is awaiting review.</p></li>';
  element('ready-list').innerHTML = library.items.filter(post => post.status === 'approved' && post.evidence_current).slice(0,5).map(post => '<li><a href="./?view=captions&amp;caption='+post.draft_id+'&amp;post='+post.id+'#caption-photo-review">'+escapeHtml(post.post_code)+'<small>'+escapeHtml(post.caption_text.split('\n')[0])+' · '+post.share_count+' confirmed shares</small></a></li>').join('') || '<li><p>No approved posts in the latest 50 pairs.</p></li>';
  element('status').textContent = working.length ? working.length+' caption rework'+(working.length === 1 ? ' is' : 's are')+' running. This page checks progress every 15 seconds.' : '';
}

async function loadRequests() {
  const data = await request('manifesto-workspace');
  const requests = data.requests || [];
  element('request-status').textContent = requests.length ? '' : 'No recent requests. Choose a manifesto commitment to start.';
  element('requests').innerHTML = requests.slice(0,8).map(job => {
    const label = {working:'Generating captions',ready:'Captions ready for review',failed:'Request needs attention'}[job.status] || job.status;
    return '<li><a href="./messaging-bank.html">'+escapeHtml(label)+'<small>'+escapeHtml(job.created_at ? new Intl.DateTimeFormat('en-KE',{dateStyle:'medium',timeStyle:'short',timeZone:'Africa/Nairobi'}).format(new Date(job.created_at)) : '')+'</small></a></li>';
  }).join('');
}

async function refresh() {
  if (loading || !localStorage.getItem(SESSION_KEY)) return;
  loading = true;
  clearTimeout(poll);
  element('status').textContent = 'Refreshing workspace…';
  try {
    if (isCreate) {await loadRequests();element('status').textContent = '';}
    else await loadToday();
  } catch (error) {element('status').textContent = error.message;}
  finally {
    loading = false;
    if (localStorage.getItem(SESSION_KEY)) poll = setTimeout(refresh,15000);
  }
}

if (!localStorage.getItem(SESSION_KEY)) element('access').hidden = false;
else {
  element('workspace').hidden = false;
  element('create').hidden = !isCreate;
  element('today').hidden = isCreate;
  element('create-caption').hidden = isCreate;
  if (isCreate) {
    document.title = 'Create · Chai O’Clock Media';
    element('title').textContent = 'Create captions';
    element('intro').textContent = 'Choose the information you want to turn into a caption.';
  }
  element('refresh').onclick = refresh;
  void refresh();
}
document.addEventListener('visibilitychange',() => {
  clearTimeout(poll);
  if (!document.hidden) void refresh();
});
