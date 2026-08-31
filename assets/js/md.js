/* ============================================================
   md.js — a small, dependency-free Markdown to HTML renderer.

   Why hand-rolled? Every lesson is ONE .md file that must look
   right in two places: GitHub's file browser, and this site.
   Rather than duplicating content, the site renders the same
   Markdown at runtime. No CDN, no build step, works offline.

   Supported: ATX headings, fenced code, tables, ordered and
   unordered lists (nested), blockquotes, GitHub alerts, task
   lists, hr, images, links, bold/italic/strike/inline-code,
   autolinks, and HTML passthrough for details/div/svg blocks.
   ============================================================ */

const MD = (function () {

  /* ---------- escaping ---------- */
  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /* ---------- inline ---------- */
  function inline(s) {
    const codes = [];
    // pull inline code out first so nothing else mangles it
    s = s.replace(/`([^`]+)`/g, (_, c) => {
      codes.push(c);
      return '  C' + (codes.length - 1) + '  ';
    });

    s = esc(s);

    // images before links (they share the bracket shape)
    s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g,
      (_, alt, src, title) =>
        `<img src="${src}" alt="${alt}"${title ? ` title="${title}"` : ''} loading="lazy">`);

    // links
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, txt, href, title) => {
      const ext = /^https?:\/\//.test(href);
      return `<a href="${href}"${title ? ` title="${title}"` : ''}` +
             `${ext ? ' target="_blank" rel="noopener noreferrer"' : ''}>${txt}</a>`;
    });

    // bare autolinks
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g,
      (m, pre, url) => `${pre}<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);

    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?![*\w])/g, '$1<em>$2</em>');
    s = s.replace(/(^|[^_\w])_([^_\n]+)_(?![_\w])/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');

    // restore code spans
    s = s.replace(/ {2}C(\d+) {2}/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
    return s;
  }

  /* ---------- code block with copy button ---------- */
  let cbSeq = 0;
  function codeBlock(lang, body) {
    const id = 'cb' + (cbSeq++);
    const label = lang || 'text';
    return `<div class="codeblock" data-lang="${esc(label)}">` +
             `<span class="lang">${esc(label)}</span>` +
             `<button class="copy" data-copy="${id}" type="button">Copy</button>` +
             `<pre><code id="${id}" class="language-${esc(label)}">${esc(body)}</code></pre>` +
           `</div>`;
  }

  /* ---------- alerts: GitHub [!NOTE] style ---------- */
  const ALERT_ICON = {
    NOTE: '&#9432;', TIP: '&#128161;', IMPORTANT: '&#10024;',
    WARNING: '&#9888;', CAUTION: '&#128721;'
  };

  /* ---------- list parsing (handles nesting by indent) ---------- */
  function parseList(lines, start) {
    const first = lines[start];
    const m = first.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
    const baseIndent = m[1].length;
    const ordered = /\d/.test(m[2]);
    const items = [];
    let i = start;
    let isTask = false;

    // a marker only continues THIS list if it is the same kind (bullet vs number)
    const sameKind = mk => /\d/.test(mk) === ordered;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        const nxt = lines[i + 1];
        const nm = nxt && nxt.match(/^(\s*)([-*+]|\d+[.)])\s+/);
        const continues = (nm && (nm[1].length > baseIndent || sameKind(nm[2]))) ||
                          (nxt && /^\s{2,}\S/.test(nxt));
        if (continues) { i++; continue; }
        break;
      }
      const im = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
      if (im && im[1].length === baseIndent && !sameKind(im[2])) break;  // list kind switched
      if (im && im[1].length === baseIndent) {
        items.push({ text: [im[3]], children: [] });
        i++;
      } else if (im && im[1].length > baseIndent) {
        const sub = parseList(lines, i);
        if (items.length) items[items.length - 1].children.push(sub.html);
        i = sub.next;
      } else if (/^\s{2,}\S/.test(line) && items.length) {
        items[items.length - 1].text.push(line.trim());   // lazy continuation
        i++;
      } else {
        break;
      }
    }

    const body = items.map(it => {
      let txt = it.text.join(' ');
      const task = txt.match(/^\[([ xX])\]\s+(.*)$/);
      if (task) {
        isTask = true;
        const checked = task[1].toLowerCase() === 'x';
        txt = `<input type="checkbox" disabled${checked ? ' checked' : ''}> ${inline(task[2])}`;
      } else {
        txt = inline(txt);
      }
      return `<li>${txt}${it.children.join('')}</li>`;
    }).join('');

    const tag = ordered ? 'ol' : 'ul';
    const listCls = isTask ? ' class="task-list"' : '';
    return { html: `<${tag}${listCls}>${body}</${tag}>`, next: i };
  }

  /* ---------- tables ---------- */
  function parseTable(lines, start) {
    const rows = [];
    let i = start;
    while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
    if (rows.length < 2 || !/^\s*\|[\s:|-]+\|?\s*$/.test(rows[1])) return null;

    const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    const aligns = cells(rows[1]).map(c =>
      c.startsWith(':') && c.endsWith(':') ? 'center' :
      c.endsWith(':') ? 'right' : 'left');
    const al = n => aligns[n] && aligns[n] !== 'left' ? ` style="text-align:${aligns[n]}"` : '';

    const head = '<tr>' + cells(rows[0]).map((c, n) => `<th${al(n)}>${inline(c)}</th>`).join('') + '</tr>';
    const body = rows.slice(2).map(r =>
      '<tr>' + cells(r).map((c, n) => `<td${al(n)}>${inline(c)}</td>`).join('') + '</tr>').join('');

    return { html: `<div class="tablewrap"><table><thead>${head}</thead><tbody>${body}</tbody></table></div>`, next: i };
  }

  function slugify(s) {
    return s.toLowerCase().replace(/`/g, '')
            .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
            .replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');
  }

  /* Apply inline Markdown while leaving existing HTML tags untouched.
     <summary> text is authored as HTML (<strong>…</strong>) mixed with inline
     Markdown (`code`, **bold**), so it can be neither escaped wholesale nor
     passed through raw. Tags are parked behind a private-use sentinel that
     cannot occur in the source, then restored. */
  function inlineKeepTags(s) {
    const SENT = '\uE000';
    const tags = [];
    s = s.replace(/<[^>]+>/g, (m) => {
      tags.push(m);
      return SENT + (tags.length - 1) + SENT;
    });
    s = inline(s);
    return s.replace(new RegExp(SENT + '(\\d+)' + SENT, 'g'), (_, n) => tags[+n]);
  }

  /* ---------- main block loop ---------- */
  function render(src) {
    const lines = src.replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) { i++; continue; }

      // fenced code
      const fence = line.match(/^(\s*)(```+|~~~+)\s*([\w+-]*)\s*$/);
      if (fence) {
        const closeRe = fence[2][0] === '`' ? /^\s*```/ : /^\s*~~~/;
        const body = [];
        i++;
        while (i < lines.length && !closeRe.test(lines[i])) { body.push(lines[i]); i++; }
        i++; // consume closing fence
        out.push(codeBlock(fence[3], body.join('\n')));
        continue;
      }

      // horizontal rule
      if (isHr(line)) { out.push('<hr>'); i++; continue; }

      // heading
      const h = line.match(/^(#{1,6})\s+(.*?)\s*#*$/);
      if (h) {
        out.push(`<h${h[1].length} id="${slugify(h[2])}">${inline(h[2])}</h${h[1].length}>`);
        i++; continue;
      }

      /* <details> — the collapsible answer blocks.
         These must be consumed up to their MATCHING </details>, not up to the
         next blank line: the body is separated from the summary by a blank
         line, so stopping there would emit an unclosed <details> and every
         subsequent block would nest inside it.
         The body between the tags is real Markdown and is rendered as such. */
      if (/^\s*<details\b/i.test(line)) {
        const buf = [];
        let depth = 0;
        while (i < lines.length) {
          const l = lines[i];
          depth += (l.match(/<details\b/gi) || []).length;
          depth -= (l.match(/<\/details\s*>/gi) || []).length;
          buf.push(l);
          i++;
          if (depth <= 0) break;          // matching close found
        }

        let inner = buf.join('\n')
          .replace(/^\s*<details\b[^>]*>/i, '')
          .replace(/<\/details\s*>\s*$/i, '');

        // the summary may sit on the opening line or on its own line
        let summary = '';
        inner = inner.replace(/\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i, (m, s) => {
          summary = s;
          return '';
        });

        out.push(
          '<details>' +
          (summary ? '<summary>' + inlineKeepTags(summary) + '</summary>' : '') +
          render(inner) +
          '</details>'
        );
        continue;
      }

      // any other raw HTML block: pass through until a blank line
      if (/^\s*<(div|svg|table|p|iframe|section|figure|br|img|kbd|sup|video|a|span|h[1-6])\b/i.test(line)) {
        const buf = [];
        while (i < lines.length && lines[i].trim() !== '') { buf.push(lines[i]); i++; }
        out.push(buf.join('\n'));
        continue;
      }

      // table
      if (/^\s*\|/.test(line)) {
        const t = parseTable(lines, i);
        if (t) { out.push(t.html); i = t.next; continue; }
      }

      // blockquote / alert
      if (/^\s*>/.test(line)) {
        const buf = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) {
          buf.push(lines[i].replace(/^\s*>\s?/, '')); i++;
        }
        const alert = buf[0] && buf[0].match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
        if (alert) {
          const kind = alert[1].toUpperCase();
          out.push(
            `<div class="alert alert-${kind.toLowerCase()}">` +
              `<div class="alert-title"><span aria-hidden="true">${ALERT_ICON[kind]}</span>${kind}</div>` +
              render(buf.slice(1).join('\n')) +
            `</div>`);
        } else {
          out.push(`<blockquote>${render(buf.join('\n'))}</blockquote>`);
        }
        continue;
      }

      // list
      if (/^(\s*)([-*+]|\d+[.)])\s+/.test(line)) {
        const l = parseList(lines, i);
        out.push(l.html); i = l.next; continue;
      }

      // paragraph
      const para = [];
      while (i < lines.length && lines[i].trim() &&
             !/^\s*(#{1,6}\s|>|```|~~~|\||([-*+]|\d+[.)])\s)/.test(lines[i]) &&
             !/^\s*<(details|div|svg|table|iframe|section|figure)\b/i.test(lines[i]) &&
             !isHr(lines[i])) {
        para.push(lines[i]); i++;
      }
      if (para.length) out.push(`<p>${inline(para.join('\n')).replace(/\n/g, '<br>')}</p>`);
      else i++;
    }

    return out.join('\n');
  }

  function isHr(line) {
    const t = line.trim();
    return /^-{3,}$/.test(t) || /^\*{3,}$/.test(t) || /^_{3,}$/.test(t);
  }

  /* ---------- extract headings for the sidebar TOC ---------- */
  function toc(src) {
    const items = [];
    let inFence = false;
    src.split('\n').forEach(line => {
      if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; return; }
      if (inFence) return;
      const h = line.match(/^(#{2,3})\s+(.*?)\s*#*$/);
      if (!h) return;
      const text = h[2].replace(/[`*_]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
      items.push({ level: h[1].length, text, slug: slugify(h[2]) });
    });
    return items;
  }

  /* ---------- first H1 = page title ---------- */
  function title(src) {
    const m = src.match(/^#\s+(.*)$/m);
    return m ? m[1].replace(/[`*_]/g, '') : '';
  }

  return { render, toc, title, inline, esc, slugify };
})();

if (typeof module !== 'undefined') module.exports = MD;
