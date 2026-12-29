// Optional browser smoke test. Never connect to an existing instance.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {once} = require('node:events');
const net = require('node:net');
const {chromium} = require('playwright');

async function check(page, origin, client, viewer) {
  const sent = [];
  page.on('request', request => {
    if (request.url().endsWith('/rpc')) sent.push(request.postDataJSON());
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(10000);
  await page.goto(origin);
  const login = async token => {
    await page.fill('#token', token);
    await page.click('#connect button');
  };
  await login('invalid');
  await page.waitForSelector('#error:text("无效")');
  await login(client);
  await page.click('#new');
  const submit = async text => {
    await page.fill('#draft', text);
    await page.press('#draft', 'Enter');
    await page.waitForSelector('#state.WORKING');
  };
  await submit('整理会议记录');
  await page.click('.stop:visible');
  await page.waitForSelector('#state.CANCELED');
  await page.click('#new');
  await submit('请检查这段内容。\n<img src=x onerror=alert(1)>');
  await page.waitForSelector('#state.COMPLETED');
  assert.ok((await page.innerText('.output')).includes('<img'));
  assert.equal(await page.locator('img').count(), 0);
  const root = await page.innerText('#id');
  await submit('再解释一下');
  const follow = await page.innerText('#id');
  assert.notEqual(root, follow);
  assert.equal(sent.at(-1).params.message.contextId, root);
  await page.fill('#draft', '等一下');
  assert(await page.isDisabled('#send'));
  await page.waitForSelector('#state.COMPLETED');
  assert.equal(await page.locator('#list button').count(), 2);
  assert.equal(await page.locator('.turn').count(), 2);
  assert.equal(await page.locator('.output').last().innerText(), 'Echo: 再解释一下');
  assert((await page.locator('.output').first().innerText()).includes('<img'));
  await page.click('#new');
  assert.equal(await page.inputValue('#draft'), '');
  await submit('另一个话题');
  assert(!sent.at(-1).params.message.contextId);
  assert.equal(await page.locator('.turn').count(), 1);
  await page.locator('#list button').nth(1).click();
  await page.waitForSelector('.turn:nth-child(2)');
  assert.equal(await page.inputValue('#draft'), '等一下');
  await submit('取消本轮');
  const cancelId = await page.innerText('#id');
  assert.equal(sent.at(-1).params.message.contextId, root);
  await page.click('.stop:visible');
  await page.waitForSelector('#state.CANCELED');
  assert.equal(sent.at(-1).params.id, cancelId);
  await submit('取消后继续');
  await page.waitForSelector('#state.COMPLETED');
  assert.equal(await page.locator('.turn').count(), 4);
  assert.equal(await page.locator('#list button').count(), 3);
  assert.equal(sent.at(-1).params.message.contextId, root);
  await page.click('#more');
  await page.waitForSelector('#metadata');
  await page.keyboard.press('Escape');
  await page.click('#collapse');
  await page.click('#expand');
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForSelector('html.dark');
  await page.setViewportSize({width:390, height:830});
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.click('#expand');
  await page.selectOption('#filter', 'CANCELED');
  await page.locator('#list button').first().click();
  await page.waitForSelector('#state.CANCELED');
  await page.click('#expand');
  await page.fill('#search', '不匹配');
  await page.waitForSelector('#list p');
  await page.click('#logout');
  assert.equal(await page.locator('.turn').count(), 0);
  await login(viewer);
  await page.waitForSelector('#state.COMPLETED');
  assert(!await page.isVisible('#composer'));
  assert.equal(await page.locator('.turn').count(), 4);
  assert.deepEqual(errors, []);
}

async function settings(page, origin, client, viewer, admin) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.goto(origin);
  const login = async token => {
    await page.fill('#token', token);
    await page.click('#connect button');
    await page.waitForSelector('#dashboard');
  };
  await login(client);
  await page.waitForSelector('#awaitAdmin');
  assert(!await page.isVisible('#settings'));
  await page.click('#logout');
  await login(admin);
  await page.waitForSelector('#accounts button');
  await page.click('#accounts button:has-text("DeepSeek")');
  assert.equal(await page.inputValue('#baseUrl'), 'https://api.deepseek.com');
  await page.click('#accounts button:has-text("Ollama")');
  await page.fill('#modelId', 'local-model');
  const key = randomBytes(24).toString('hex');
  await page.fill('#apiKey', key);
  await page.click('#saveProvider');
  await page.waitForSelector('#mode:text("local-model")');
  await page.click('#mode');
  await page.waitForSelector('#clearRow');
  assert.equal(await page.inputValue('#apiKey'), '');
  assert(!await page.evaluate(key => JSON.stringify(localStorage).includes(key), key));
  if (process.env.SCREENSHOTS) await page.screenshot({path:'build/settings.png'});
  await page.setViewportSize({width:375, height:760});
  await page.emulateMedia({colorScheme:'dark'});
  await page.waitForSelector('html.dark');
  assert(await page.evaluate(() => $('providers').scrollWidth <= $('providers').clientWidth));
  if (process.env.SCREENSHOTS) await page.screenshot({path:'build/mobile.png'});
  await page.click('#accounts button:has-text("自定义")');
  await page.fill('#providerName', '自建模型');
  await page.fill('#baseUrl', 'http://127.0.0.1:11434/v1');
  await page.fill('#modelId', 'test-2');
  await page.click('#saveProvider');
  await page.waitForSelector('#mode:text("test-2")');
  await page.click('#mode');
  await page.click('#accounts button:has-text("Ollama")');
  await page.click('#saveProvider');
  await page.waitForSelector('#mode:text("local-model")');
  await page.click('#mode');
  page.once('dialog', dialog => dialog.accept());
  await page.click('#deleteProvider');
  await page.waitForSelector('#accounts button:has-text("自建模型")');
  await page.waitForSelector('#setupButton', {state:'attached'});
  await page.keyboard.press('Escape');
  await page.waitForSelector('#setupButton');
  await page.click('#expand');
  await page.click('#logout');
  await login(viewer);
  assert(!await page.isVisible('#settings'));
  assert(!await page.isVisible('#setupButton'));
  assert.deepEqual(errors, []);
}

async function main(demo) {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  socket.close();
  const client = randomBytes(24).toString('hex'), viewer = randomBytes(24).toString('hex');
  const env = {PATH:process.env.PATH, AMI_PORT:String(port), AMI_TOKEN:client, AMI_VIEW_TOKEN:viewer,
               AMI_DB:':memory:', AMI_ADMIN_TOKEN:randomBytes(24).toString('hex')};
  const server = spawn(process.argv[2] || 'build/ami', demo ? ['--demo'] : [], {env, stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    const ready = await Promise.race([once(server.stdout, 'data'), once(server, 'exit')]);
    assert(String(ready[0]).includes('listening'));
    browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
    const page = await browser.newPage({viewport:{width:1280,height:780}, colorScheme:'light'});
    await (demo ? check : settings)(page, 'http://127.0.0.1:' + port, client, viewer, env.AMI_ADMIN_TOKEN);
    console.log('Web checks passed');
  } finally {
    server.kill();
    await browser?.close();
  }
}
main(true).then(() => main(false)).catch(err => {console.error(err); process.exitCode = 1;});
