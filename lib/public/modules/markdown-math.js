// Math in Markdown. $...$, $$...$$, \(...\) and \[...\] are tokenized by marked
// so TeX never passes through Markdown escaping or emphasis, then rendered with
// KaTeX when it is loaded. Without KaTeX, or while rendering is switched off,
// the source is shown unchanged.

var CACHE_LIMIT = 400;
var cache = new Map();
var rendering = false;

// Rendered math needs KaTeX's spans, inline styles and MathML. Callers that
// sanitize down to a small tag allowlist keep the TeX source instead.
export function setMathRendering(enabled) {
  var previous = rendering;
  rendering = !!enabled;
  return previous;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function isSpace(ch) {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

// Index of the first unescaped closing delimiter at or after `from`, or -1.
// Math never spans a blank line, so an unclosed opener cannot swallow the
// paragraphs that follow it while a message is still streaming.
function findClose(src, from, close) {
  for (var i = from; i < src.length; i++) {
    if (src.startsWith(close, i)) return i;
    var code = src.charCodeAt(i);
    if (code === 92) { i++; continue; }
    if (code === 10) {
      var next = i + 1;
      while (next < src.length && (src.charCodeAt(next) === 32 || src.charCodeAt(next) === 9)) next++;
      if (next >= src.length || src.charCodeAt(next) === 10) return -1;
    }
  }
  return -1;
}

function delimited(src, open, close, display) {
  var end = findClose(src, open.length, close);
  if (end === -1) return null;
  var text = src.slice(open.length, end).trim();
  if (!text) return null;
  return { raw: src.slice(0, end + close.length), text: text, display: display };
}

// Single dollars follow pandoc's rule so prices stay prose: the opener is
// followed by a non-space, the closer is preceded by a non-space and is not
// followed by a digit. "$5 and $10" and "$5-$10" are therefore left alone.
// A backtick cannot appear either, so a price never pairs with a dollar
// inside a later code span ("$10 with `$HOME`").
function matchInline(src) {
  var first = src.charCodeAt(0);
  if (first === 92) {
    var second = src.charCodeAt(1);
    if (second === 40) return delimited(src, "\\(", "\\)", false);
    if (second === 91) return delimited(src, "\\[", "\\]", true);
    return null;
  }
  if (first !== 36) return null;
  if (src.charCodeAt(1) === 36) return delimited(src, "$$", "$$", true);
  var opener = src.charAt(1);
  if (!opener || isSpace(opener)) return null;
  var end = findClose(src, 1, "$");
  if (end === -1 || isSpace(src.charAt(end - 1))) return null;
  var after = src.charCodeAt(end + 1);
  if (after >= 48 && after <= 57) return null;
  var text = src.slice(1, end);
  if (text.indexOf("`") !== -1) return null;
  return { raw: src.slice(0, end + 1), text: text, display: false };
}

function matchBlock(src) {
  var open = /^ {0,3}(\$\$|\\\[)/.exec(src);
  if (!open) return null;
  var close = open[1] === "$$" ? "$$" : "\\]";
  var end = findClose(src, open[0].length, close);
  if (end === -1) return null;
  var rest = /^[ \t]*(?:\n|$)/.exec(src.slice(end + close.length));
  if (!rest) return null;
  var text = src.slice(open[0].length, end).trim();
  if (!text) return null;
  return { raw: src.slice(0, end + close.length + rest[0].length), text: text, display: true };
}

function mayHoldMath(src) {
  return src.indexOf("$") !== -1 || src.indexOf("\\(") !== -1 || src.indexOf("\\[") !== -1;
}

// Calls back with (index, match) for each inline math span in src. A dollar
// directly after a letter or digit ("US$5") does not open math.
function eachInline(src, visit, isOpener) {
  if (!mayHoldMath(src)) return;
  for (var i = 0; i < src.length; i++) {
    var code = src.charCodeAt(i);
    if (code !== 36 && code !== 92) continue;
    var match = null;
    if (code === 36) {
      var before = i ? src.charCodeAt(i - 1) : 0;
      var word = (before >= 48 && before <= 57) || (before >= 65 && before <= 90) || (before >= 97 && before <= 122);
      if (!word && (!isOpener || isOpener(i))) match = matchInline(src.slice(i));
    } else {
      var next = src.charCodeAt(i + 1);
      if (next === 40 || next === 91) match = matchInline(src.slice(i));
    }
    if (match) {
      if (visit(i, match) === false) return;
      i += match.raw.length - 1;
    } else if (code === 92) {
      i++;
    }
  }
}

function inlineStart(src) {
  var found;
  eachInline(src, function (index) { found = index; return false; });
  return found;
}

function blockStart(src) {
  if (!mayHoldMath(src)) return undefined;
  var line = /(?:^|\n) {0,3}(?:\$\$|\\\[)/g, hit;
  while ((hit = line.exec(src))) {
    var at = hit.index + (src.charCodeAt(hit.index) === 10 ? 1 : 0);
    if (matchBlock(src.slice(at))) return at;
  }
  return undefined;
}

// marked pairs emphasis delimiters on a copy of the paragraph in which code
// spans and links are masked. Mask math the same way, or the star in
// "*gain $g^*$" closes the emphasis in the middle of the formula.
function maskMathForEmphasis(src, maskedSrc) {
  var offset = maskedSrc.length - src.length;
  if (offset < 0 || !mayHoldMath(src)) return maskedSrc;
  var out = "", last = 0;
  eachInline(src, function (index, match) {
    var length = match.raw.length;
    if (length < 2) return;
    out += maskedSrc.slice(last, offset + index) + "[" + "a".repeat(length - 2) + "]";
    last = offset + index + length;
  }, function (index) {
    // A dollar that marked already masked sits inside a code span or a link.
    return maskedSrc.charCodeAt(offset + index) === 36;
  });
  return last ? out + maskedSrc.slice(last) : maskedSrc;
}

function renderTex(text, display) {
  var key = (display ? "D" : "I") + text;
  var html = cache.get(key);
  if (html !== undefined) return html;
  try {
    html = katex.renderToString(text, { displayMode: display, throwOnError: false, strict: "ignore", trust: false });
  } catch (error) {
    return null;
  }
  // Streaming re-renders the whole message every frame; keep finished formulas.
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, html);
  return html;
}

function renderMath(token, block) {
  var html = rendering && typeof katex !== "undefined" ? renderTex(token.text, token.display) : null;
  if (html === null) {
    var source = escapeHtml(block ? token.raw.trim() : token.raw);
    return block ? "<p>" + source + "</p>\n" : source;
  }
  var name = token.display ? "md-math md-math-display" : "md-math";
  return block ? '<div class="' + name + '">' + html + "</div>\n" : '<span class="' + name + '">' + html + "</span>";
}

export function createMathExtension(markedLib) {
  return {
    extensions: [{
      name: "mathBlock",
      level: "block",
      start: blockStart,
      tokenizer: function (src) {
        var match = matchBlock(src);
        return match ? { type: "mathBlock", raw: match.raw, text: match.text, display: true } : undefined;
      },
      renderer: function (token) { return renderMath(token, true); }
    }, {
      name: "mathInline",
      level: "inline",
      start: inlineStart,
      tokenizer: function (src) {
        var match = matchInline(src);
        return match ? { type: "mathInline", raw: match.raw, text: match.text, display: match.display } : undefined;
      },
      renderer: function (token) { return renderMath(token, false); }
    }],
    tokenizer: {
      emStrong: function (src, maskedSrc, prevChar) {
        return markedLib.Tokenizer.prototype.emStrong.call(this, src, maskMathForEmphasis(src, maskedSrc), prevChar);
      }
    }
  };
}
