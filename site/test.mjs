// Exercise the actual browser detection script emitted by build.mjs.
import {strict as assert} from 'node:assert';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const read = name => readFileSync(new URL('../build/pages/' + name, import.meta.url), 'utf8');
const home = read('index.html');
const script = home.match(/<script>([\s\S]*?)<\/script>/)[1];
function destination(languages, saved) {
  let target = './';
  runInNewContext(script, {
    navigator: {languages, language: 'zh-CN'},
    localStorage: {getItem() {
      if (saved === null) throw new Error('Storage denied');
      return saved;
    }},
    location: {replace(url) { target = url; }, search: '?from=test', hash: '#install'}
  });
  return target;
}

const english = './en.html?from=test#install';
assert.equal(destination(['en-US', 'zh-CN']), english);
assert.equal(destination(['zh-TW', 'en-US']), './');
assert.equal(destination(['ja-JP', 'zh-Hant', 'en']), './');
assert.equal(destination(['fr-FR']), english);
assert.equal(destination([]), './');
assert.equal(destination(['en-GB'], 'zh'), './');
assert.equal(destination(['zh-CN'], 'en'), english);
assert.equal(destination(['en'], null), english);
for (const [file, lang, other] of [['zh.html', 'zh-CN', 'en.html'], ['en.html', 'en', 'zh.html']]) {
  const page = read(file);
  assert.ok(page.includes('<html lang="' + lang + '">'));
  assert.ok(page.includes('href="./' + other + '"'));
  assert.ok(!page.includes('location.replace('));
  assert.deepEqual(page.match(/<div class="command">.*<\/div>/g), home.match(/<div class="command">.*<\/div>/g));
}
