const presets = [
  ['自定义', ''],
  ['OpenAI', 'https://api.openai.com/v1'],
  ['DeepSeek', 'https://api.deepseek.com'],
  ['Qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1'],
  ['GLM', 'https://open.bigmodel.cn/api/paas/v4'],
  ['Kimi', 'https://api.moonshot.cn/v1'],
  ['Anthropic Claude', 'https://api.anthropic.com/v1', 'messages'],
  ['Google Gemini', 'https://generativelanguage.googleapis.com/v1beta', 'generate-content'],
  ['Gemini (OpenAI Chat)', 'https://generativelanguage.googleapis.com/v1beta/openai'],
  ['OpenRouter', 'https://openrouter.ai/api/v1'],
  ['Ollama', 'http://127.0.0.1:11434/v1']
];
let catalog, editing, pending;
const hint = '测试默认模型可能计费。切换供应商后继续对话会发送近期问答。';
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
      if (p.id && p.id === catalog.active) button.append(make('small', '默认'));
      button.onclick = () => editProvider(p);
      nav.append(button);
    }
  };
  if (catalog.providers.length) group('已保存', catalog.providers);
  group('添加供应商', catalog.presets);
  $('editorTitle').textContent = item.id ? '编辑供应商' : '添加供应商';
  $('providerName').value = item.id || item.baseUrl ? item.name : '';
  $('protocol').value = item.protocol || 'chat-completions';
  $('baseUrl').value = item.baseUrl;
  $('extraModels').value = (item.models || []).filter(id => id !== item.model).join('\n');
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
  catalog = {...data, presets:presets.map(([name,baseUrl,protocol]) => ({name,baseUrl,protocol}))};
  editProvider(data.providers.find(p => p.id === data.active) || data.providers[0] || catalog.presets[1]);
  $('accounts').querySelector('[aria-pressed=true]').scrollIntoView({block:'nearest',inline:'nearest'});
}
async function updateSettings(action) {
  const round = pending = {};
  $('accounts').inert = $('providerForm').inert = true;
  feedback(({test:'正在测试模型…', models:'正在获取模型列表…', save:'正在保存…', delete:'正在删除…'})[action] || '正在读取配置…');
  try {
    const payload = action && {action, id:editing.id || '', name:$('providerName').value.trim(),
      protocol:$('protocol').value, models:extraModels(),
      baseUrl:$('baseUrl').value.trim(), model:$('modelId').value.trim(),
      apiKey:$('apiKey').value.trim(), clearKey:$('clearKey').checked};
    const data = await request('/api/providers', payload);
    if (pending !== round) return;
    if (action === 'models') {
      const list = $('modelList');
      list.replaceChildren(new Option('选择或追加模型（' + data.models.length + '）',''),
        ...data.models.map(id => new Option(id, id)));
      list.hidden = false;
      if (!payload.model && data.models.length === 1) $('modelId').value = list.value = data.models[0];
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
  closePicker();
  if (mobile.matches) sidebar(false);
  $('providers').showModal();
  updateSettings();
}
$('providers').oncancel = e => { e.preventDefault(); closeSettings(); };
$('closeSettings').onclick = closeSettings;
$('settings').onclick = openSettings;
$('clearKey').onchange = () => {
  $('apiKey').disabled = $('clearKey').checked;
  $('apiKey').value = '';
};
$('providerForm').oninput = e => {
  if (['protocol','baseUrl','apiKey','clearKey'].includes(e.target.id)) $('modelList').hidden = true;
  feedback(hint);
};
function extraModels() {
  return $('extraModels').value.split('\n').map(id => id.trim()).filter(Boolean);
}
$('modelList').onchange = () => {
  const id = $('modelList').value, main = $('modelId').value.trim();
  if (!id) return;
  if (!main) $('modelId').value = id;
  else if (id !== main) $('extraModels').value = [...new Set([...extraModels(), id])].join('\n');
  $('modelList').value = '';
};
$('fetchModels').onclick = () => updateSettings('models');
$('testModel').onclick = () => updateSettings('test');
$('providerForm').onsubmit = e => { e.preventDefault(); updateSettings('save'); };
$('deleteProvider').onclick = () => {
  const warning = editing.id === catalog.active ? '新任务将暂停，直到启用其他模型。' : '';
  if (confirm('删除供应商「' + editing.name + '」和已保存的密钥？' + warning)) updateSettings('delete');
};
