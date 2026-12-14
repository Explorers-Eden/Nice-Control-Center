(() => {
  'use strict';

  // The file editor in its own window (opened from Files and Configs): syntax highlighting, a form view
  // for simple configs, format checks before saving with a jump to the faulty line.

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const path = decodeURIComponent(location.hash.slice(1));
  const changes = 'BroadcastChannel' in window ? new BroadcastChannel('ncc-files') : null;

  async function api(url, body) {
    const res = await fetch(url, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NCC': '1' }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(res.status === 401 ? 'Not logged in: log in to the panel first, then open the file again.' : data.error || res.statusText);
      err.data = data;
      throw err;
    }
    return data;
  }

  const extOf = (p) => (p.match(/\.([^./]+)$/) || [])[1]?.toLowerCase() || '';

  /** CodeMirror mode by file type; anything unknown is plain text. */
  function modeFor(p) {
    const ext = extOf(p);
    if (['json', 'json5', 'mcmeta', 'jsonc'].includes(ext)) return { name: 'javascript', json: true };
    if (['js', 'mjs'].includes(ext)) return 'javascript';
    if (['yml', 'yaml'].includes(ext)) return 'yaml';
    if (ext === 'toml') return 'toml';
    if (['properties', 'cfg', 'conf', 'ini', 'lang'].includes(ext)) return 'properties';
    if (['xml', 'html', 'svg'].includes(ext)) return 'xml';
    if (['sh', 'bash'].includes(ext)) return 'shell';
    return null;
  }

  /** More fields than this make a form too long to be of use: text it is. */
  const MAX_FIELDS = 600;

  /**
   * A JSON object's fields, nested objects as sections ("tabList › dimensions"): plain values as switches, numbers
   * and text; lists of plain values one per line; anything else (lists of objects) as a small JSON box of its own.
   */
  function jsonFields(obj) {
    const fields = [];
    const walk = (o, path) => {
      const section = path.join(' › ');
      for (const [key, v] of Object.entries(o)) {
        const at = [...path, key];
        if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length) {
          walk(v, at);
        } else if (Array.isArray(v) && v.every((x) => typeof x === 'string' && x !== '' && x === x.trim() && !x.includes('\n'))) {
          fields.push({ path: at, key, section, type: 'list', of: 'string', value: v.join('\n') });
        } else if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'number')) {
          fields.push({ path: at, key, section, type: 'list', of: 'number', value: v.join('\n') });
        } else if (v && typeof v === 'object') {
          fields.push({ path: at, key, section, type: 'json', value: JSON.stringify(v, null, 2) });
        } else {
          fields.push({ path: at, key, section, type: typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? 'number' : 'text', value: v ?? '', wasNull: v === null });
        }
        if (fields.length > MAX_FIELDS) return;
      }
    };
    walk(obj, []);
    return fields;
  }

  /** Fields a form view can show: key/value lines (properties, flat TOML) or a JSON object (nested ones too). */
  function parseForm(p, text) {
    const ext = extOf(p);
    const lines = text.split('\n');
    const fields = [];
    let section = '';
    let comments = [];
    if (ext === 'json') {
      // Numbers past 15 digits (ids) lose digits in the browser: such files stay text.
      if (/[:\[,]\s*-?\d{16,}/.test(text)) return null;
      let obj;
      try {
        obj = JSON.parse(text);
      } catch (e) {
        return null;
      }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
      const found = jsonFields(obj);
      return found.length && found.length <= MAX_FIELDS ? { kind: 'json', fields: found, base: obj, indent: (text.match(/\n([ \t]+)"/) || [])[1] || '  ' } : null;
    }
    if (ext !== 'properties' && ext !== 'toml') return null;
    lines.forEach((line, i) => {
      const t = line.trim();
      if (!t) { comments = []; return; }
      if (t.startsWith('#') || t.startsWith('!')) { comments.push(t.replace(/^[#!]\s?/, '')); return; }
      if (ext === 'toml') {
        const sec = t.match(/^\[\[?([^\]]+)\]\]?$/);
        if (sec) { section = sec[1]; comments = []; return; }
        const m = line.match(/^(\s*)([A-Za-z0-9_.\-]+|"[^"]*")(\s*=\s*)(true|false|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|"(?:[^"\\]|\\.)*")(\s*(?:#.*)?)$/);
        if (m) {
          const raw = m[4];
          const type = raw === 'true' || raw === 'false' ? 'bool' : raw.startsWith('"') ? 'text' : 'number';
          fields.push({ line: i, prefix: m[1] + m[2] + m[3], suffix: m[5], key: m[2].replace(/^"|"$/g, ''), section, comment: comments.join(' '), type,
            value: type === 'bool' ? raw === 'true' : type === 'number' ? Number(raw) : JSON.parse(raw) });
        }
      } else {
        const m = line.match(/^(\s*)([^=:\s][^=:]*?)(\s*[=:]\s*)(.*)$/);
        if (m) {
          const raw = m[4];
          const type = raw === 'true' || raw === 'false' ? 'bool' : /^-?\d+(\.\d+)?$/.test(raw) ? 'number' : 'text';
          fields.push({ line: i, prefix: m[1] + m[2] + m[3], suffix: '', key: m[2], section: '', comment: comments.join(' '), type, value: type === 'bool' ? raw === 'true' : raw });
        }
      }
      comments = [];
    });
    return fields.length ? { kind: ext, fields } : null;
  }

  let cm = null;
  let original = '';
  let mode = 'text';
  let form = null;
  let editable = false;

  function note(text, ok) {
    $('ed-msg').className = 'np-form-msg ' + (ok === true ? 'ok' : ok === false ? 'error' : '');
    $('ed-msg').textContent = text;
  }

  function dirty() {
    if (!cm) return false;
    try {
      return cm.getValue() !== original || (mode === 'form' && formChanged());
    } catch (e) {
      return true;
    }
  }

  function markDirty() {
    $('ed-dirty').hidden = !dirty();
  }

  /** The form differs from how it looked when opened (a file laid out differently isn't changed by just looking). */
  function formChanged() {
    return form && fromForm() !== form.start;
  }

  function renderForm() {
    const groups = new Map();
    form.fields.forEach((f, i) => {
      const g = f.section || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push([f, i]);
    });
    $('ed-form').innerHTML = [...groups].map(([g, list]) => (g ? `<h5>${esc(g)}</h5>` : '') + list.map(([f, i]) => {
      const label = `<span>${esc(f.key)}${f.comment ? `<span class="pn-comment">${esc(f.comment)}</span>` : ''}</span>`;
      if (f.type === 'bool') return `<label class="np-form-row">${label}<span class="np-switch"><input type="checkbox" data-field="${i}" ${f.value ? 'checked' : ''} ${editable ? '' : 'disabled'}><span></span></span></label>`;
      if (f.type === 'list' || f.type === 'json') {
        const rows = Math.min(f.type === 'json' ? 14 : 8, Math.max(2, String(f.value).split('\n').length + (f.type === 'list' ? 1 : 0)));
        const hint = f.type === 'list' ? 'One per line.' : 'JSON.';
        return `<label class="np-form-row ed-wide"><span>${esc(f.key)}<span class="pn-comment">${hint}</span></span><textarea class="${f.type === 'json' ? 'ed-json' : ''}" rows="${rows}" spellcheck="false" data-field="${i}" ${editable ? '' : 'readonly'}>${esc(f.value)}</textarea></label>`;
      }
      return `<label class="np-form-row">${label}<input type="${f.type === 'number' ? 'number' : 'text'}" step="any" data-field="${i}" value="${esc(f.value)}" ${editable ? '' : 'readonly'}></label>`;
    }).join('')).join('');
  }

  /** The form's values written back into the text, keeping comments and layout. */
  function fromForm() {
    $('ed-form').querySelectorAll('[data-field]').forEach((input) => {
      const f = form.fields[Number(input.dataset.field)];
      f.value = f.type === 'bool' ? input.checked : f.type === 'number' ? (input.value === '' ? 0 : Number(input.value)) : input.value;
    });
    const text = cm.getValue();
    if (form.kind === 'json') {
      // Into a copy of the file as it was read, so key order and anything the form doesn't show stay as they are.
      const obj = structuredClone(form.base);
      for (const f of form.fields) {
        let v = f.value;
        if (f.type === 'list') {
          v = String(v).split('\n').map((x) => x.trim()).filter(Boolean);
          if (f.of === 'number') v = v.map(Number);
        } else if (f.type === 'json') {
          try {
            v = JSON.parse(v);
          } catch (e) {
            throw new Error(`${f.path.join(' › ')} isn't valid JSON: ${e.message}`);
          }
        } else if (f.type === 'text' && f.wasNull && v === '') {
          v = null;
        }
        let at = obj;
        for (const k of f.path.slice(0, -1)) at = at[k];
        at[f.path[f.path.length - 1]] = v;
      }
      return JSON.stringify(obj, null, form.indent) + (text.endsWith('\n') ? '\n' : '');
    }
    const lines = text.split('\n');
    for (const f of form.fields) {
      const token = form.kind === 'toml' && f.type === 'text' ? JSON.stringify(f.value) : String(f.value);
      lines[f.line] = f.prefix + token + f.suffix;
    }
    return lines.join('\n');
  }

  function setMode(next) {
    if (next === mode) return;
    if (next === 'form') {
      form = parseForm(path, cm.getValue());
      if (!form) return note('This file can only be edited as text right now (check it for errors).', false);
      renderForm();
      form.start = fromForm();
    } else if (form) {
      try {
        if (formChanged()) cm.setValue(fromForm());
      } catch (err) {
        return note(err.message, false);
      }
    }
    mode = next;
    $('ed-code').hidden = mode !== 'text';
    $('ed-form').hidden = mode !== 'form';
    $('ed-modes').querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    if (mode === 'text') cm.refresh();
  }

  function goToLine(line, column) {
    const pos = { line: line - 1, ch: Math.max(0, (column || 1) - 1) };
    cm.focus();
    cm.setSelection(pos, { line: pos.line, ch: pos.ch + 1 });
    cm.scrollIntoView(pos, 120);
  }

  async function save(forced) {
    if (!editable) return;
    if (mode === 'form') {
      try {
        if (formChanged()) cm.setValue(fromForm());
      } catch (err) {
        return note(err.message, false);
      }
    }
    const text = cm.getValue();
    try {
      await api('api/files/write', { path, text, force: !!forced });
      original = text;
      if (mode === 'form' && form) form.start = fromForm();
      $('ed-force').hidden = true;
      note('Saved.', true);
      markDirty();
      if (changes) changes.postMessage({ saved: path });
    } catch (err) {
      const d = err.data || {};
      note(d.line ? `Line ${d.line}${d.column ? ', column ' + d.column : ''}: ${err.message}` : err.message, false);
      $('ed-force').hidden = !d.line && !/JSON|TOML|YAML|expected|Expected/.test(err.message);
      if (d.line) {
        if (mode === 'form') setMode('text');
        goToLine(d.line, d.column);
      }
    }
  }

  async function open() {
    document.title = path.split('/').pop() + ' – Editor';
    $('ed-name').textContent = path;
    let data;
    let me;
    try {
      [data, me] = await Promise.all([api('api/files/read?path=' + encodeURIComponent(path)), api('api/me')]);
    } catch (err) {
      note(err.message, false);
      $('ed-save').hidden = true;
      return;
    }
    if (data.text === null) {
      note(`${path} isn't a text file (or is over 5 MB), so it can't be edited here. Download it instead.`, false);
      $('ed-save').hidden = true;
      return;
    }
    const perms = me.permissions || [];
    editable = perms.includes('*') || perms.includes('files.write') || (perms.includes('files.config') && data.path.startsWith('config/'));
    original = data.text;
    cm = CodeMirror($('ed-code'), {
      value: data.text,
      mode: modeFor(path),
      lineNumbers: true,
      matchBrackets: true,
      styleActiveLine: true,
      indentUnit: /\n\t/.test(data.text) ? 4 : 2,
      indentWithTabs: /\n\t/.test(data.text),
      tabSize: 4,
      readOnly: editable ? false : 'nocursor',
      lineWrapping: false,
      theme: 'ncc',
      extraKeys: {
        'Ctrl-S': () => save(false),
        'Cmd-S': () => save(false),
        Tab: (c) => (c.somethingSelected() ? c.indentSelection('add') : c.replaceSelection(c.getOption('indentWithTabs') ? '\t' : ' '.repeat(c.getOption('indentUnit')), 'end')),
      },
    });
    cm.on('change', markDirty);
    $('ed-save').hidden = !editable;
    $('ed-modes').hidden = !(() => { try { return parseForm(path, data.text); } catch (e) { return false; } })();
    $('ed-info').textContent = `${data.format || 'text'} · ${new Date(data.time).toLocaleString()}${editable ? '' : ' · read-only'}`;
    cm.focus();
  }

  $('ed-modes').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) setMode(b.dataset.mode); });
  $('ed-form').addEventListener('input', markDirty);
  $('ed-save').addEventListener('click', () => save(false));
  $('ed-force').addEventListener('click', () => { if (confirm('Save even though the file has errors? The mod may fail to load it.')) save(true); });
  $('ed-close').addEventListener('click', () => window.close());
  document.addEventListener('keydown', (e) => {
    if (mode === 'form' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      save(false);
    }
  });
  window.addEventListener('beforeunload', (e) => {
    if (dirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  if (!path) note('No file given.', false);
  else open();
})();
