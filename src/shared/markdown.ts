/**
 * Tiny, dependency-free Markdown -> HTML renderer for session notes.
 *
 * Safety model: every character of the input is HTML-escaped before any markup
 * is produced. The only tags that ever reach innerHTML are the whitelisted tags
 * emitted in this file; links are limited to http(s) URLs.
 *
 * Supported blocks: ATX headings (#..####), paragraphs, unordered lists,
 * ordered lists, blockquotes, fenced code blocks, horizontal rules.
 * Supported inline: `code`, **bold**, *italic* (plus __bold__ / _italic_),
 * [links](https://...) and hard line breaks inside paragraphs.
 */
import { escapeHtml } from './ui-utils';

const TOKEN_START = '\u0000';
const TOKEN_END = '\u0001';

function tokenPattern(): RegExp {
  return new RegExp(`${TOKEN_START}(\\d+)${TOKEN_END}`, 'g');
}

/** Applies emphasis to already-escaped text. Placeholder tokens are left untouched. */
function applyEmphasis(text: string): string {
  let out = text.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*(?!\s)([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^\w_])_(?!\s)([^_\n]+?)_(?![\w_])/g, '$1<em>$2</em>');
  return out;
}

function restoreTokens(text: string, tokens: readonly string[]): string {
  let out = text;
  // Tokens are not nested (link labels are built separately), but allow a few
  // passes so an inline-code token inside emphasis is still restored.
  for (let pass = 0; pass < 4; pass += 1) {
    let replaced = false;
    out = out.replace(tokenPattern(), (_match, index: string) => {
      replaced = true;
      return tokens[Number(index)] ?? '';
    });
    if (!replaced) break;
  }
  return out;
}

function renderInline(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string): string => {
    tokens.push(html);
    return `${TOKEN_START}${tokens.length - 1}${TOKEN_END}`;
  };

  let text = escapeHtml(raw.replace(/[\u0000\u0001]/g, ''));

  // Inline code first, so markdown characters inside it stay literal.
  text = text.replace(/`([^`\n]+)`/g, (_match, code: string) => stash(`<code>${code}</code>`));

  // Links: only http(s) targets; everything else stays as plain text.
  text = text.replace(/\[([^\]\n]+)\]\(([^()\s]+)\)/g, (match, label: string, href: string) => {
    if (href.includes(TOKEN_START) || href.includes(TOKEN_END)) return match;
    if (!/^https?:\/\//i.test(href)) return match;
    const safeLabel = applyEmphasis(label);
    return stash(`<a href="${href}" target="_blank" rel="noopener noreferrer">${safeLabel}</a>`);
  });

  text = applyEmphasis(text);
  text = restoreTokens(text, tokens);
  return text.replace(/\n/g, '<br />');
}

function isHorizontalRule(line: string): boolean {
  return /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function isUnorderedItem(line: string): boolean {
  return /^\s*[-*+]\s+/.test(line);
}

function isOrderedItem(line: string): boolean {
  return /^\s*\d+[.)]\s+/.test(line);
}

function isBlockquote(line: string): boolean {
  return /^\s{0,3}>\s?/.test(line);
}

function isFence(line: string): boolean {
  return /^\s*```/.test(line);
}

function isHeading(line: string): boolean {
  return /^\s{0,3}#{1,6}\s+/.test(line);
}

function isBlockStart(line: string): boolean {
  return (
    isFence(line) ||
    isHeading(line) ||
    isBlockquote(line) ||
    isHorizontalRule(line) ||
    isUnorderedItem(line) ||
    isOrderedItem(line)
  );
}

export function renderMarkdown(markdown: string): string {
  const source = typeof markdown === 'string' ? markdown.replace(/\r\n?/g, '\n') : '';
  const lines = source.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block.
    if (isFence(line)) {
      const lang = line.trim().slice(3).trim().toLowerCase();
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1; // closing fence
      const langClass = /^[a-z0-9_+-]{1,24}$/.test(lang) ? ` class="language-${lang}"` : '';
      out.push(`<pre><code${langClass}>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Blank line.
    if (/^\s*$/.test(line)) {
      i += 1;
      continue;
    }

    // Horizontal rule (checked before list items, since "- - -" is also a bullet).
    if (isHorizontalRule(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // Heading.
    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1].length, 4);
      out.push(`<h${level}>${renderInline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    // Blockquote: strip markers, then render the inner lines as blocks.
    if (isBlockquote(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && isBlockquote(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i += 1;
      }
      out.push(`<blockquote>${renderMarkdown(quoteLines.join('\n'))}</blockquote>`);
      continue;
    }

    // Unordered list.
    if (isUnorderedItem(line)) {
      const items: string[] = [];
      while (i < lines.length && isUnorderedItem(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i += 1;
      }
      out.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list.
    if (isOrderedItem(line)) {
      const startMatch = /^\s*(\d+)[.)]\s+/.exec(line);
      const start = startMatch ? Number(startMatch[1]) : 1;
      const items: string[] = [];
      while (i < lines.length && isOrderedItem(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i += 1;
      }
      const startAttr = Number.isFinite(start) && start !== 1 ? ` start="${start}"` : '';
      out.push(`<ol${startAttr}>${items.map((item) => `<li>${renderInline(item)}</li>`).join('')}</ol>`);
      continue;
    }

    // Paragraph: swallow consecutive plain lines.
    const paragraph: string[] = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    if (paragraph.length > 0) {
      out.push(`<p>${renderInline(paragraph.join('\n'))}</p>`);
    } else {
      // Defensive: a line we could not classify must still make progress.
      i += 1;
    }
  }

  return out.join('\n');
}
