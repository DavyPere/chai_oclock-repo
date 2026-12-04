let manifestoOptions = [];
let manifestoRequests = [];
let manifestoDrafts = [];
let manifestoOffset = 0;
let manifestoRequestId = crypto.randomUUID();
let manifestoPoll;
let manifestoLoading = false;
let commitmentRequestId = crypto.randomUUID();
const manifestoElement = id => document.getElementById(id);

async function manifestoApi(action, body, query = {}) {
  const headers = {'x-chai-dashboard-session': sessionToken() || ''};
  const options = {headers, cache: 'no-store'};
  if (body) {
    headers['content-type'] = 'application/json';
    options.method = 'POST';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(API + '?' + new URLSearchParams({action, ...query}), options);
  const data = await response.json();
  if (response.status === 401) {
    localStorage.removeItem(STORAGE_KEY);
    manifestoElement('app').classList.add('hidden');
    manifestoElement('loginGate').classList.remove('hidden');
    throw Error('Reviewer access expired. Open Caption Studio to reconnect.');
  }
  if (!response.ok) throw Error(data.error || 'Unable to load manifesto captions. Refresh to try again.');
  return data;
}

function selectedCommitment() {
  return manifestoOptions.find(option => option.manifesto_id === manifestoElement('manifesto-topic').value && option.message_id === manifestoElement('manifesto-commitment').value);
}

function showCommitment() {
  const selected = selectedCommitment();
  const preview = manifestoElement('manifesto-source');
  preview.replaceChildren();
  if (!selected) return;
  const text = document.createElement('p');
  text.textContent = selected.exact_text;
  const source = document.createElement('p');
  source.className = 'hint';
  source.textContent = selected.manifesto_source + ' · ' + selected.manifesto_pair_key + ' · ' + selected.manifesto_status;
  preview.append(text, source);
}

function populateCommitments(preferred) {
  const select = manifestoElement('manifesto-commitment');
  const previous = preferred || select.value;
  select.replaceChildren();
  for (const item of manifestoOptions.filter(option => option.manifesto_id === manifestoElement('manifesto-topic').value)) {
    const option = document.createElement('option');
    option.value = item.message_id;
    option.textContent = item.language_code.toUpperCase() + ' · ' + item.exact_text;
    select.append(option);
  }
  if ([...select.options].some(option => option.value === previous)) select.value = previous;
  showCommitment();
}

function populateManifestoTopics() {
  const select = manifestoElement('manifesto-topic');
  const previous = select.value;
  select.replaceChildren();
  const topics = [...new Map(manifestoOptions.map(option => [option.manifesto_id, option])).values()];
  for (const pillar of [...new Set(topics.map(topic => topic.pillar))]) {
    const group = document.createElement('optgroup');
    group.label = pillar;
    for (const topic of topics.filter(item => item.pillar === pillar)) {
      const option = document.createElement('option');
      option.value = topic.manifesto_id;
      option.textContent = topic.promise_text;
      group.append(option);
    }
    select.append(group);
  }
  if (topics.some(topic => topic.manifesto_id === previous)) select.value = previous;
  populateCommitments();
}

function requestStatus(job) {
  if (job.status === 'ready') return job.draft_ids.length + ' caption' + (job.draft_ids.length === 1 ? '' : 's') + ' created for review.';
  if (job.status === 'working') return 'Creating captions… ' + job.draft_ids.length + ' of ' + job.variant_count + ' saved.';
  const errors = {
    quota_reached: 'Gemini’s free-tier limit was reached. You can retry the remaining captions later.',
    provider_unavailable: 'Gemini is unavailable. Try again later.',
    commitment_changed: 'The source or commitment changed. Refresh and create a new request.',
    duplicate_caption: 'The next caption repeated an earlier draft. Retry to request another version.',
    interrupted: 'The request was interrupted. Retry to continue.',
    generation_failed: 'Generation could not finish. Retry to continue.',
  };
  return job.draft_ids.length + ' of ' + job.variant_count + ' saved. ' + (errors[job.error_code] || errors.generation_failed);
}

function renderManifestoResults() {
  const results = manifestoElement('manifesto-results');
  results.replaceChildren();
  manifestoElement('manifesto-list-status').textContent = manifestoRequests.length ? '' : 'Choose a point above to create your first captions.';
  const working = manifestoRequests.some(job => job.status === 'working');
  manifestoElement('manifesto-generate').disabled = working || !manifestoOptions.length;
  for (const job of manifestoRequests) {
    const card = document.createElement('article');
    card.className = 'panel manifesto-results-card';
    const heading = document.createElement('h2');
    heading.textContent = job.snapshot.promise_text;
    const context = document.createElement('p');
    context.className = 'hint';
    context.textContent = job.snapshot.exact_text + ' · ' + job.snapshot.language_code.toUpperCase();
    const status = document.createElement('p');
    status.className = 'manifesto-progress';
    status.setAttribute('role', 'status');
    status.textContent = requestStatus(job);
    if (job.status === 'working') {
      const spinner = document.createElement('span');
      spinner.className = 'manifesto-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      status.prepend(spinner);
    }
    card.append(heading, context, status);
    for (const id of job.draft_ids) {
      const draft = manifestoDrafts.find(item => item.id === id);
      if (!draft) {
        const removed = document.createElement('p');
        removed.className = 'hint';
        removed.textContent = 'This draft has been removed from the caption library.';
        card.append(removed);
        continue;
      }
      const caption = document.createElement('p');
      caption.className = 'textBlock manifesto-caption';
      caption.textContent = draft.result.caption || draft.result.uncertainties.join(' ');
      const actions = document.createElement('div');
      actions.className = 'actions';
      const review = document.createElement('a');
      review.href = './?view=captions&caption=' + id;
      review.textContent = 'Review caption';
      actions.append(review);
      if (draft.result.disposition === 'draft' && !['reject', 'request_changes'].includes(draft.decision)) {
        const photo = document.createElement('a');
        photo.href = './?view=captions&caption=' + id + '&attach=1#caption-photo-review';
        photo.textContent = 'Attach picture';
        actions.append(photo);
      }
      card.append(caption, actions);
    }
    const stale = Date.now() - Date.parse(job.updated_at) > 180000;
    if ((job.status === 'failed' && job.error_code !== 'commitment_changed') || (job.status === 'working' && stale)) {
      const retry = document.createElement('button');
      retry.className = 'secondary';
      retry.textContent = 'Retry remaining captions';
      retry.onclick = async () => {
        retry.disabled = true;
        try {
          await manifestoApi('manifesto-retry', {id: job.id, manifesto_id: job.manifesto_id, message_id: job.message_id, revision: job.revision, count: job.variant_count});
          await loadManifestoWorkspace();
        } catch (error) { status.textContent = error.message; retry.disabled = false; }
      };
      card.append(retry);
    }
    results.append(card);
  }
}

async function loadManifestoWorkspace(append = false) {
  if (manifestoLoading) return;
  manifestoLoading = true;
  clearTimeout(manifestoPoll);
  try {
    const data = await manifestoApi('manifesto-workspace', undefined, {offset: String(append ? manifestoOffset : 0)});
    manifestoOptions = data.options;
    manifestoRequests = append ? [...manifestoRequests, ...data.requests] : data.requests;
    manifestoDrafts = append ? [...manifestoDrafts, ...data.drafts] : data.drafts;
    manifestoOffset = manifestoRequests.length;
    manifestoElement('manifesto-more').classList.toggle('hidden', !data.has_more);
    populateManifestoTopics();
    renderManifestoResults();
    if (manifestoRequests.some(job => job.status === 'working')) manifestoPoll = setTimeout(() => loadManifestoWorkspace(), 5000);
  } catch (error) {
    manifestoElement('manifesto-list-status').textContent = error.message;
    if (sessionToken() && manifestoRequests.some(job => job.status === 'working')) manifestoPoll = setTimeout(() => loadManifestoWorkspace(), 10000);
  } finally { manifestoLoading = false; }
}

manifestoElement('manifesto-topic').onchange = () => { manifestoRequestId = crypto.randomUUID(); populateCommitments(); };
manifestoElement('manifesto-commitment').onchange = () => { manifestoRequestId = crypto.randomUUID(); showCommitment(); };
manifestoElement('manifesto-count').onchange = () => { manifestoRequestId = crypto.randomUUID(); };
manifestoElement('manifesto-refresh').onclick = () => loadManifestoWorkspace();
manifestoElement('manifesto-more').onclick = () => loadManifestoWorkspace(true);
manifestoElement('commitment-form').onsubmit = async event => {
  event.preventDefault();
  const topic = manifestoElement('manifesto-topic').value;
  const text = manifestoElement('commitment-text').value.trim();
  const status = manifestoElement('commitment-status');
  const button = manifestoElement('commitment-save');
  if (!topic || !text) { status.textContent = 'Choose a point and enter your commitment.'; return; }
  button.disabled = true;
  status.textContent = 'Saving commitment…';
  try {
    await manifestoApi('manifesto-commitment', {id: commitmentRequestId, manifesto_id: topic, text, language: manifestoElement('commitment-language').value});
    commitmentRequestId = crypto.randomUUID();
    manifestoElement('commitment-text').value = '';
    status.textContent = 'Saved as a draft. Open Saved wording, send the commitment to review, then approve its exact wording. It will then appear in the commitment selector.';
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
};
manifestoElement('manifestoTab').addEventListener('click', () => loadManifestoWorkspace());
manifestoElement('bankList').addEventListener('click', event => {
  const button = event.target.closest('[data-manifesto-message]');
  if (!button) return;
  const option = manifestoOptions.find(item => item.message_id === button.dataset.manifestoMessage);
  if (!option) { alert('This wording needs a linked manifesto point before it can generate captions.'); return; }
  switchTab('manifesto');
  manifestoElement('manifesto-topic').value = option.manifesto_id;
  populateCommitments(option.message_id);
  manifestoRequestId = crypto.randomUUID();
  manifestoElement('manifesto-form').scrollIntoView({block: 'start'});
});
manifestoElement('manifesto-form').onsubmit = async event => {
  event.preventDefault();
  const option = selectedCommitment();
  if (!option) return;
  const button = manifestoElement('manifesto-generate');
  const progress = manifestoElement('manifesto-progress');
  button.disabled = true;
  progress.className = 'manifesto-progress';
  progress.textContent = 'Starting caption generation…';
  const spinner = document.createElement('span');
  spinner.className = 'manifesto-spinner';
  spinner.setAttribute('aria-hidden', 'true');
  progress.prepend(spinner);
  try {
    await manifestoApi('manifesto-generate', {id: manifestoRequestId, manifesto_id: option.manifesto_id, message_id: option.message_id, revision: option.revision, count: Number(manifestoElement('manifesto-count').value)});
    manifestoRequestId = crypto.randomUUID();
    progress.textContent = 'Your request is running. Captions appear below as each is saved.';
    await loadManifestoWorkspace();
  } catch (error) { progress.textContent = error.message; button.disabled = false; }
};
if (sessionToken()) void loadManifestoWorkspace();
