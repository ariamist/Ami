// Only presets that provide an OpenAI-compatible Chat Completions endpoint.
const presets = [
  ['OpenAI', 'https://api.openai.com/v1'],
  ['DeepSeek', 'https://api.deepseek.com'],
  ['Qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['GLM', 'https://open.bigmodel.cn/api/paas/v4'],
  ['Kimi', 'https://api.moonshot.cn/v1'],
  ['Gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1'],
  ['自定义', '']
];
let catalog, editing, pending;
const hint = '测试会发送一条短消息，可能计费。切换供应商后，继续会话会将近期问答发送给新供应商。';
function feedback(text, style = '') {
  $('feedback').className = style;
  $('feedback').textContent = text;
}
function closeSettings() {
  pending = catalog = editing = undefined;
  $('providers').close();
  $('accounts').replaceChildren();
  $('providerForm').reset();
  $('modelList').replaceChildren();
  feedback('');
}
function editProvider(item) {
  editing = item;
  const nav = $('accounts');
  nav.replaceChildren();
  const group = (title, entries) => {
    nav.append(make('p', title));
    for (const p of entries) {
      const button = make('button', '');
      button.setAttribute('aria-pressed', p === item);
      button.append(make('span', p.name, 'summary'));
      if (p.id && p.id === catalog.active) button.append(make('small', '使用中'));
      button.onclick = () => editProvider(p);
      nav.append(button);
    }
  };
  if (catalog.providers.length) group('已保存', catalog.providers);
  group('添加供应商', catalog.presets);
  $('editorTitle').textContent = item.id ? '编辑供应商' : '添加供应商';
  $('providerName').value = item.id || item.baseUrl ? item.name : '';
  $('baseUrl').value = item.baseUrl;
  $('apiKey').value = '';
  $('apiKey').placeholder = item.hasKey ? '已保存，留空保留原密钥' : '无需鉴权时可留空';
  $('clearKey').checked = $('apiKey').disabled = false;
  $('clearRow').hidden = !item.hasKey;
  $('modelId').value = item.model || '';
  $('deleteProvider').hidden = !item.id;
  $('saveProvider').textContent = item.id === catalog.active ? '保存更改' : '保存并启用';
  $('modelList').hidden = true;
  $('modelList').replaceChildren();
  feedback(hint);
}
function showCatalog(data) {
  catalog = {...data, presets:presets.map(([name,baseUrl]) => ({name,baseUrl}))};
  editProvider(data.providers.find(p => p.id === data.active) || data.providers[0] || catalog.presets[0]);
  $('accounts').querySelector('[aria-pressed=true]').scrollIntoView({block:'nearest',inline:'nearest'});
}
async function updateSettings(action) {
  const round = pending = {};
  $('accounts').inert = $('providerForm').inert = true;
  feedback(({test:'正在测试模型…', models:'正在获取模型列表…', save:'正在保存…', delete:'正在删除…'})[action] || '正在读取配置…');
  try {
    const payload = action && {action, id:editing.id || '', name:$('providerName').value.trim(),
      baseUrl:$('baseUrl').value.trim(), model:$('modelId').value.trim(),
      apiKey:$('apiKey').value.trim(), clearKey:$('clearKey').checked};
    const data = await request('/api/providers', payload);
    if (pending !== round) return;
    if (action === 'models') {
      const list = $('modelList');
      list.replaceChildren(new Option('选择模型（' + data.models.length + '）',''),
        ...data.models.map(id => new Option(id, id)));
      list.hidden = false;
      if (data.models.includes(payload.model)) list.value = payload.model;
      else if (!payload.model && data.models.length === 1) $('modelId').value = list.value = data.models[0];
      feedback(hint);
    } else if (action === 'test') {
      feedback('连接成功，模型已正常回复。', 'success');
    } else if (action === 'save') {
      closeSettings();
      await refresh(true);
      if (!mobile.matches && connected) $('draft').focus();
    } else {
      showCatalog(data);
      if (action === 'delete') refresh(true);
    }
  } catch (error) {
    if (pending !== round) return;
    if (error === unauthorized) return disconnect(error.message);
    feedback(error instanceof TypeError || error.name === 'TimeoutError' ? '无法连接服务器，请稍后重试。' : error.message, 'FAILED');
  } finally {
    if (pending === round) {
      pending = undefined;
      $('accounts').inert = $('providerForm').inert = !catalog;
    }
  }
}
function openSettings() {
  if (mobile.matches) sidebar(false);
  $('providers').showModal();
  updateSettings();
}
$('providers').oncancel = e => { e.preventDefault(); closeSettings(); };
$('closeSettings').onclick = closeSettings;
$('setupButton').onclick = $('settings').onclick = $('mode').onclick = openSettings;
$('clearKey').onchange = () => {
  $('apiKey').disabled = $('clearKey').checked;
  $('apiKey').value = '';
};
$('providerForm').oninput = e => {
  if (['baseUrl','apiKey','clearKey'].includes(e.target.id)) $('modelList').hidden = true;
  feedback(hint);
};
$('modelList').onchange = () => { if ($('modelList').value) $('modelId').value = $('modelList').value; };
$('fetchModels').onclick = () => updateSettings('models');
$('testModel').onclick = () => updateSettings('test');
$('providerForm').onsubmit = e => { e.preventDefault(); updateSettings('save'); };
$('deleteProvider').onclick = () => {
  const warning = editing.id === catalog.active ? '新任务将暂停，直到启用其他模型。' : '';
  if (confirm('删除供应商「' + editing.name + '」和已保存的密钥？' + warning)) updateSettings('delete');
};
