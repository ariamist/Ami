'use strict';
const root = document.documentElement;
const theme = document.querySelector('#theme');
const system = matchMedia('(prefers-color-scheme: dark)');
const language = document.querySelector('#language');
const automatic = document.querySelector('#automatic');
function updateLinks() {
  language.href = './' + language.getAttribute('hreflang').split('-')[0] + '.html' + location.search + location.hash;
  automatic.href = './' + location.search + location.hash;
}
updateLinks();
window.addEventListener('hashchange', updateLinks);
language.onclick = () => {
  try { localStorage.setItem('ami.site.language', language.hreflang.split('-')[0]); } catch {}
};
automatic.onclick = () => {
  try { localStorage.removeItem('ami.site.language'); } catch {}
  // When the root URL is unchanged the browser would only scroll to the fragment.
  if (automatic.href === location.href) location.reload();
};

let preference;
try { preference = localStorage.getItem('ami.site.theme'); } catch {}
if (!['dark', 'light'].includes(preference)) preference = 'system';
theme.value = preference;
const buttons = document.querySelectorAll('[data-preview]');
let view = 'tasks';
function preview(next) {
  view = next;
  buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.preview === view)));
  const path = './' + view + (root.classList.contains('dark') ? '-dark' : '-light') + '.png';
  const content = document.querySelector('[data-preview="' + view + '"]').dataset;
  document.querySelector('#caption').textContent = content.caption;
  document.querySelector('#screen').href = path;
  const shot = document.querySelector('#shot');
  shot.alt = content.alt;
  shot.src = path;
}
buttons.forEach(b => b.onclick = () => preview(b.dataset.preview));
function appearance() {
  const dark = preference === 'system' ? system.matches : preference === 'dark';
  root.classList.toggle('dark', dark);
  theme.parentElement.querySelector('use').setAttribute('href', '#' + preference);
  document.querySelector('meta[name=theme-color]').content = dark ? '#0c1423' : '#f7fbff';
  preview(view);
}
theme.onchange = () => {
  preference = theme.value;
  try { localStorage.setItem('ami.site.theme', preference); } catch {}
  appearance();
};
system.onchange = appearance;
appearance();

const menu = document.querySelector('#menu');
const nav = document.querySelector('#navigation');
function expand(show) {
  menu.setAttribute('aria-expanded', String(show));
  nav.classList.toggle('show', show);
}
menu.onclick = () => expand(!nav.classList.contains('show'));
document.addEventListener('click', e => { if (!menu.contains(e.target)) expand(false); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && nav.classList.contains('show')) { expand(false); menu.focus(); }
});

const status = document.querySelector('#copied');
let timer;
document.querySelectorAll('.command').forEach(box => {
  const button = document.createElement('button');
  button.setAttribute('aria-label',status.dataset.label);
  button.innerHTML = '<svg aria-hidden="true"><use href="#copy"/></svg>';
  button.onclick = async () => {
    const code = box.querySelector('code');
    try {
      await navigator.clipboard.writeText(code.textContent);
      status.textContent = status.dataset.success;
      button.querySelector('use').setAttribute('href','#tick');
      setTimeout(() => button.querySelector('use').setAttribute('href','#copy'), 1800);
    } catch {
      window.getSelection().selectAllChildren(code);
      status.textContent = status.dataset.error;
    }
    clearTimeout(timer);
    timer = setTimeout(() => status.textContent = '', 2200);
  };
  box.append(button);
});
