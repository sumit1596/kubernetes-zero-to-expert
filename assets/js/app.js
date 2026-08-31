/* ============================================================================
   app.js — shared chrome and behaviour for every page.

   Loaded by all 15 pages, so anything added here upgrades the whole guide:
   the ambient background, the top bar, the ⌘K command palette, scroll-reveal
   animation, cursor spotlights, code highlighting and copy buttons.

   No dependencies. No build step.
   ========================================================================== */


/* ==========================================================================
   THEME  —  dark (default) · light · system
   ========================================================================== */

const Theme = {
  KEY: 'kzx-theme',
  order: ['dark', 'light', 'system'],

  get() { try { return localStorage.getItem(Theme.KEY) || 'system'; } catch (e) { return 'system'; } },

  set(v) {
    try {
      if (v === 'system') localStorage.removeItem(Theme.KEY);
      else localStorage.setItem(Theme.KEY, v);
    } catch (e) {}
    Theme.apply();
  },

  apply() {
    const v = Theme.get();
    const r = document.documentElement;
    if (v === 'system') r.removeAttribute('data-theme');
    else r.setAttribute('data-theme', v);

    document.querySelectorAll('[data-theme-toggle]').forEach((b) => {
      b.innerHTML = Theme.icon(v) + '<span class="sr">Theme: ' + v + '</span>';
      b.title = 'Theme: ' + v + ' (click to cycle)';
      b.setAttribute('aria-label', 'Theme: ' + v + '. Click to cycle.');
    });
  },

  /* what the browser is actually showing right now */
  effective() {
    const v = Theme.get();
    if (v !== 'system') return v;
    return mediaMatches('(prefers-color-scheme: light)') ? 'light' : 'dark';
  },

  cycle() {
    const i = Theme.order.indexOf(Theme.get());
    Theme.set(Theme.order[(i + 1) % Theme.order.length]);
  },

  icon(v) {
    if (v === 'dark') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
    }
    if (v === 'light') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4" width="19" height="13" rx="2"/><path d="M8 20.5h8"/></svg>';
  }
};
Theme.apply();


/* ==========================================================================
   PROGRESS  —  which lessons has this reader finished
   ========================================================================== */

const Progress = {
  KEY: 'kzx-progress',
  all() {
    try { return JSON.parse(localStorage.getItem(Progress.KEY) || '{}'); }
    catch (e) { return {}; }
  },
  has(id) { return !!Progress.all()[id]; },
  set(id, done) {
    const m = Progress.all();
    if (done) m[id] = Date.now(); else delete m[id];
    try { localStorage.setItem(Progress.KEY, JSON.stringify(m)); } catch (e) {}
  },
  toggle(id) { const d = !Progress.has(id); Progress.set(id, d); return d; },
  count() { return Object.keys(Progress.all()).length; },
  reset() { try { localStorage.removeItem(Progress.KEY); } catch (e) {} }
};


/* ==========================================================================
   PATHS
   ========================================================================== */

function rootPrefix() { return document.documentElement.getAttribute('data-root') || ''; }
function url(p) { return rootPrefix() + p; }

/* This file's own cache-busting stamp, reused for anything loaded later at
   runtime so a dynamic import cannot pick up a stale cached copy. */
const ASSET_V = (function () {
  try {
    const src = document.currentScript && document.currentScript.src;
    const m = src && src.match(/[?&]v=([a-f0-9]+)/);
    return m ? '?v=' + m[1] : '';
  } catch (e) { return ''; }
})();


/* ==========================================================================
   DEFENSIVE HELPERS

   Progressive enhancement must never break the page it is enhancing. Every
   optional feature runs through safe(), so one unsupported API can only cost
   you that one feature — never the page's own scripts, which run after
   mountTopbar() and would otherwise be killed by a single throw.
   ========================================================================== */

/** matchMedia that degrades to false instead of throwing. */
function mediaMatches(query) {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  } catch (e) { return false; }
}

/** Run an enhancement; log and continue if it fails. */
function safe(label, fn) {
  try { fn(); }
  catch (e) {
    if (window.console && console.warn) console.warn('[ui] ' + label + ' skipped:', e.message);
  }
}

/**
 * Fetch a text file, falling back to XMLHttpRequest where fetch() is absent.
 * Always returns a promise so callers have one code path.
 */
