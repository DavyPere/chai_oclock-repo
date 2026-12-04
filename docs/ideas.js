const ideaApi = 'https://jrdtelveihwusdtpgnks.supabase.co/functions/v1/review-dashboard-api';
const ideaSessionKey = 'chai_oclock_review_session_v3';
const ideaElement = id => document.getElementById(id);
let ideaItems = [];
let editingIdea = null;
let ideaRequestId = crypto.randomUUID();
let ideaOffset = 0;

async function ideaRequest(action, body, query = {}) {
  const headers = {'x-chai-dashboard-session': localStorage.getItem(ideaSessionKey) || ''};
  const options = {headers, cache: 'no-store'};
  if (body) {
    options.method = 'POST';
    headers['content-type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(ideaApi + '?' + new URLSearchParams({action, ...query}), options);
  const data = await response.json();
  if (response.status === 401) {
    localStorage.removeItem(ideaSessionKey);
    ideaElement('ideas-workspace').hidden = true;
    ideaElement('access').hidden = false;
    throw Error('Reviewer access has expired. Open Caption Studio to reconnect.');
  }
  if (!response.ok) throw Error(data.error || 'Could not save your idea. Try again.');
  return data;
}

async function ideaProgress(button, status, operation) {
  button.disabled = true;
  status.textContent = 'Saving…';
  try { await operation(); }
  catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; }
}

function resetIdeaForm() {
  ideaElement('idea-form').reset();
  editingIdea = null;
  ideaRequestId = crypto.randomUUID();
  ideaElement('form-heading').textContent = 'New idea';
  ideaElement('idea-save').textContent = 'Save idea';
  ideaElement('idea-cancel').hidden = true;
}

function renderIdeas() {
  const list = ideaElement('idea-list');
  list.replaceChildren();
  const selected = ideaElement('idea-filter').value;
  const matches = ideaItems.filter(idea => selected === 'all' || idea.status === selected);
  for (const idea of matches) {
    const card = document.createElement('article');
    card.className = 'panel idea-card';
    const title = document.createElement('h2');
    title.className = 'idea-title';
    title.textContent = idea.title;
    const notes = document.createElement('p');
    notes.className = 'idea-notes';
    notes.textContent = idea.notes;
    const metadata = document.createElement('p');
    metadata.className = 'muted';
    metadata.textContent = ({new: 'To make', used: 'Made into a caption', archived: 'Archived'})[idea.status] + ' · ' + new Intl.DateTimeFormat('en-KE', {dateStyle: 'medium', timeZone: 'Africa/Nairobi'}).format(new Date(idea.created_at));
    const controls = document.createElement('div');
    controls.className = 'idea-controls';
    const feedback = document.createElement('p');
    feedback.setAttribute('role', 'status');
    const edit = document.createElement('button');
    edit.textContent = 'Edit idea';
    edit.onclick = () => {
      editingIdea = idea;
      ideaElement('idea-title').value = idea.title;
      ideaElement('idea-notes').value = idea.notes;
      ideaElement('form-heading').textContent = 'Edit idea';
      ideaElement('idea-save').textContent = 'Save changes';
      ideaElement('idea-cancel').hidden = false;
      ideaElement('form-status').textContent = '';
      ideaElement('idea-form').scrollIntoView({block: 'start'});
      ideaElement('idea-title').focus({preventScroll: true});
    };
    controls.append(edit);
    const transitions = idea.status === 'new' ? [['used', 'Mark as made'], ['archived', 'Archive']] : [['new', 'Return to ideas']];
    for (const [status, label] of transitions) {
      const button = document.createElement('button');
      button.textContent = label;
      button.onclick = () => ideaProgress(button, feedback, async () => {
        await ideaRequest('idea-update', {...idea, status});
        await loadIdeas();
      });
      controls.append(button);
    }
    card.append(title, notes, metadata, controls, feedback);
    list.append(card);
  }
  ideaElement('idea-status').textContent = matches.length ? matches.length + ' saved idea' + (matches.length === 1 ? '' : 's') + ' shown.' : 'No ideas in this view.';
}

async function loadIdeas(append = false) {
  const data = await ideaRequest('idea-list', undefined, {offset: String(append ? ideaOffset : 0)});
  ideaItems = append ? [...ideaItems, ...data.items] : data.items;
  ideaOffset = ideaItems.length;
  ideaElement('idea-more').hidden = !data.has_more;
  renderIdeas();
}

ideaElement('idea-form').onsubmit = event => {
  event.preventDefault();
  const title = ideaElement('idea-title').value.trim();
  if (!title) { ideaElement('form-status').textContent = 'Enter a topic for your idea.'; return; }
  void ideaProgress(ideaElement('idea-save'), ideaElement('form-status'), async () => {
    await ideaRequest(editingIdea ? 'idea-update' : 'idea-create', {
      id: editingIdea?.id || ideaRequestId,
      title,
      notes: ideaElement('idea-notes').value.trim(),
      status: editingIdea?.status || 'new',
      updated_at: editingIdea?.updated_at,
    });
    resetIdeaForm();
    await loadIdeas();
    ideaElement('form-status').textContent = 'Idea saved.';
  });
};
ideaElement('idea-cancel').onclick = resetIdeaForm;
ideaElement('idea-filter').onchange = renderIdeas;
ideaElement('idea-refresh').onclick = () => ideaProgress(ideaElement('idea-refresh'), ideaElement('idea-status'), () => loadIdeas());
ideaElement('idea-more').onclick = () => ideaProgress(ideaElement('idea-more'), ideaElement('idea-status'), () => loadIdeas(true));
if (localStorage.getItem(ideaSessionKey)) {
  ideaElement('ideas-workspace').hidden = false;
  loadIdeas().catch(error => { ideaElement('idea-status').textContent = error.message; });
} else {
  ideaElement('access').hidden = false;
}
