// Optional browser smoke test. Never connect to an existing instance.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const {once} = require('node:events');
const net = require('node:net');
const {chromium} = require('playwright');

async function check(page, origin, client, viewer) {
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
  await page.click('#stop');
  await page.waitForSelector('#state.CANCELED');
  await submit('请检查这段内容。\n<img src=x onerror=alert(1)>');
  await page.waitForSelector('#state.COMPLETED');
  assert.ok((await page.innerText('#output')).includes('<img'));
  assert.equal(await page.locator('img').count(), 0);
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
  assert.equal(await page.innerText('#output'), '');
  await login(viewer);
  await page.waitForSelector('#state.COMPLETED');
  assert(!await page.isVisible('#composer'));
  assert.deepEqual(errors, []);
}

async function main() {
  const socket = net.createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  socket.close();
  const client = randomBytes(24).toString('hex'), viewer = randomBytes(24).toString('hex');
  const env = {PATH:process.env.PATH, AMI_PORT:String(port), AMI_TOKEN:client, AMI_VIEW_TOKEN:viewer,
               AMI_DB:':memory:'};
  const server = spawn(process.argv[2] || 'build/ami', ['--demo'], {env, stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    const ready = await Promise.race([once(server.stdout, 'data'), once(server, 'exit')]);
    assert(String(ready[0]).includes('listening'));
    browser = await chromium.launch({executablePath:process.env.CHROME_BIN});
    const page = await browser.newPage({viewport:{width:1280,height:780}, colorScheme:'light'});
    await check(page, 'http://127.0.0.1:' + port, client, viewer);
    console.log('Web checks passed');
  } finally {
    server.kill();
    await browser?.close();
  }
}
main().catch(err => {console.error(err); process.exitCode = 1;});
