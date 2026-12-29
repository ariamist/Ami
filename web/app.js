'use strict';
const $ = id => document.getElementById(id);
const states = {WORKING:'进行中', COMPLETED:'已完成', CANCELED:'已取消', FAILED:'失败'};
const unauthorized = new Error('访问令牌无效，请重新输入。');
const mobile = matchMedia('(max-width:760px)');
const dark = matchMedia('(prefers-color-scheme:dark)');
const themes = ['跟随系统','浅色','深色'];
let theme = 0;
try { theme = Number(localStorage.getItem('ami.theme')) || 0; } catch {}
function appearance() {
  document.documentElement.classList.toggle('dark', theme === 2 || (theme === 0 && dark.matches));
  $('themeName').textContent = themes[theme];
}
dark.onchange = appearance;
$('appearance').onclick = () => {
  theme = (theme + 1) % themes.length;
  try { localStorage.setItem('ami.theme', theme); } catch {}
  appearance();
};
appearance();
document.querySelectorAll('.host').forEach(el => el.textContent = location.host);
if (!navigator.platform.includes('Mac')) document.querySelector('kbd').textContent = 'Ctrl K';

function sidebar(show) {
  document.body.classList.toggle('open', show && mobile.matches);
  document.body.classList.toggle('fold', !show && !mobile.matches);
  document.querySelector('main').inert = show && mobile.matches;
}
$('expand').onclick = () => sidebar(true);
$('collapse').onclick = $('shade').onclick = () => sidebar(false);
mobile.onchange = () => sidebar(!mobile.matches);

let token = '', rows = [], selected = '', current, generation = 0, detailVersion = 0;
let configured = false, writable = false, sending = false, composing = false, connected = false;
let refreshing, retry;
const make = (tag, text, style) => {
  const el = document.createElement(tag);
  el.textContent = text;
  if (style) el.className = style;
  return el;
};
const uuid = () => crypto.randomUUID();
async function request(path, payload) {
  const headers = {Authorization:'Bearer ' + token};
  if (payload) headers['Content-Type'] = 'application/json';
  if (path === '/rpc') headers['A2A-Version'] = '1.0';
  const res = await fetch(path, {headers, redirect:'error', signal:AbortSignal.timeout(18000),
    method:payload ? 'POST' : 'GET', body:payload ? JSON.stringify(payload) : undefined});
  if (res.status === 401) throw unauthorized;
  if (path === '/api/providers' && [400,422].includes(res.status))
    throw new Error((await res.json()).error);
  if (!res.ok) throw new Error('请求失败');
  const doc = await res.json();
  if (path === '/rpc' && (doc.error || payload.id !== doc.id)) {
    const error = new Error('任务请求失败');
    error.code = doc.error?.code;
    throw error;
  }
  return doc;
}
async function rpc(method, params) {
  return (await request('/rpc', {jsonrpc:'2.0',id:uuid(),method,params})).result;
}

function popup(show = false) {
  $('metadata').hidden = !show;
  $('more').setAttribute('aria-expanded', String(show));
}
$('more').onclick = () => popup($('metadata').hidden);
document.addEventListener('click', e => {
  if (!e.target.closest('#more,#metadata')) popup();
});

function disconnect(message = '') {
  ++generation;
  closeSettings();
  configured = false;
  $('settings').hidden = true;
  ++detailVersion;
  token = selected = '';
  rows = [];
  refreshing = retry = current = undefined;
  sending = composing = writable = connected = false;
  for (const id of ['dashboard','controls','history','logout','detail','state','more']) $(id).hidden = true;
  $('guest').hidden = $('login').hidden = false;
  $('list').replaceChildren();
  for (const id of ['prompt','id','time','state','output','notice','duration','mode']) $(id).textContent = '';
  $('filter').value = $('search').value = $('token').value = $('draft').value = '';
  $('sync').className = '';
  $('sync').textContent = '未连接';
  $('title').textContent = '连接服务';
  $('error').textContent = message;
  popup();
  if (mobile.matches) sidebar(false);
  $('token').focus();
}

function offline(error) {
  if (error === unauthorized) return disconnect(error.message);
  if (!connected) return disconnect('无法连接服务，请稍后重试。');
  $('sync').textContent = '连接中断，正在重试';
  $('sync').className = 'off';
  $('notice').textContent = '连接中断，正在重试。';
}

