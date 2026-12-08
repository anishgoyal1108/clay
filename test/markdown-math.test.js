var test = require('node:test');
var assert = require('node:assert/strict');
var fs = require('node:fs');
var path = require('node:path');
var pathToFileURL = require('node:url').pathToFileURL;
var markedLib = require('marked');

var root = path.join(__dirname, '..');
var modulePath = path.join(root, 'lib/public/modules/markdown-math.js');

async function setup(withKatex) {
  var math = await import(pathToFileURL(modulePath).href);
  if (withKatex) global.katex = require('katex'); else delete global.katex;
  var md = new markedLib.Marked({ gfm: true, breaks: false });
  md.use(math.createMathExtension(markedLib.marked));
  math.setMathRendering(true);
  return { math: math, render: function (text) { return md.parse(text); } };
}

function count(html, needle) { return html.split(needle).length - 1; }

test('inline and display math render through KaTeX in every delimiter style', async function () {
  var f = await setup(true);
  var inline = f.render('Euler: $e^{i\\pi}+1=0$ and \\(a_b + c_d\\).');
  assert.equal(count(inline, '<span class="md-math">'), 2);
  assert.equal(count(inline, 'class="katex"'), 2);
  assert.doesNotMatch(inline, /<em>/);
  assert.match(inline, /<annotation encoding="application\/x-tex">a_b \+ c_d<\/annotation>/);

  ['Before\n$$\n\\int_0^1 x^2\\,dx\n$$\nAfter', 'Before\n\\[\n\\int_0^1 x^2\\,dx\n\\]\nAfter'].forEach(function (source) {
    var block = f.render(source);
    assert.match(block, /<p>Before<\/p>\n<div class="md-math md-math-display"><span class="katex-display">/);
    assert.match(block, /<\/div>\n<p>After<\/p>/);
  });
  assert.match(f.render('$$a_1 + a_2$$'), /^<div class="md-math md-math-display">/);
  assert.match(f.render('so $$x^2$$ holds'), /<p>so <span class="md-math md-math-display"><span class="katex-display">/);
  assert.match(f.render('- item $x^2$\n'), /<li>item <span class="md-math">/);
  assert.equal(count(f.render('| a | b |\n|---|---|\n| $x$ | $y_1$ |'), '<span class="md-math">'), 2);
});

test('prices, escapes and code are never treated as math', async function () {
  var f = await setup(true);
  assert.equal(f.render('It costs $5 and $10, or $5-$10.'), '<p>It costs $5 and $10, or $5-$10.</p>\n');
  assert.equal(f.render('US$5 to US$6'), '<p>US$5 to US$6</p>\n');
  assert.equal(f.render('Price \\$5 and \\$6'), '<p>Price $5 and $6</p>\n');
  assert.equal(f.render('Use `$HOME` and `$x$`.'), '<p>Use <code>$HOME</code> and <code>$x$</code>.</p>\n');
  assert.equal(f.render('```\n$$\nnot math\n$$\n```'), '<pre><code>$$\nnot math\n$$\n</code></pre>\n');
  assert.equal(f.render('costs $10, with `$HOME` kept'), '<p>costs $10, with <code>$HOME</code> kept</p>\n');
  var mixed = f.render('$5 and $x$');
  assert.match(mixed, /^<p>\$5 and <span class="md-math">/);
  assert.equal(count(mixed, 'class="katex"'), 1);
});

test('TeX is protected from Markdown emphasis and escaping', async function () {
  var f = await setup(true);
  var starred = f.render('*gain $g^*$ is* and **bold $a*b$ x**');
  assert.match(starred, /^<p><em>gain <span class="md-math">/);
  assert.match(starred, /<\/span> is<\/em> and <strong>bold <span class="md-math">/);
  assert.match(starred, /<annotation encoding="application\/x-tex">g\^\*<\/annotation>/);
  assert.match(starred, /<annotation encoding="application\/x-tex">a\*b<\/annotation>/);
  var escaped = f.render('$\\{a\\} \\\\ b_1$ and $c_2$');
  assert.doesNotMatch(escaped, /<em>/);
  assert.match(escaped, /<annotation encoding="application\/x-tex">\\\{a\\\} \\\\ b_1<\/annotation>/);
});

