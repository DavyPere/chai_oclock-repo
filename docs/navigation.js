(() => {
  const navigation = document.querySelector('.workspace-navigation');
  if (!navigation) return;
  const params = new URLSearchParams(location.search);
  const path = location.pathname;
  const isIndex = path.endsWith('/') || path.endsWith('/index.html');
  const section = params.get('section') || 'today';
  let active = 'library';
  if (path.endsWith('/workspace.html')) active = section === 'create' ? 'create' : 'today';
  if (path.endsWith('/messaging-bank.html') || path.endsWith('/ideas.html') || path.endsWith('/field-reports.html')) active = 'create';
  if (params.get('view') === 'settings') active = 'settings';
  if (path.endsWith('/posts.html') && params.get('view') === 'sharing') active = 'sharing';
  if (params.has('queue')) active = 'advanced';
  document.body.classList.add('unified-workspace');
  navigation.className = 'workspace-navigation workspace-shell';
  navigation.setAttribute('aria-label', 'Chai O’Clock workspace');
  navigation.innerHTML = '<a class="workspace-brand" href="./workspace.html" aria-label="Chai O’Clock Today"><span class="chai-logo"><img src="./assets/chai-oclock-media.webp" alt="Chai O’Clock Media"></span></a><div class="workspace-main-links"></div><button class="workspace-logout" type="button">Log out</button>';
  const items = [
    ['today','Today','./workspace.html'],
    ['create','Create','./workspace.html?section=create'],
    ['library','Content library','./?view=captions'],
    ['sharing','Sharing history','./posts.html?view=sharing'],
    ['settings','Settings','./?view=settings'],
  ];
  const links = navigation.querySelector('.workspace-main-links');
  for (const [key,label,href] of items) {
    const link = document.createElement('a');
    link.href = href; link.textContent = label;
    if (key === active) link.setAttribute('aria-current','page');
    links.append(link);
  }
  const logout = navigation.querySelector('button');
  logout.hidden = !localStorage.getItem('chai_oclock_review_session_v3');
  logout.onclick = async () => {
    logout.disabled = true;
    try {
      await fetch('https://jrdtelveihwusdtpgnks.supabase.co/functions/v1/review-dashboard-api?action=logout', {
        method:'POST', headers:{'x-chai-dashboard-session':localStorage.getItem('chai_oclock_review_session_v3') || ''},
      });
    } finally {
      localStorage.removeItem('chai_oclock_review_session_v3');
      location.assign('./');
    }
  };
  const local = document.createElement('nav');
  local.className = 'workspace-context';
  local.setAttribute('aria-label','Current section');
  let tabs = [];
  if (active === 'library') tabs = [['Captions','./?view=captions'],['Caption and photo pairs','./posts.html']];
  if (active === 'create') tabs = [['Choose a starting point','./workspace.html?section=create'],['Manifesto captions','./messaging-bank.html'],['Caption ideas','./ideas.html'],['Field reports','./field-reports.html']];
  for (const [label,href] of tabs) {
    const link = document.createElement('a');link.href=href;link.textContent=label;
    const target = new URL(href,location.href);
    if (target.pathname === path && target.search === location.search) link.setAttribute('aria-current','page');
    local.append(link);
  }
  if (tabs.length) navigation.after(local);
  if (active !== 'today') {
    const back = document.createElement('a');
    back.className = 'workspace-back';
    back.href = params.has('caption') ? './?view=captions' : active === 'create' && !path.endsWith('/workspace.html') ? './workspace.html?section=create' : './workspace.html';
    back.textContent = params.has('caption') ? 'Back to content library' : active === 'create' && !path.endsWith('/workspace.html') ? 'Back to Create' : 'Back to Today';
    navigation.after(back);
  }
})();
