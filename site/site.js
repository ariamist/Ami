'use strict';
const root = document.documentElement;
const theme = document.querySelector('#theme');
const system = matchMedia('(prefers-color-scheme: dark)');
let preference;
try { preference = localStorage.getItem('ami.site.theme'); } catch {}
const previews = {
  tasks: ['任务记录', '搜索历史记录，查看任务进度，或直接发起一项新任务。'],
  models: ['模型配置', '选好供应商后，获取模型列表、测试连接并启用模型。'],
  viewer: ['只读查看', '用只读令牌登录，查看任务和回复。只有服务令牌或管理令牌可以委派任务。']
};
const buttons = document.querySelectorAll('[data-preview]');
let view = 'tasks';
function preview(next) {
  view = next;
  buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.preview === view)));
  const path = './' + view + (root.classList.contains('dark') ? '-dark' : '-light') + '.png';
  document.querySelector('#caption').textContent = previews[view][1];
  document.querySelector('#screen').href = path;
  const shot = document.querySelector('#shot');
  shot.alt = 'Ami 工作台中的' + previews[view][0] + '示例';
  shot.src = path;
}
buttons.forEach(b => b.onclick = () => preview(b.dataset.preview));
function appearance() {
  const dark = preference ? preference === 'dark' : system.matches;
  root.classList.toggle('dark', dark);
  theme.querySelector('use').setAttribute('href', dark ? '#sun' : '#moon');
  theme.setAttribute('aria-label', dark ? '切换浅色模式' : '切换深色模式');
  document.querySelector('meta[name=theme-color]').content = dark ? '#0c1423' : '#f7fbff';
  preview(view);
}
theme.onclick = () => {
  preference = root.classList.contains('dark') ? 'light' : 'dark';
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

let timer;
document.querySelectorAll('.command').forEach(box => {
  const button = document.createElement('button');
  button.setAttribute('aria-label','复制命令');
  button.innerHTML = '<svg aria-hidden="true"><use href="#copy"/></svg>';
  button.onclick = async () => {
    const code = box.querySelector('code');
    const status = document.querySelector('#copied');
    try {
      await navigator.clipboard.writeText(code.textContent);
      status.textContent = '命令已复制';
      button.querySelector('use').setAttribute('href','#tick');
      setTimeout(() => button.querySelector('use').setAttribute('href','#copy'), 1800);
    } catch {
      window.getSelection().selectAllChildren(code);
      status.textContent = '已选中命令，请手动复制';
    }
    clearTimeout(timer);
    timer = setTimeout(() => status.textContent = '', 2200);
  };
  box.append(button);
});
