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

let token = '', rows = [], selected = '', turns = [], selectionVersion = 0, generation = 0, detailVersion = 0;
let configured = false, writable = false, sending = false, connected = false;
let refreshing, retry;
const drafts = new Map();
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
  closePicker();
  choices.clear();
  models = undefined;
  $('mode').title = '';
  configured = false;
  $('settings').hidden = true;
  ++detailVersion;
  token = selected = '';
  rows = [];
  refreshing = retry = undefined;
  drafts.clear();
  turns = [];
  $('turns').replaceChildren();
  sending = writable = connected = false;
  for (const id of ['dashboard','controls','history','logout','detail','state','more']) $(id).hidden = true;
  $('guest').hidden = $('login').hidden = false;
  $('list').replaceChildren();
  for (const id of ['id','time','state','notice','modelName']) $(id).textContent = '';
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
  $('filterName').textContent = states[filter] || '最近会话';
  $('filter').parentElement.classList.toggle('active', !!filter);
  const filtered = rows.filter(t => (!filter || t.state === filter)
    && (t.prompt.toLowerCase().includes(needle) || t.contextId.includes(needle) || t.id.includes(needle)));
  const buttons = filtered.map(t => {
    const btn = document.createElement('button');
    btn.setAttribute('aria-pressed', selected === t.contextId);
    const time = new Date(t.created);
    const stamp = time.toDateString() === new Date().toDateString()
      ? time.toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit',hour12:false})
      : time.toLocaleDateString('zh-CN', {month:'numeric',day:'numeric'});
    btn.title = states[t.state] + ' · ' + t.prompt;
    btn.append(make('span', t.prompt, 'summary'),
      make('span', t.state === 'COMPLETED' ? stamp : states[t.state], 'stamp ' + t.state));
    btn.onclick = () => choose(t.contextId);
    return btn;
  });
  $('list').replaceChildren(...buttons);
  if (!buttons.length) $('list').append(make('p', rows.length ? '没有匹配的会话' : '暂无会话'));
}

function choose(id) {
  closePicker();
  if (id !== selected || !id) {
    ++selectionVersion;
    if (selected !== id) {
      if ($('draft').value) drafts.set(selected, $('draft').value);
      else drafts.delete(selected);
    }
    $('draft').value = id === selected ? '' : drafts.get(id) || '';
    $('notice').textContent = '';
    selected = id;
    retry = undefined;
    adjust();
  }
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
  $('title').textContent = writable ? '新建会话' : '会话记录';
}

function turnView(t) {
  const el = $('turnTemplate').content.firstElementChild.cloneNode(true);
  el.querySelector('.prompt').textContent = t.prompt;
  const output = el.querySelector('.output');
  output.textContent = t.output || (t.state === 'WORKING' ? '正在回复…' : '本轮已取消。');
  output.classList.add(t.state);
  el.querySelector('.duration').textContent = t.state === 'WORKING' ? '' :
    states[t.state] + ' · ' + ((Date.parse(t.updated)-Date.parse(t.created))/1000).toFixed(1) + ' 秒';
  const stop = el.querySelector('.stop');
  stop.hidden = !writable || t.state !== 'WORKING';
  stop.onclick = () => cancelTurn(t.id, stop);
  const copy = el.querySelector('.copyResult');
  copy.hidden = !t.output;
  copy.onclick = () => copyText(copy, t.output);
  return el;
}

const conversationUrl = context => '/api/conversations/' + encodeURIComponent(context);
$('older').onclick = async () => {
  const version = detailVersion;
  const button = $('older');
  button.disabled = true;
  try {
    const data = await request(conversationUrl(selected) + '?before=' + encodeURIComponent(turns[0].id));
    if (version !== detailVersion) return;
    const stream = $('stream'), height = stream.scrollHeight;
    turns.unshift(...data.turns);
    $('turns').prepend(...data.turns.map(turnView));
    button.hidden = !data.more;
    stream.scrollTop += stream.scrollHeight - height;
  } catch (error) {
    if (version === detailVersion) offline(error);
  } finally {
    button.disabled = false;
  }
};

async function details() {
  const id = selected;
  const row = rows.find(t => t.contextId === id);
  const current = turns.at(-1);
  if (row && current?.id === row.id && current.state === row.state) return;
  const version = ++detailVersion;
  const opening = current?.contextId !== id;
  if (opening) {
    turns = [];
    $('turns').replaceChildren();
    if (id) placeholder('正在读取会话…','');
  }
  if (!id) {
    if (writable && !configured) placeholder('为 Ami 选择模型','配置完成后，即可从网页或 Ariamist 委派任务。');
    else if (writable) placeholder('今天想做些什么？','可在同一会话中连续追问。换个话题时，点击「新建会话」。');
    else placeholder('等待任务','在 Ariamist 中委派任务后，进度和结果会显示在这里。');
    return;
  }
  try {
    const data = await request(conversationUrl(id));
    if (version !== detailVersion) return;
    const stream = $('stream');
    const nearBottom = stream.scrollHeight - stream.clientHeight - stream.scrollTop < 100;
    // Keep already loaded older pages if the last page overlaps them.
    const overlap = turns.findIndex(t => t.id === data.turns[0].id);
    if (overlap > 0) turns = turns.slice(0, overlap).concat(data.turns);
    else {
      turns = data.turns;
      $('older').hidden = !data.more;
    }
    const t = turns.at(-1);
    $('turns').replaceChildren(...turns.map(turnView));
    $('title').textContent = (row?.prompt || turns[0].prompt).trim().split('\n')[0];
    $('state').textContent = states[t.state];
    $('state').className = t.state;
    $('id').textContent = t.id;
    $('time').textContent = new Date(t.created).toLocaleString('zh-CN',{hour12:false});
    $('empty').hidden = true;
    $('detail').hidden = $('state').hidden = $('more').hidden = false;
    adjust();
    if (opening || nearBottom || current?.id !== t.id) stream.scrollTop = stream.scrollHeight;
  } catch (error) {
    if (version === detailVersion) offline(error);
  }
}