function renderList() {
  const needle = $('search').value.trim().toLowerCase();
  const filter = $('filter').value;
  $('filterName').textContent = states[filter] || '最近任务';
  $('filter').parentElement.classList.toggle('active', !!filter);
  const filtered = rows.filter(t => (!filter || t.state === filter)
    && (t.prompt.toLowerCase().includes(needle) || t.id.includes(needle)));
  const buttons = filtered.map(t => {
    const btn = document.createElement('button');
    btn.setAttribute('aria-pressed', selected === t.id);
    const time = new Date(t.created);
    const stamp = time.toDateString() === new Date().toDateString()
      ? time.toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit',hour12:false})
      : time.toLocaleDateString('zh-CN', {month:'numeric',day:'numeric'});
    btn.title = states[t.state] + ' · ' + t.prompt;
    btn.append(make('span', t.prompt, 'summary'),
      make('span', t.state === 'COMPLETED' ? stamp : states[t.state], 'stamp ' + t.state));
    btn.onclick = () => choose(t.id);
    return btn;
  });
  $('list').replaceChildren(...buttons);
  if (!buttons.length) $('list').append(make('p', rows.length ? '没有匹配的任务' : '暂无任务'));
}

function choose(id) {
  selected = id;
  composing = !id;
  popup();
  if (mobile.matches) sidebar(false);
  renderList();
  details();
  if (!id && configured) $('draft').focus();
}

function placeholder(title, info) {
  $('detail').hidden = $('more').hidden = $('state').hidden = true;
  $('empty').hidden = false;
  $('welcome').textContent = title;
  $('guidance').textContent = info;
  $('title').textContent = writable ? '新建任务' : '任务记录';
}

async function details() {
  const id = selected;
  const row = rows.find(t => t.id === id);
  if (row && current?.id === id && current.state === row.state) return;
  const version = ++detailVersion;
  if (current?.id !== id) {
    current = undefined;
    $('stream').scrollTop = 0;
    if (id) placeholder('正在读取任务…','');
  }
  if (!id) {
    if (writable && !configured) placeholder('为 Ami 选择模型','配置完成后，即可从网页或 Ariamist 委派任务。');
    else if (writable) placeholder('今天想做些什么？','每个任务独立执行，不会携带之前的对话。');
    else placeholder('等待任务','在 Ariamist 中委派任务后，进度和结果会显示在这里。');
    return;
  }
  try {
    const t = await request('/api/tasks/' + encodeURIComponent(id));
    if (version !== detailVersion) return;
    current = t;
    $('title').textContent = t.prompt.trim().split('\n')[0];
    $('state').textContent = states[t.state];
    $('state').className = t.state;
    $('id').textContent = t.id;
    $('time').textContent = new Date(t.created).toLocaleString('zh-CN',{hour12:false});
    $('prompt').textContent = t.prompt;
    $('output').textContent = t.output || (t.state === 'WORKING' ? '正在执行任务…' : '任务已取消。');
    $('output').className = ['FAILED','WORKING'].includes(t.state) ? t.state : '';
    $('duration').textContent = t.state === 'WORKING' ? '' :
      states[t.state] + ' · ' + ((Date.parse(t.updated)-Date.parse(t.created))/1000).toFixed(1) + ' 秒';
    $('stop').hidden = !writable || t.state !== 'WORKING';
    $('copyResult').hidden = !t.output;
    $('empty').hidden = true;
    $('detail').hidden = $('state').hidden = $('more').hidden = false;
  } catch (error) {
    if (version === detailVersion) offline(error);
  }
}

async function refresh(force = false) {
  if (!token || (refreshing && !force)) return;
  const round = refreshing = {};
  try {
    const data = await request('/api/tasks');
    if (refreshing !== round) return;
    const first = !connected;
    const ready = configured;
    configured = data.configured;
    $('settings').hidden = !data.canConfigure;
    $('setup').hidden = !data.canSubmit || configured;
    $('setupButton').hidden = !data.canConfigure;
    $('awaitAdmin').hidden = data.canConfigure;
    $('composer').hidden = !data.canSubmit || !configured;
    $('mode').disabled = !data.canConfigure;
    $('mode').textContent = data.demo ? 'Ami · 回显演示' : data.model;
    if (first || ready !== configured) adjust();
    if (first) {
      connected = true;
      writable = data.canSubmit;
      $('login').hidden = $('guest').hidden = true;
      for (const id of ['dashboard','controls','history','logout']) $(id).hidden = false;
      $('new').hidden = !writable;
      $('readonly').hidden = writable;
      if (data.canConfigure && !configured) openSettings();
      else if (writable && configured && !mobile.matches) $('draft').focus();
    }
    if ($('sync').className === 'off') $('notice').textContent = '';
    $('sync').textContent = writable ? '已连接' : '已连接 · 只读';
    $('sync').className = 'connected';
    if (!rows.length || JSON.stringify(rows) !== JSON.stringify(data.tasks)) {
      rows = data.tasks;
      if (!selected && !composing) selected = rows[0]?.id || '';
      renderList();
    }
    await details();
  } catch (error) {
    if (refreshing === round) offline(error);
  } finally {
    if (refreshing === round) refreshing = undefined;
  }
}