function loadText(path) {
  if (typeof fetch === 'function') {
    return fetch(path).then((r) => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }
  return new Promise((resolve, reject) => {
    try {
      const x = new XMLHttpRequest();
      x.open('GET', path, true);
      x.onload = () => {
        // status 0 is what file:// returns on success
        if ((x.status >= 200 && x.status < 300) || x.status === 0) resolve(x.responseText);
        else reject(new Error('HTTP ' + x.status));
      };
      x.onerror = () => reject(new Error('network error'));
      x.send();
    } catch (e) {
      reject(new Error('no fetch or XMLHttpRequest available'));
    }
  });
}


/* ==========================================================================
   AMBIENT BACKGROUND
   ========================================================================== */

function mountAmbient() {
  if (document.querySelector('.ambient')) return;
  const el = document.createElement('div');
  el.className = 'ambient';
  el.setAttribute('aria-hidden', 'true');
  document.body.prepend(el);
}


/* ==========================================================================
   TOP BAR
   ========================================================================== */

function helmSVG() {
  return '<svg class="helm" viewBox="0 0 32 32" fill="none" aria-hidden="true">' +
    '<circle cx="16" cy="16" r="13" stroke="currentColor" stroke-width="2" opacity=".3"/>' +
    '<circle cx="16" cy="16" r="4.4" fill="currentColor"/>' +
    '<g stroke="currentColor" stroke-width="2.3" stroke-linecap="round">' +
      '<path d="M16 3.4v5.6"/><path d="M16 23v5.6"/>' +
      '<path d="M3.4 16h5.6"/><path d="M23 16h5.6"/>' +
      '<path d="M7.1 7.1l4 4"/><path d="M20.9 20.9l4 4"/>' +
      '<path d="M24.9 7.1l-4 4"/><path d="M11.1 20.9l-4 4"/>' +
    '</g></svg>';
}

function mountTopbar(active) {
  mountAmbient();

  const r = rootPrefix();
  const links = [
    ['Curriculum',  r + 'index.html#curriculum',  'curriculum', false],
    ['Playground',  r + 'interactive/index.html',  'interactive', false],
    ['Labs',        r + 'labs/README.md',          'labs', true],
    ['Quizzes',     r + 'quizzes/index.html',      'quizzes', false],
    ['Reference',   r + 'reference/cheatsheet.md', 'reference', true],
  ];

  const el = document.createElement('header');
  el.className = 'topbar';
  el.innerHTML =
    '<div class="topbar-inner">' +
      '<a class="brand" href="' + r + 'index.html">' +
        helmSVG() +
        '<span class="brand-text">Kubernetes<span style="opacity:.5"> / </span>Zero to Expert</span>' +
      '</a>' +
      '<nav class="topnav" aria-label="Main">' +
        links.map((l) =>
          '<a href="' + l[1] + '"' +
          (l[2] === active ? ' class="active"' : (l[3] ? ' class="hide-sm"' : '')) +
          '>' + l[0] + '</a>').join('') +
        '<button class="kbtn" id="cmdk-open" type="button" aria-label="Search (Command K)">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">' +
            '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>' +
          '<span class="kbtn-label">Search</span>' +
          '<kbd>' + (isMac() ? '⌘' : 'Ctrl') + 'K</kbd>' +
        '</button>' +
        '<button class="iconbtn" data-theme-toggle type="button"></button>' +
      '</nav>' +
      '<div class="progressbar" id="readbar"></div>' +
    '</div>';

  document.body.prepend(el);

  el.querySelector('[data-theme-toggle]').addEventListener('click', Theme.cycle);
  el.querySelector('#cmdk-open').addEventListener('click', () => CommandPalette.open());
  Theme.apply();

  // subtle elevation once scrolled
  const onScroll = () => el.classList.toggle('scrolled', window.scrollY > 8);
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // skip link for keyboard users
  if (!document.querySelector('.skip')) {
    const skip = document.createElement('a');
    skip.className = 'skip';
    skip.href = '#main';
    skip.textContent = 'Skip to content';
    document.body.prepend(skip);
  }

  safe('command palette', CommandPalette.init);
  safe('scroll reveal',    wireReveal);
  safe('spotlight',        wireSpotlight);
  safe('copy buttons',     wireCopyButtons);
  safe('highlighting',     highlightAll);
}

function isMac() {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}


/* ==========================================================================
   FOOTER
   ========================================================================== */

function mountFooter() {
  if (document.querySelector('footer.site')) return;
  const r = rootPrefix();
  const el = document.createElement('footer');
  el.className = 'site';
  el.innerHTML =
    '<div class="wrap">' +
      '<div>' +
        '<strong style="color:var(--text)">Kubernetes: Zero to Expert</strong><br>' +
        'An open study guide. Built to be read, run, and forked.' +
      '</div>' +
      '<div style="display:flex;gap:20px;flex-wrap:wrap">' +
        '<a href="' + r + 'index.html">Home</a>' +
        '<a href="' + r + 'interactive/index.html">Playground</a>' +
        '<a href="' + r + 'reference/glossary.md">Glossary</a>' +
        '<a href="' + r + 'manifests/README.md">Manifests</a>' +
        '<a href="' + r + 'README.md">About</a>' +
      '</div>' +
    '</div>';
  document.body.appendChild(el);
  safe('scroll reveal', wireReveal);
}


/* ==========================================================================
   COMMAND PALETTE  (⌘K / Ctrl+K)
   ========================================================================== */

const CommandPalette = {
  items: null,
  sel: 0,
  shown: [],
  built: false,

  init() {
    if (CommandPalette.built) return;
    CommandPalette.built = true;

    const back = document.createElement('div');
    back.className = 'cmdk-backdrop';
    back.id = 'cmdk-backdrop';

    const box = document.createElement('div');
    box.className = 'cmdk';
    box.id = 'cmdk';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'Search the guide');
    box.innerHTML =
      '<div class="cmdk-input">' +
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">' +
          '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>' +
        '<input type="text" id="cmdk-q" placeholder="Search lessons, simulators, labs…" ' +
               'autocomplete="off" spellcheck="false" aria-controls="cmdk-list">' +
        '<kbd>Esc</kbd>' +
      '</div>' +
      '<div class="cmdk-list" id="cmdk-list" role="listbox"></div>' +
      '<div class="cmdk-foot">' +
        '<span><kbd>↑</kbd><kbd>↓</kbd> navigate</span>' +
        '<span><kbd>↵</kbd> open</span>' +
        '<span><kbd>Esc</kbd> close</span>' +
      '</div>';

    document.body.appendChild(back);
    document.body.appendChild(box);

    back.addEventListener('click', CommandPalette.close);

    const q = box.querySelector('#cmdk-q');
    q.addEventListener('input', () => CommandPalette.render(q.value));
    q.addEventListener('keydown', CommandPalette.onKey);

    // global shortcut
    document.addEventListener('keydown', (e) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); CommandPalette.toggle(); return; }
      if (e.key === 'Escape' && document.getElementById('cmdk').classList.contains('open')) {
        CommandPalette.close();
      }
      // "/" opens search too, unless the user is typing
      if (e.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
        e.preventDefault(); CommandPalette.open();
      }
    });
  },

  /* Build the index. curriculum.js is only present on index/lesson pages, so
     inject it on demand — that way every page gets a full-fidelity palette. */
  ensureItems() {
    if (CommandPalette.items) return Promise.resolve(CommandPalette.items);

    const build = () => {
      const r = rootPrefix();
      const out = [];

      if (typeof LESSONS !== 'undefined') {
        LESSONS.forEach((l, i) => {
          const lv = typeof levelOf === 'function' ? levelOf(l.lvl) : { name: l.lvl };
          out.push({
            group: 'Lessons',
            icon: String(i + 1),
            title: l.title,
            sub: lv.name + ' · ' + l.min + ' min · ' + (l.tags || []).join(', '),
            hay: (l.title + ' ' + l.desc + ' ' + (l.tags || []).join(' ')).toLowerCase(),
            href: r + 'lesson.html?id=' + l.id
          });
        });
      }

      [
        ['Cluster Simulator',  'architecture.html',  'kubectl apply, six control loops'],
        ['Pod Lifecycle',      'pod-lifecycle.html', 'every stage, plus the shutdown race'],
        ['Packet Journey',     'networking.html',    'nine hops, 404 vs 503 vs 502'],
        ['Scheduler',          'scheduler.html',     'filter and score, FailedScheduling'],
        ['Probes',             'probes.html',        'liveness vs readiness on a timeline'],
        ['Rollouts',           'rollout.html',       'maxSurge, maxUnavailable, stalling'],
        ['HPA',                'hpa.html',           'the scaling formula, live'],
        ['Storage',            'storage.html',       'PVC binding and its four failures'],
        ['RBAC Explorer',      'rbac.html',          'can-i, with a permission matrix'],
        ['Debugging Trainer',  'troubleshoot.html',  'ten real failures to diagnose']
      ].forEach((s) => out.push({
        group: 'Simulators', icon: '▶', title: s[0], sub: s[2],
        hay: (s[0] + ' ' + s[2] + ' simulator playground').toLowerCase(),
        href: r + 'interactive/' + s[1]
      }));

      [
        ['Hands-On Labs',      'labs/README.md',            '12 labs + 4 mini-projects'],
        ['Debugging Practice', 'labs/debugging-practice.md','15 broken clusters'],
        ['Quizzes',            'quizzes/index.html',        '60 questions across 4 levels'],
        ['kubectl Cheat Sheet','reference/cheatsheet.md',   'grouped by what you are doing'],
        ['Glossary',           'reference/glossary.md',     '180 terms in plain English'],
        ['Runnable Manifests', 'manifests/README.md',       '73 commented objects'],
        ['Case Study',         'case-study/README.md',      'a 279-service platform'],
        ['All Lessons',        'index.html',                'the full curriculum']
      ].forEach((x) => out.push({
        group: 'Reference', icon: '◆', title: x[0], sub: x[2],
        hay: (x[0] + ' ' + x[2]).toLowerCase(),
        href: r + x[1]
      }));

      CommandPalette.items = out;
      return out;
    };

    if (typeof LESSONS !== 'undefined') return Promise.resolve(build());

    return new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = rootPrefix() + 'assets/js/curriculum.js' + ASSET_V;
      s.onload = () => resolve(build());
      s.onerror = () => resolve(build());   // still useful without lessons
      document.head.appendChild(s);
    });
  },

  toggle() {
    document.getElementById('cmdk').classList.contains('open')
      ? CommandPalette.close() : CommandPalette.open();
  },

  open() {
    CommandPalette.ensureItems().then(() => {
      document.getElementById('cmdk-backdrop').classList.add('open');
      const box = document.getElementById('cmdk');
      box.classList.add('open');
      const q = document.getElementById('cmdk-q');
      q.value = '';
      CommandPalette.render('');
      setTimeout(() => q.focus(), 40);
      document.body.style.overflow = 'hidden';
    });
  },

  close() {
    document.getElementById('cmdk-backdrop').classList.remove('open');
    document.getElementById('cmdk').classList.remove('open');
    document.body.style.overflow = '';
  },

  /* subsequence match, so "crshlp" finds "CrashLoopBackOff" */
  score(hay, q) {
    if (!q) return 0;
    const idx = hay.indexOf(q);
    if (idx !== -1) return 1000 - idx;
    let h = 0, matched = 0;
    for (let i = 0; i < q.length; i++) {
      const c = q[i];
      const at = hay.indexOf(c, h);
      if (at === -1) return -1;
      matched += 1;
      h = at + 1;
    }
    return matched * 2;
  },

  render(query) {
    const q = (query || '').trim().toLowerCase();
    const list = document.getElementById('cmdk-list');
    let items = CommandPalette.items || [];

    if (q) {
      const GROUPS = ['Lessons', 'Simulators', 'Reference'];
      items = items
        .map((it) => ({ it, s: CommandPalette.score(it.hay, q) }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 40)
        // keep each group contiguous so its header is emitted once, while
        // preserving relevance order inside the group
        .sort((a, b) => GROUPS.indexOf(a.it.group) - GROUPS.indexOf(b.it.group))
        .map((x) => x.it);
    } else {
      items = items.slice(0, 12);
    }

    CommandPalette.shown = items;
    CommandPalette.sel = 0;

    if (!items.length) {
      list.innerHTML = '<div class="cmdk-empty">No matches for “' + escHtml(query) + '”</div>';
      return;
    }

    let html = '', lastGroup = null;
    items.forEach((it, i) => {
      if (it.group !== lastGroup) {
        html += '<div class="cmdk-group">' + it.group + '</div>';
        lastGroup = it.group;
      }
      html +=
        '<button class="cmdk-item' + (i === 0 ? ' sel' : '') + '" role="option" data-i="' + i + '">' +
          '<span class="cmdk-ico">' + escHtml(it.icon) + '</span>' +
          '<span class="cmdk-body">' +
            '<span class="cmdk-title">' + mark(it.title, q) + '</span>' +
            '<span class="cmdk-sub">' + escHtml(it.sub) + '</span>' +
          '</span>' +
        '</button>';
    });
    list.innerHTML = html;

    list.querySelectorAll('.cmdk-item').forEach((b) => {
      b.addEventListener('click', () => CommandPalette.go(+b.dataset.i));
      b.addEventListener('mousemove', () => CommandPalette.select(+b.dataset.i));
    });
  },

  select(i) {
    const items = document.querySelectorAll('.cmdk-item');
    if (!items.length) return;
    CommandPalette.sel = Math.max(0, Math.min(items.length - 1, i));
    items.forEach((b, n) => b.classList.toggle('sel', n === CommandPalette.sel));
    const cur = items[CommandPalette.sel];
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  },

  go(i) {
    const it = CommandPalette.shown[i];
    if (it) location.href = it.href;
  },

  onKey(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); CommandPalette.select(CommandPalette.sel + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); CommandPalette.select(CommandPalette.sel - 1); }
    else if (e.key === 'Enter') { e.preventDefault(); CommandPalette.go(CommandPalette.sel); }
  }
};

