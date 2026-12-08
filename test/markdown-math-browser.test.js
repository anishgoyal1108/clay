var test = require('node:test');
var assert = require('node:assert/strict');
var childProcess = require('node:child_process');
var path = require('node:path');
var chromium = require('playwright').chromium;

test('chat renders TeX with KaTeX while streaming and after history reload', { timeout: 45000 }, async function (t) {
  var child = childProcess.fork(path.join(__dirname, 'fixtures/pane-reuse-server.cjs'), [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  t.after(function () { child.kill('SIGTERM'); });
  child.stdout.resume(); child.stderr.resume();
  var info = await new Promise(function (resolve, reject) {
    child.once('message', resolve);
    child.once('error', reject);
    child.once('exit', function (code) { reject(new Error('Fixture exited with code ' + code)); });
  });
  var browser = await chromium.launch();
  t.after(function () { return browser.close(); });
  var page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  var errors = [], base = 'http://127.0.0.1:' + info.port;
  page.on('pageerror', function (error) { errors.push(error.message); });
  await require('./fixtures/source-module-runtime.cjs').install(page);
  await page.goto(base + '/fixture/login');
  var data = await (await page.request.get(base + '/fixture/state')).json();
  var id = data.standaloneId;
  var session = page.locator('.session-item[data-session-id="' + id + '"]').first();
  var pane = page.frameLocator('#split-host iframe[data-session-id="' + id + '"]');
  var message = pane.locator('.msg-assistant .md-content').filter({ hasText: 'Mass-energy' });
  await session.click();
  await pane.getByText('EXACT_TRANSCRIPT_' + id, { exact: false }).waitFor();
  async function delta(text, kind) {
    var params = new URLSearchParams({ id: String(id), text: text, kind: kind });
    assert.ok((await page.request.post(base + '/fixture/live?' + params)).ok());
  }

  await delta('Mass-energy: $E = mc', 'delta');
  await message.getByText('Mass-energy: $E = mc', { exact: false }).waitFor();
  assert.equal(await message.locator('.katex').count(), 0, 'an unclosed formula stays as source');
  await delta('^2$ costs $5 and $10, with `$HOME` kept.\n\n$$\n\\int_0^1 x^2\\,dx = \\frac{1}{3}\n$$\n', 'turn');

  async function assertFinal() {
    await message.locator('.md-math-display .katex-display').waitFor();
    assert.deepEqual(await message.locator('.md-math annotation').allTextContents(), ['E = mc^2', '\\int_0^1 x^2\\,dx = \\frac{1}{3}']);
    assert.equal(await message.locator('.md-math').count(), 2);
    assert.match(await message.locator('p').first().textContent(), /costs \$5 and \$10, with \$HOME kept\.$/);
    assert.equal(await message.locator('code').textContent(), '$HOME');
    var inline = message.locator('span.md-math .katex-html').first();
    assert.equal(await inline.evaluate(function (el) { return getComputedStyle(el.querySelector('.mathnormal')).fontFamily.indexOf('KaTeX_Math') >= 0; }), true, 'the KaTeX stylesheet is applied');
    assert.equal(await message.locator('.katex-mathml').first().evaluate(function (el) { return getComputedStyle(el).position; }), 'absolute', 'the MathML copy is visually hidden');
    assert.ok(await message.locator('.frac-line').count() >= 1, 'inline styles survive sanitizing');
    assert.match(await message.locator('.md-math-display .vlist').first().getAttribute('style'), /height:/);
  }
  await assertFinal();
  if (process.env.CLAY_MATH_SCREENSHOT) await page.screenshot({ path: process.env.CLAY_MATH_SCREENSHOT });
  await page.reload();
  await page.locator('.session-item[data-session-id="' + id + '"]').first().waitFor();
  if (!await message.isVisible()) {
    var reloadedFrame = page.locator('#split-host iframe[data-session-id="' + id + '"]');
    if (!await reloadedFrame.count()) await session.click();
  }
  await assertFinal();
  assert.deepEqual(errors, []);
});
