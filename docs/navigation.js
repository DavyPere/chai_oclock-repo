(() => {
  const navigation = document.querySelector('.workspace-navigation');
  if (!navigation) return;
  const back = navigation.querySelector('[data-workspace-back]');

  function updateBackLink() {
    const params = new URLSearchParams(location.search);
    const isIndex = location.pathname.endsWith('/') || location.pathname.endsWith('/index.html');
    let href = './?view=captions';
    let label = 'Back to captions';
    if (location.pathname.endsWith('/posts.html') && (params.has('post') || params.has('draft'))) {
      href = './posts.html';
      label = 'Back to posts';
    } else if (isIndex && params.get('view') === 'captions') {
      if (params.has('caption')) {
        const library = new URLSearchParams({view: 'captions'});
        if (params.has('q')) library.set('q', params.get('q'));
        href = './?' + library + location.hash;
        label = 'Back to caption library';
      } else if (location.hash && location.hash !== '#all') {
        href = './?view=captions';
        label = 'Back to overview';
      } else {
        href = './';
        label = 'Back to home';
      }
    }
    back.href = href;
    back.replaceChildren();
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '←';
    back.append(arrow, document.createTextNode(label));
  }

  updateBackLink();
  addEventListener('hashchange', updateBackLink);
  addEventListener('pageshow', updateBackLink);
})();
