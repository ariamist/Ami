// Generate both languages from one template. Each string is [Chinese, English].
// All translations are repository-owned markup, never visitor input.
import {copyFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const output = '../build/pages';
mkdirSync(output, {recursive: true});
const template = readFileSync('page.html', 'utf8');
const strings = JSON.parse(readFileSync('strings.json', 'utf8'));
const version = file => createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 12);
const styleVersion = version('site.css');
const scriptVersion = version('site.js');
const detect = `<script>
    // Only the project root negotiates language. Explicit locale links always win.
    (() => {
      let lang;
      try { lang = localStorage.getItem('ami.site.language'); } catch {}
      if (!['zh', 'en'].includes(lang)) {
        const prefs = navigator.languages?.length ? navigator.languages : [navigator.language];
        lang = prefs.map(tag => tag.toLowerCase().split('-')[0])
                    .find(code => code === 'zh' || code === 'en') || 'en';
      }
      if (lang === 'en') location.replace('./en.html' + location.search + location.hash);
    })();
  </script>`;

for (const file of ['index.html', 'zh.html', 'en.html']) {
  const en = file === 'en.html';
  const labels = {
    styleVersion, scriptVersion,
    lang: en ? 'en' : 'zh-CN', other: en ? 'zh-CN' : 'en',
    locale: en ? 'en_US' : 'zh_CN', otherFile: en ? 'zh.html' : 'en.html',
    ariamistPath: en ? 'en.html' : '', file: file === 'index.html' ? '' : file,
    detect: file === 'index.html' ? detect : ''
  };
  const html = template.replace(/{{(\w+)}}/g, (_, key) => {
    if (Object.hasOwn(labels, key)) return labels[key];
    const value = strings[key]?.[en ? 1 : 0];
    if (typeof value !== 'string' || !value) throw Error(file + ' missing ' + key);
    return value;
  });
  if (html.includes('{{')) throw Error(file + ' has unresolved placeholders');
  writeFileSync(output + '/' + file, html);
}
for (const file of ['ami.svg', 'server.svg', 'site.css', 'site.js',
  ...['tasks', 'models', 'viewer'].flatMap(name => [name + '-dark.png', name + '-light.png'])]) {
  copyFileSync(file, output + '/' + file);
}
