import { marked } from 'marked';
import { processMediaEmbeds } from './videoEmbed.js';

const ALLOWED_TAGS = new Set([
  'a', 'blockquote', 'br', 'code', 'del', 'em', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'hr', 'li', 'ol', 'p', 'pre', 's', 'strong', 'table', 'tbody', 'td', 'th', 'thead',
  'tr', 'ul',
]);
const DROP_CONTENT_TAGS = new Set(['script', 'style', 'template', 'noscript', 'object', 'embed', 'form', 'svg', 'math']);
const MEDIA_TAGS = new Set(['audio', 'iframe', 'img', 'source', 'video']);

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[character]));

const getSafeLink = (value) => {
  try {
    const url = new URL(value);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

const getMediaReferences = (element) => {
  const references = [];
  const add = (label, value) => {
    const url = getSafeLink(value);
    if (url && !references.some((reference) => reference.url === url)) references.push({ label, url });
  };

  if (element.tagName === 'IFRAME') {
    add('Embedded media', element.getAttribute('src'));
  } else {
    add(element.tagName === 'IMG' ? 'Image' : element.tagName === 'AUDIO' ? 'Audio' : 'Video', element.getAttribute('src'));
    element.querySelectorAll('source').forEach((source) => add('Media file', source.getAttribute('src')));
  }

  return references;
};

const sanitizeMarkdownHtml = (html) => {
  const template = document.createElement('template');
  template.innerHTML = html;

  const serialize = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.nodeValue);
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const tag = node.tagName.toLowerCase();
    if (DROP_CONTENT_TAGS.has(tag)) return '';

    if (MEDIA_TAGS.has(tag)) {
      const caption = node.getAttribute('alt') || node.getAttribute('title') || '';
      return getMediaReferences(node).map(({ label: mediaLabel, url }) =>
        `<p class="media-reference">${escapeHtml(mediaLabel)}${caption ? ` (${escapeHtml(caption)})` : ''}: <a href="${escapeHtml(url)}">${escapeHtml(url)}</a></p>`
      ).join('');
    }

    const content = Array.from(node.childNodes, serialize).join('');
    if (!ALLOWED_TAGS.has(tag)) return content;

    if (tag === 'a') {
      const href = getSafeLink(node.getAttribute('href'));
      if (href) return `<a href="${escapeHtml(href)}">${content}</a>`;
    }

    return ['br', 'hr'].includes(tag) ? `<${tag}>` : `<${tag}>${content}</${tag}>`;
  };

  return Array.from(template.content.childNodes, serialize).join('');
};

const formatDate = (dateString, options) => new Date(`${dateString}T12:00:00`).toLocaleDateString(undefined, options);
const formatTime = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

export const buildJournalExportHtml = (days, year) => {
  const monthGroups = new Map();
  const orderedDays = [...(days || [])].sort((a, b) => a.date.localeCompare(b.date));

  for (const day of orderedDays) {
    const monthKey = day.date.slice(0, 7);
    if (!monthGroups.has(monthKey)) monthGroups.set(monthKey, []);
    monthGroups.get(monthKey).push(day);
  }

  const monthsHtml = Array.from(monthGroups, ([monthKey, monthDays]) => {
    const [monthYear, monthNumber] = monthKey.split('-').map(Number);
    const monthTitle = new Date(monthYear, monthNumber - 1, 1).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });

    const daysHtml = monthDays.map((day) => {
      const logs = [...(day.logs || [])].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      const goals = day.goals || [];
      const logsHtml = logs.map((log) => {
        const timestamp = log.createdAt ? `<time datetime="${escapeHtml(log.createdAt)}">${escapeHtml(formatTime(log.createdAt))}</time>` : '';
        const body = sanitizeMarkdownHtml(marked.parse(processMediaEmbeds(log.content || '')));
        return `<article class="journal-entry">${timestamp}${body}</article>`;
      }).join('\n');
      const goalsHtml = goals.length
        ? `<section class="daily-goals"><h4>Goals</h4><ul>${goals.map((goal) => `<li>${goal.completed ? '[Completed] ' : '[Incomplete] '}${escapeHtml(goal.text)}</li>`).join('')}</ul></section>`
        : '';

      return `<section class="day-entry"><h3>${escapeHtml(formatDate(day.date, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }))}</h3>${goalsHtml}${logsHtml}</section>`;
    }).join('\n');

    return `<section class="month"><h2>${escapeHtml(monthTitle)}</h2>${daysHtml}</section>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Journal Archive ${year}</title>
<style>
:root { color-scheme: light; font: 16px/1.6 Georgia, serif; color: #222; background: #f6f7f8; }
body { max-width: 850px; margin: 0 auto; padding: 2rem 1rem; }
h1, h2, h3, h4 { font-family: system-ui, sans-serif; line-height: 1.25; }
h1 { border-bottom: 2px solid #333; padding-bottom: .5rem; }
.month { margin: 2rem 0; }
.month > h2 { border-bottom: 1px solid #aaa; padding-bottom: .35rem; }
.day-entry { margin: 1.5rem 0; padding: 0 1rem 1rem; border-left: 3px solid #c99b48; background: #fff; }
.day-entry > h3 { padding-top: 1rem; }
.journal-entry { margin: 1rem 0; overflow-wrap: anywhere; }
.journal-entry time { display: block; margin-bottom: .4rem; color: #666; font: .85rem system-ui, sans-serif; }
.daily-goals { margin: 1rem 0; padding: .25rem 1rem; background: #f0f2f3; font: .9rem system-ui, sans-serif; }
.daily-goals h4 { margin-bottom: 0; }
.media-reference { padding: .5rem; background: #f0f2f3; font: .85rem system-ui, sans-serif; overflow-wrap: anywhere; }
pre { overflow-x: auto; }
a { color: #245b9e; }
@media print { :root { background: #fff; } body { max-width: none; } .day-entry { break-inside: avoid; } }
</style>
</head>
<body>
<main>
<h1>Journal Archive ${year}</h1>
<p>Entries are grouped by month and date in chronological order. Daily goals are context and are listed separately from journal entries.</p>
${monthsHtml || '<p>No journal entries were available for this year.</p>'}
</main>
</body>
</html>`;
};

export const downloadJournalExport = (days, year) => {
  const html = buildJournalExportHtml(days, year);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `journal-archive-${year}.html`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
