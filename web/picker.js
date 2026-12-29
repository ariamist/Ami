// Unsaved choices follow drafts. Submitted choices come back with the latest turn.
let models, expanded, flat = false;
const choices = new Map();
try { flat = localStorage.getItem('ami.modelLayout') === 'flat'; } catch {}

function closePicker() {
  $('picker').hidden = true;
  $('mode').setAttribute('aria-expanded', 'false');
  $('modelSearch').value = '';
  $('modelRows').replaceChildren();
}
function currentChoice() {
  if (!models) return;
  const choice = choices.get(selected) || rows.find(t => t.contextId === selected)?.choice;
  if (choice) return choice;
  const provider = models.providers.find(p => p.id === models.active);
  if (provider) return {providerId:provider.id, model:provider.model};
}
function updatePicker() {
  const choice = currentChoice();
  const provider = models?.providers.find(p => p.id === choice?.providerId);
  const valid = provider?.models.includes(choice.model);
  $('modelName').textContent = !models ? 'Ami · 回显演示' : valid ? choice.model : '请选择模型';
  $('mode').title = valid ? provider.name + ' · ' + choice.model : '';
  $('mode').disabled = !models || sending || busy();
  if ($('mode').disabled) closePicker();
  return !!models && !valid;
}
function icon(id) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}
function renderPicker() {
  const choice = currentChoice(), list = $('modelRows');
  const query = $('modelSearch').value.trim().toLowerCase();
  $('layout').querySelector('span').textContent = flat ? '分组' : '平铺';
  $('layout').title = flat ? '按供应商分组' : '平铺全部模型';
  $('layout').querySelector('use').setAttribute('href', flat ? '#server' : '#rowsIcon');
  $('shareHint').hidden = !selected || models.providers.length < 2;
  list.replaceChildren();
  const rows = models.providers.flatMap(p => p.models
    .filter(id => (p.name + ' ' + id).toLowerCase().includes(query))
    .map(id => ({p,id}))).sort((a,b) => a.id.localeCompare(b.id));
  const button = (name, symbol, style, action) => {
    const btn = make('button', '', style);
    btn.type = 'button';
    btn.title = name;
    btn.append(icon(symbol), make('span',name,'summary'));
    btn.onclick = action;
    list.append(btn);
    return btn;
  };
  const modelRow = ({p,id}) => {
    const checked = choice?.providerId === p.id && choice.model === id;
    const btn = button(id, 'spark', 'modelOption', () => {
      choices.set(selected, {providerId:p.id, model:id});
      closePicker();
      adjust();
      $('draft').focus();
    });
    btn.setAttribute('aria-pressed', checked);
    if (flat) btn.append(make('small',p.name));
    if (checked) btn.append(icon('tick'));
  };
  if (flat) rows.forEach(modelRow);
  else for (const p of models.providers) {
    const group = rows.filter(row => row.p === p);
    if (!group.length) continue;
    const open = !!query || expanded === p.id;
    const btn = button(p.name, 'server', 'providerGroup', () => {
      expanded = open ? null : p.id;
      $('modelSearch').value = '';
      renderPicker();
      [...list.querySelectorAll('.providerGroup')].find(el => el.dataset.id === p.id)?.focus();
    });
    btn.dataset.id = p.id;
    btn.setAttribute('aria-expanded', open);
    btn.append(make('small',String(group.length)), icon('chevron'));
    if (open) group.forEach(modelRow);
  }
  if (!rows.length) list.append(make('p','没有匹配的模型'));
}
$('mode').onclick = () => {
  if (!$('picker').hidden) return closePicker();
  expanded = currentChoice()?.providerId;
  $('picker').hidden = false;
  $('mode').setAttribute('aria-expanded','true');
  renderPicker();
  $('modelRows').querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  if (!mobile.matches) $('modelSearch').focus();
};
$('layout').onclick = () => {
  flat = !flat;
  try { localStorage.setItem('ami.modelLayout', flat ? 'flat' : 'grouped'); } catch {}
  renderPicker();
};
$('modelSearch').oninput = renderPicker;
$('picker').onkeydown = e => {
  if (e.isComposing) return;
  if (e.key === 'Enter' && e.target === $('modelSearch')) {
    e.preventDefault();
    $('modelRows').querySelector('.modelOption')?.click();
  }
  if (['ArrowDown','ArrowUp'].includes(e.key)) {
    e.preventDefault();
    const items = [$('modelSearch'), ...$('modelRows').querySelectorAll('button')];
    const i = items.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
    items[(i + items.length) % items.length].focus();
  }
};
for (const event of ['pointerdown','focusin']) document.addEventListener(event, e => {
  if (!$('picker').hidden && !e.target.closest('#mode,#picker')) closePicker();
});