function mark(text, q) {
  const t = escHtml(text);
  if (!q) return t;
  const i = t.toLowerCase().indexOf(q);
  if (i === -1) return t;
  return t.slice(0, i) + '<mark>' + t.slice(i, i + q.length) + '</mark>' + t.slice(i + q.length);
}


/* ==========================================================================
   SCROLL REVEAL
   ========================================================================== */

let revealObserver = null;

function wireReveal() {
  if (!('IntersectionObserver' in window)) return;
  if (mediaMatches('(prefers-reduced-motion: reduce)')) return;

  if (!revealObserver) {
    revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((en) => {
        if (en.isIntersecting) {
          en.target.classList.add('in');
          revealObserver.unobserve(en.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.04 });
  }

  // auto-stagger cards inside a grid
  document.querySelectorAll('.grid').forEach((g) => {
    Array.from(g.children).forEach((c, i) => {
      if (c.dataset.revealed) return;
      c.dataset.revealed = '1';
      c.classList.add('reveal');
      c.style.setProperty('--d', Math.min(i * 45, 320) + 'ms');
      revealObserver.observe(c);
    });
  });

  document.querySelectorAll('.sec-head, .demo, .stats').forEach((n) => {
    if (n.dataset.revealed) return;
    n.dataset.revealed = '1';
    n.classList.add('reveal');
    revealObserver.observe(n);
  });
}


/* ==========================================================================
   CURSOR SPOTLIGHT ON CARDS
   ========================================================================== */

function wireSpotlight() {
  if (mediaMatches('(hover: none)')) return;
  document.addEventListener('mousemove', (e) => {
    const card = e.target.closest && e.target.closest('.card');
    if (!card) return;
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    card.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, { passive: true });
}


/* ==========================================================================
   CODE — copy buttons and lightweight highlighting
   ========================================================================== */

function wireCopyButtons(scope) {
  (scope || document).querySelectorAll('.copy[data-copy]').forEach((btn) => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = '1';
    btn.addEventListener('click', () => {
      const code = document.getElementById(btn.dataset.copy);
      if (!code) return;
      const text = code.textContent;                 // survives highlighting
      const done = () => {
        btn.textContent = 'Copied';
        btn.classList.add('done');
        toast('Copied to clipboard');
        setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('done'); }, 1600);
      };
      const fallback = () => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;opacity:0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { btn.textContent = 'Ctrl+C'; }
        document.body.removeChild(ta);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else fallback();
    });
  });
}