function adjust() {
  const draft = $('draft');
  draft.style.height = 'auto';
  draft.style.height = Math.max(40, Math.min(110,draft.scrollHeight)) + 'px';
  $('send').disabled = sending || !draft.value.trim();
}
$('draft').oninput = adjust;
$('draft').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
};
$('composer').onsubmit = async e => {
  e.preventDefault();
  const draft = $('draft'), text = draft.value.trim(), version = generation;
  if (!writable || !configured || sending || !text) return;
  // Reuse the message ID when a submit may have succeeded before transport failure.
  if (retry?.text !== text) retry = {text, id:uuid()};
  const params = {message:{messageId:retry.id,role:'ROLE_USER',parts:[{text}]},
                  configuration:{returnImmediately:true}};
  if (new TextEncoder().encode(JSON.stringify(params)).length > 65300) {
    $('notice').textContent = '任务内容过长，请拆分后再试。';
    return;
  }
  sending = true;
  adjust();
  $('notice').textContent = '';
  try {
    const {task} = await rpc('SendMessage', params);
    if (version !== generation) return;
    if (draft.value.trim() === text) draft.value = '';
    retry = undefined;
    $('search').value = $('filter').value = '';
    selected = task.id;
    composing = false;
    popup();
    await refresh(true);
    $('list').scrollTop = 0;
  } catch (error) {
    if (version !== generation) return;
    if (error === unauthorized) return disconnect(error.message);
    $('notice').textContent = error.code === -32010 ? '请先配置模型供应商。' : error.code === -32000 ? '并发任务已满，请稍后重试。' :
      '提交未确认，请先核对任务列表。重发相同内容会沿用原请求编号。';
  } finally {
    if (version === generation) { sending = false; adjust(); }
  }
};
$('stop').onclick = async () => {
  const version = generation;
  $('stop').disabled = true;
  try { await rpc('CancelTask', {id:selected}); }
  catch (error) {
    if (version !== generation) return;
    if (error === unauthorized) return disconnect(error.message);
    if (error.code !== -32002) $('notice').textContent = '取消未确认，请刷新任务状态。';
  } finally {
    $('stop').disabled = false;
    if (version === generation) refresh(true);
  }
};
$('connect').onsubmit = e => {
  e.preventDefault();
  if (refreshing) return;
  token = $('token').value.trim();
  $('token').value = '';
  $('error').textContent = token ? '连接中…' : '请输入访问令牌。';
  refresh();
};
$('logout').onclick = () => disconnect();
$('refresh').onclick = () => refresh(true);
$('filter').onchange = $('search').oninput = renderList;
$('new').onclick = () => choose('');
for (const [button, source] of [['copy','id'],['copyResult','output']]) {
  $(button).onclick = async () => {
    const use = $(button).querySelector('use');
    try {
      await navigator.clipboard.writeText($(source).textContent);
      use.setAttribute('href','#tick');
      setTimeout(() => use.setAttribute('href','#duplicate'),1200);
    } catch { $('notice').textContent = '无法访问剪贴板，请手动复制。'; }
  };
}
document.addEventListener('keydown', e => {
  if ($('providers').open) return;
  if (e.key === 'Escape') {
    popup();
    if (mobile.matches) sidebar(false);
  }
  if (!(e.ctrlKey || e.metaKey)) return;
  const key = e.key.toLowerCase();
  if (key === 'b' || (connected && key === 'k')) {
    e.preventDefault();
    sidebar(key === 'k' || !$('sidebar').getClientRects().length ||
      (mobile.matches && !document.body.classList.contains('open')));
    if (key === 'k') $('search').focus();
  }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
setInterval(() => { if (connected && !document.hidden) refresh(); }, 3000);
