// Sets the chosen look before the page is drawn, so there is no flash of the wrong colours.
(() => {
  let look = {};
  try { look = JSON.parse(localStorage.getItem('noxa-look2')) || {}; } catch {}
  const d = document.documentElement;
  d.dataset.theme = look.theme || 'light';
  d.dataset.accent = look.accent || 'blue';
  d.dataset.font = look.font || 'standard';
  d.dataset.wall = look.wall || 'plain';
  d.style.setProperty('--chat-size', `${look.size || 14}px`);
})();