test('an unclosed formula stays text until its closing delimiter streams in', async function () {
  var f = await setup(true);
  assert.equal(f.render('Streaming $$\\frac{a}{b'), '<p>Streaming $$\\frac{a}{b</p>\n');
  assert.equal(f.render('Streaming $x^2'), '<p>Streaming $x^2</p>\n');
  var open = f.render('text\n\n$$\n\\frac{a}{b}\n\nnext paragraph $$ later');
  assert.doesNotMatch(open, /katex/);
  assert.match(open, /<p>next paragraph \$\$ later<\/p>/);
  assert.match(f.render('Streaming $$\\frac{a}{b}$$'), /class="katex-display"/);
});

test('math falls back to its source when rendering is off, KaTeX is missing, or TeX is invalid', async function () {
  var f = await setup(true);
  assert.equal(f.math.setMathRendering(false), true);
  assert.equal(f.render('a $x_1$ and $y_1$'), '<p>a $x_1$ and $y_1$</p>\n');
  assert.equal(f.render('$$\na < b\n$$\n'), '<p>$$\na &lt; b\n$$</p>\n');
  assert.equal(f.math.setMathRendering(true), false);
  var invalid = f.render('$\\notacommand{x}$');
  assert.match(invalid, /katex-error|mathcolor|color:#cc0000/);

  var missing = await setup(false);
  assert.equal(missing.render('a $x_1$ and \\(y\\)'), '<p>a $x_1$ and \\(y\\)</p>\n');
});

test('the renderer wires math in, and strict-sanitizer callers keep the source', function () {
  var source = fs.readFileSync(path.join(root, 'lib/public/modules/markdown.js'), 'utf8');
  assert.match(source, /marked\.use\(createMathExtension\(marked\)\);/);
  var start = source.indexOf('function repairUnparsedEmphasis(token)');
  var end = source.indexOf('\n\nexport function enhanceClaySessionLinks', start);
  var calls = [], sanitized = [];
  var renderMarkdown = Function('marked', 'DOMPurify', 'setMathRendering',
    source.slice(start, end).replace('export function', 'function') + '\nreturn renderMarkdown;')(
    markedLib.marked, { sanitize: function (html, config) { sanitized.push(config); return html; } },
    function (enabled) { calls.push(enabled); return 'previous'; });
  renderMarkdown('a');
  renderMarkdown('a', { math: false });
  assert.deepEqual(calls, [true, 'previous', false, 'previous']);
  assert.deepEqual(sanitized[0].ADD_TAGS, ['semantics', 'annotation']);
  assert.ok(sanitized[0].ADD_ATTR.indexOf('encoding') >= 0 && sanitized[0].ADD_ATTR.indexOf('target') >= 0);

  function read(name) { return fs.readFileSync(path.join(root, 'lib/public', name), 'utf8'); }
  assert.match(read('modules/chat-bubble-renderer.js'), /renderMarkdown\(text \|\| "", \{ math: !\(options && options\.readOnly\) \}\)/);
  assert.match(read('modules/agent-message-bubbles.js'), /renderMarkdown\(latest\.text \|\| '', \{ math: false \}\)/);
  assert.match(read('modules/linear-panel.js'), /renderMarkdown\(text \|\| '', \{ math: false \}\)/);
  assert.match(read('modules/rich-clipboard.js'), /renderMarkdown\(markdown \|\| "", \{ math: false \}\)/);
  var page = read('index.html');
  assert.match(page, /<link rel="stylesheet" href="https:\/\/cdn\.jsdelivr\.net\/npm\/katex@0\.19\/dist\/katex\.min\.css">/);
  assert.ok(page.indexOf('katex@0.19/dist/katex.min.js') < page.indexOf('<script type="module" src="app.js'));
  assert.match(read('style.css'), /@import url\("css\/math\.css"\);/);
});