/* A deliberately small tokenizer. It runs on textContent and rebuilds escaped
   HTML, so it cannot introduce markup from the source. */
const HL = {
  keywords: {
    bash: /\b(kubectl|helm|docker|kind|minikube|git|curl|wget|echo|export|sudo|apt-get|for|do|done|while|if|then|fi|else|cd|sleep|awk|grep|sed|cat|sort|uniq|head|tail|xargs|python3|npm|terraform|velero|trivy|argocd|flux|stern|k9s|jq|yq)\b/,
    yaml:   /\b(true|false|null|~)\b/,
    python: /\b(def|class|return|import|from|if|elif|else|for|while|try|except|finally|with|as|raise|yield|lambda|global|None|True|False|async|await|pass|break|continue)\b/,
    go:     /\b(func|package|import|type|struct|interface|return|if|else|for|range|var|const|go|defer|chan|select|switch|case|nil|true|false)\b/,
    json:   /\b(true|false|null)\b/,
    hcl:    /\b(resource|module|variable|output|provider|data|locals|terraform|for_each|count|depends_on|true|false)\b/,
    promql: /\b(rate|irate|sum|avg|max|min|count|by|without|increase|histogram_quantile|quantile_over_time|max_over_time|avg_over_time|topk|bottomk|offset|and|or|unless)\b/,
    dockerfile: /\b(FROM|RUN|CMD|LABEL|EXPOSE|ENV|ADD|COPY|ENTRYPOINT|VOLUME|USER|WORKDIR|ARG|ONBUILD|HEALTHCHECK|SHELL|AS)\b/
  },

  lang(cls) {
    const m = /language-([\w+-]+)/.exec(cls || '');
    if (!m) return 'text';
    const l = m[1].toLowerCase();
    if (l === 'sh' || l === 'shell' || l === 'console') return 'bash';
    if (l === 'yml') return 'yaml';
    if (l === 'py') return 'python';
    if (l === 'tf') return 'hcl';
    if (l === 'js' || l === 'ts') return 'go';       // close enough for keywords
    return l;
  },

  run(text, lang) {
    const kw = HL.keywords[lang];
    const parts = [];

    // one pass: comment | string | yaml-key | number | keyword
    const master = new RegExp(
      '(#[^\\n]*|//[^\\n]*)' +                              // 1 comment
      '|("(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\')' +  // 2 string
      '|(^[ \\t-]*[\\w.\\-/]+(?=:(?:\\s|$)))' +             // 3 yaml key
      '|(\\b\\d+(?:\\.\\d+)?(?:[a-zA-Z%]{1,4})?\\b)' +      // 4 number w/ unit
      (kw ? '|(' + kw.source + ')' : ''),                   // 5 keyword
      'gm'
    );

    let last = 0, m;
    while ((m = master.exec(text)) !== null) {
      if (m.index > last) parts.push(escHtml(text.slice(last, m.index)));
      const cls = m[1] ? 'tok-com' : m[2] ? 'tok-str' : m[3] ? 'tok-fld'
                : m[4] ? 'tok-num' : 'tok-key';
      parts.push('<span class="' + cls + '">' + escHtml(m[0]) + '</span>');
      last = m.index + m[0].length;
      if (m[0].length === 0) master.lastIndex++;            // guard
    }
    parts.push(escHtml(text.slice(last)));
    return parts.join('');
  }
};