async function refresh(force = false) {
  if (!token || (refreshing && !force)) return;
  const round = refreshing = {};
  try {
    const data = await request('/api/conversations');
    if (refreshing !== round) return;
    const first = !connected;
    const ready = configured;
    configured = data.configured;
    $('settings').hidden = !data.canConfigure;
    $('setup').hidden = !data.canSubmit || configured;
    $('setupGuide').hidden = !data.canConfigure;
    $('awaitAdmin').hidden = data.canConfigure;
    $('composer').hidden = !data.canSubmit || !configured;
    if (JSON.stringify(models) !== JSON.stringify(data.catalog)) closePicker();
    models = data.catalog;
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
    if (!rows.length || JSON.stringify(rows) !== JSON.stringify(data.conversations)) {
      rows = data.conversations;
      if (first && !selected) selected = rows[0]?.contextId || '';
      adjust();
      renderList();
    }
    adjust();
    await details();
  } catch (error) {
    if (refreshing === round) offline(error);
  } finally {
    if (refreshing === round) refreshing = undefined;
  }
}

function busy() {
  if (!selected) return false;
  const latest = turns.at(-1);
  const row = rows.find(t => t.contextId === selected);
  return latest?.contextId !== selected || latest.state === 'WORKING' || row?.state === 'WORKING';
}

function adjust() {
  const draft = $('draft');
  draft.style.height = 'auto';
  draft.style.height = Math.max(40, Math.min(110,draft.scrollHeight)) + 'px';
  const waiting = busy();
  draft.placeholder = waiting ? '等待本轮结束后发送…' : selected ? '继续当前会话…' : '给 Ami 发送消息';
  const missing = updatePicker();
  $('send').disabled = sending || waiting || missing || !draft.value.trim();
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
  if (!writable || !configured || sending || busy() || !text) return;
  if (updatePicker()) return;
  const choice = currentChoice();
  const context = selected, selection = selectionVersion;
  // Reuse the message ID when a submit may have succeeded before transport failure.
  if (retry?.text !== text || retry?.context !== context || retry.choice?.model !== choice?.model ||
      retry.choice?.providerId !== choice?.providerId) retry = {text, context, choice, id:uuid()};
  const params = {message:{messageId:retry.id,role:'ROLE_USER',parts:[{text}]},
                  configuration:{returnImmediately:true}};
  if (context) params.message.contextId = context;
  if (choice) params.metadata = {'ami.model':choice};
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
    choices.delete(context);
    if (selection !== selectionVersion) {
      if (drafts.get(context)?.trim() === text) drafts.delete(context);
      if (context && selected === context && draft.value.trim() === text) draft.value = '';
      return refresh(true);
    }
    if (draft.value.trim() === text) draft.value = '';
    drafts.delete(context);
    retry = undefined;
    $('search').value = $('filter').value = '';
    selected = task.contextId;
    popup();
    await refresh(true);
    $('list').scrollTop = 0;
  } catch (error) {
    if (version !== generation) return;
    if (error === unauthorized) return disconnect(error.message);
    if (selection !== selectionVersion) return;
    if (error.code === -32012) {
      $('notice').textContent = '模型已变更，请重新选择。';
      return refresh(true);
    }
    if (error.code === -32011) {
      $('notice').textContent = '本轮还在执行，结束后可继续发送。';
      return refresh(true);
    }
    $('notice').textContent = error.code === -32010 ? '请先配置模型供应商。' : error.code === -32000 ? '并发任务已满，请稍后重试。' :
      '提交未确认，请先核对任务列表。重发相同内容会沿用原请求编号。';
  } finally {
    if (version === generation) { sending = false; adjust(); }
  }
};
async function cancelTurn(id, button) {
  const version = generation;
  button.disabled = true;
  try { await rpc('CancelTask', {id}); }
  catch (error) {
    if (version !== generation) return;
    if (error === unauthorized) return disconnect(error.message);
    if (error.code !== -32002) $('notice').textContent = '取消未确认，请刷新任务状态。';
  } finally {
    button.disabled = false;
    if (version === generation) refresh(true);
  }
}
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
async function copyText(button, text) {
  const use = button.querySelector('use');
  try {
    await navigator.clipboard.writeText(text);
    use.setAttribute('href','#tick');
    setTimeout(() => use.setAttribute('href','#duplicate'),1200);
  } catch { $('notice').textContent = '无法访问剪贴板，请手动复制。'; }
}
$('copy').onclick = () => copyText($('copy'), $('id').textContent);
document.addEventListener('keydown', e => {
  if ($('providers').open) return;
  if (e.key === 'Escape') {
    if (!$('picker').hidden) { closePicker(); $('mode').focus(); return; }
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