function highlightAll(scope) {
  (scope || document).querySelectorAll('.codeblock pre > code').forEach((code) => {
    if (code.dataset.hl) return;
    code.dataset.hl = '1';
    const lang = HL.lang(code.className);
    if (lang === 'text') return;
    try { code.innerHTML = HL.run(code.textContent, lang); }
    catch (e) { /* leave the plain text alone */ }
  });
}


/* ==========================================================================
   READING PROGRESS
   ========================================================================== */

function wireReadingBar() {
  const bar = document.getElementById('readbar');
  if (!bar) return;
  const upd = () => {
    const h = document.documentElement;
    const max = h.scrollHeight - h.clientHeight;
    bar.style.width = (max > 0 ? (h.scrollTop / max) * 100 : 0) + '%';
  };
  window.addEventListener('scroll', upd, { passive: true });
  window.addEventListener('resize', upd);
  upd();
}


/* ==========================================================================
   TOAST
   ========================================================================== */

let toastTimer = null;
function toast(msg) {
  let t = document.querySelector('.toast');
  if (!t) {
    t = document.createElement('div');
    t.className = 'toast';
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
  }
  t.textContent = msg;
  requestAnimationFrame(() => t.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1900);
}


/* ==========================================================================
   HELPERS
   ========================================================================== */

function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}

function escHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
                  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}
