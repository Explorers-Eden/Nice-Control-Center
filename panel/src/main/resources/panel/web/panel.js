(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Minecraft text with § codes as HTML, like the game shows it: the 16 colours, bold, italic, underlined, struck through; §r resets, §k is left out. */
  const MC_COLORS = { 0: '#000000', 1: '#0000AA', 2: '#00AA00', 3: '#00AAAA', 4: '#AA0000', 5: '#AA00AA', 6: '#FFAA00', 7: '#AAAAAA',
    8: '#555555', 9: '#5555FF', a: '#55FF55', b: '#55FFFF', c: '#FF5555', d: '#FF55FF', e: '#FFFF55', f: '#FFFFFF' };
  const MC_STYLES = { l: 'font-weight:800', o: 'font-style:italic', n: 'text-decoration:underline', m: 'text-decoration:line-through' };
  function mcHtml(text) {
    let out = '';
    let open = 0;
    for (const part of String(text ?? '').split(/(\u00a7[0-9a-fk-or])/i)) {
      const code = /^\u00a7([0-9a-fk-or])$/i.exec(part);
      if (!code) {
        out += esc(part);
        continue;
      }
      const c = code[1].toLowerCase();
      if (MC_COLORS[c] || c === 'r') {
        // A colour (or reset) ends the formatting before it, like in the game.
        out += '</span>'.repeat(open);
        open = 0;
        if (MC_COLORS[c]) {
          out += `<span style="color:${MC_COLORS[c]}">`;
          open++;
        }
      } else if (MC_STYLES[c]) {
        out += `<span style="${MC_STYLES[c]}">`;
        open++;
      }
    }
    return out + '</span>'.repeat(open);
  }
  /** The same text without its codes (for searching). */
  const mcPlain = (text) => String(text ?? '').replace(/\u00a7[0-9a-fk-or]/gi, '');

  // ── Several people at once ──────────────────────────────────────────────
  // Each loaded settings address has a revision (X-Rev). A save sends back the one it loaded: if someone else
  // saved meanwhile, the panel refuses it instead of overwriting their changes. X-Tab tells our own saves apart in
  // the live announcements (see connectLive).
  const TAB = Math.random().toString(36).slice(2, 10);
  const revs = {};
  const SAVE_TAILS = ['settings', 'edit', 'motd', 'motds'];
  /** The loaded address a save belongs to: its own, else the parent's for …/settings, …/edit, …/motd(s). */
  function revKey(path, anyChild) {
    if (revs[path]) return path;
    const i = path.lastIndexOf('/');
    if (i <= 0) return null;
    const parent = path.slice(0, i);
    return revs[parent] && (anyChild || SAVE_TAILS.includes(path.slice(i + 1))) ? parent : null;
  }

  async function api(path, body) {
    const key = String(path).split('?')[0];
    const headers = { 'Content-Type': 'application/json', 'X-NCC': '1', 'X-Tab': TAB };
    if (body !== undefined) {
      const k = revKey(key, false);
      if (k) headers['X-Rev'] = revs[k];
    }
    const res = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers, body: JSON.stringify(body),
    });
    if (res.ok) {
      const rev = res.headers.get('X-Rev');
      if (rev) {
        if (body === undefined) revs[key] = rev;
        else {
          const k = revKey(key, true);
          if (k) revs[k] = rev;
        }
      }
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== 'api/login') showLogin();
    if (!res.ok) {
      const err = new Error(data.error || res.statusText);
      err.data = data;
      throw err;
    }
    return data;
  }

  // ── Login ──────────────────────────────────────────────────────────────

  let loggedIn = false;
  let me = null;
  const can = (perm) => !!me && me.permissions.includes(perm);

  function showLogin() {
    loggedIn = false;
    me = null;
    $('pn-app').hidden = true;
    $('pn-user-menu').hidden = true;
    $('pn-state-pill').hidden = true;
    $('pn-power').hidden = true;
    $('pn-stats').hidden = true;
    $('pn-clock').hidden = true;
    $('pn-login').hidden = false;
    $('pn-user').focus();
    closeConsole();
    closeLive();
    const frame = $('pn-dashboard-frame');
    frame.src = 'about:blank';
    delete frame.dataset.loaded;
  }

  async function showApp() {
    try {
      me = await api('api/me');
    } catch (e) {
      return showLogin();
    }
    loggedIn = true;
    $('pn-version').textContent = me.version;
    $('pn-login').hidden = true;
    $('pn-app').hidden = false;
    $('pn-user-menu').hidden = false;
    $('pn-user-name').textContent = me.user;
    showAvatar(false);
    if (me.theme && me.theme !== document.documentElement.dataset.theme) setTheme(me.theme, false);
    applyPermissions();
    if (can('console.read')) openConsole();
    connectLive();
    if (can('server.view')) {
      $('pn-state-pill').hidden = false;
      loadSettings();
      pollServer();
    }
  }

  // ── Navigation ─────────────────────────────────────────────────────────
  // One sidebar entry per area; related pages are sub-tabs of it. Each sub-tab is one page (a panel
  // section, or a page of the mod's dashboard shown in the frame: "mod:<page>").

  const NAV = [
    { group: '', items: [
      { id: 'home', hue: '#7b93ff', label: 'Home', icon: 'bi-house', subs: [
        { tab: 'mod:overview', label: 'Overview', perm: 'dashboard.view', desc: 'How the server is doing right now, and anything that needs your attention.' }] },
      { id: 'console', hue: '#9fb0c8', label: 'Console', icon: 'bi-terminal', subs: [
        { tab: 'server', label: 'Console', perm: 'console.read', desc: 'The server log as it happens. Type commands below it.' },
        { tab: 'mod:chat', label: 'Chat', perm: 'dashboard.view', desc: 'What players write in game; you can answer from here.' },
        { tab: 'commands', label: 'Commands', perm: 'server.view', desc: 'Every command on the server: who may use it and what it does.' },
        { tab: 'owncommands', label: 'Own commands', perm: 'server.view', desc: 'Your own commands: links (/discord), texts (/rules) and aliases (/spawn), each with who may use it.' }] },
      { id: 'logs', hue: '#ff8a80', label: 'Logs & reports', icon: 'bi-journal-medical', subs: [
        { tab: 'mod:logs', label: 'Errors & warnings', perm: 'dashboard.view', desc: 'Problems logged since the server started, grouped by the mod or data pack they come from.' },
        { tab: 'logfiles', label: 'Log files', perm: 'console.read', desc: 'The log of today and earlier days: read, filter and search them.' },
        { tab: 'mod:reports', label: 'Reports', perm: 'dashboard.view', desc: 'Recordings of lag episodes, to find what caused them.' }] },
      { id: 'players', hue: '#5fd68a', label: 'Players', icon: 'bi-people', subs: [
        { tab: 'mod:players', label: 'Players', perm: 'dashboard.view', desc: 'Everyone who has played: where they are, what they carry, private messages.' },
        { tab: 'players', label: 'Whitelist & bans', perm: 'players.manage', desc: 'Who may join and who may use commands; kick or ban players who are online.' }] },
      { id: 'performance', hue: '#ffb35c', label: 'Performance', icon: 'bi-speedometer2', subs: [
        { tab: 'mod:performance', label: 'Live', perm: 'dashboard.view', desc: 'What takes the server\'s time right now, tick by tick.' },
        { tab: 'stats', label: 'History', perm: 'server.view', desc: 'TPS, players, memory and disk over days and weeks.' },
        { tab: 'mod:checks', label: 'Checks', perm: 'dashboard.view', desc: 'Settings worth a look and leftovers that bloat the world.' }] },
      { id: 'world', hue: '#4fd1c5', label: 'World', icon: 'bi-globe-americas', subs: [
        { tab: 'mod:world', label: 'Health', perm: 'dashboard.view', desc: 'New terrain, busy chunks and redstone, and what\'s loaded around players.' },
        { tab: 'chunks', label: 'Chunks', perm: 'dashboard.view', desc: 'The laggiest chunks and busiest redstone; freeze them, or release ones loaded with nobody near.' },
        { tab: 'cleanup', label: 'Clean up', perm: 'dashboard.view', desc: 'Remove dropped items, crowds of mobs, or every one of a kind, and see what\'s out there.' },
        { tab: 'world', label: 'Borders & reset', perm: 'world.trim', desc: 'The permanent area, pregeneration and resetting the outer wilds.' }] },
    ] },
    { group: 'Community', items: [
      { id: 'claims', hue: '#f2b233', label: 'Claims', icon: 'bi-bounding-box', subs: [
        { tab: 'claims', label: 'Claims', perm: 'claims.view', desc: 'Land players have claimed: who owns it, who may do what, and where.' },
        { tab: 'hubs', label: 'Waypoint hubs', perm: 'claims.view', desc: 'Every waypoint hub: owner, place, who may use it; change its name, colour and access.' },
        { tab: 'claimblocks', label: 'Claim blocks', perm: 'claims.view', desc: 'How many claim blocks each player has earned, bought and used.' },
        { tab: 'claimsettings', label: 'Settings', perm: 'claims.view', desc: 'Where players may claim, how they earn claim blocks, the claim tool and waypoint hubs.' },
        { tab: 'claimimport', label: 'GOML import', perm: 'claims.manage', desc: 'Bring over the claims made with Get Off My Lawn.' }] },
      { id: 'market', hue: '#ffd166', label: 'Market', icon: 'bi-shop', subs: [
        { tab: 'market', label: 'Player market', perm: 'server.view', desc: 'The player market (/market): settings, what players sell and what sold.' },
        { tab: 'servershop', label: 'Server shop', perm: 'server.view', desc: 'Claim blocks, commands and pets the server sells in /market.' }] },
      { id: 'games', hue: '#ff9f68', label: 'Games', icon: 'bi-controller', subs: [
        { tab: 'games', label: 'Games', perm: 'server.view', desc: 'Mini-games (parkour, races, mazes, quick rounds, head hunts): settings and the best players; games on/off and the hub spawn.' },
        { tab: 'arenas', label: 'Arenas', perm: 'server.view', desc: 'Wave fight arenas and their pools: waves, bosses, kits, lives, spawns, rewards and the best parties.' },
        { tab: 'dungeons', label: 'Dungeons', perm: 'server.view', desc: 'Dungeons you build: a fresh copy for every player or party, pools, pads, lives, kits and messages.' },
        { tab: 'rogue', label: 'Rogue Runs', perm: 'server.view', desc: 'Room after room, harder each time, one life: rogue runs, their boons, the coin shop and the unlocks bought with points.' },
        { tab: 'slots', label: 'Slot Machines', perm: 'server.view', desc: 'Slot Machines players spend points at: what a pull costs, what it can win and how likely, and where they stand.' }] },
      { id: 'rewards', hue: '#7ee0a1', label: 'Rewards', icon: 'bi-gift', subs: [
        { tab: 'rewards', label: 'Rules', perm: 'server.view', desc: 'Commands and messages that run when players join, explore, level up, play games, and at in-game times.' },
        { tab: 'points', label: 'Points', perm: 'server.view', desc: 'One points balance per player for all games: how they earn it, balances, giving and taking.' },
        { tab: 'rewardshops', label: 'Reward shops', perm: 'server.view', desc: 'What players spend their points on: the rewards each shop sells. An NPC opens it (NPCs page).' }] },
      { id: 'npcs', hue: '#8ecbff', label: 'NPCs', icon: 'bi-person-badge', subs: [
        { tab: 'npcs', label: 'NPCs', perm: 'server.view', desc: 'Players in the world you set up: skin, pose, gear, paths, actions, talking lines, shops; also hostiles for games.' }] },
      { id: 'pets', hue: '#ff9ecf', label: 'Pets', icon: 'bi-emoji-smile', subs: [
        { tab: 'pets', label: 'Pets', perm: 'server.view', desc: 'Floating heads that follow their owner: pets, perks, names and reactions.' }] },
      { id: 'discord', hue: '#7983f5', label: 'Discord', icon: 'bi-discord', subs: [
        { tab: 'discord', label: 'Discord', perm: 'discord.manage', desc: 'Chat bridge, alerts and account linking with your Discord server.' }] },
    ] },
    { group: 'Settings', items: [
      { id: 'settings', hue: '#a77bff', label: 'Server', icon: 'bi-sliders', subs: [
        { tab: 'mod:server', label: 'Game', perm: 'dashboard.view', desc: 'server.properties and game rules.' },
        { tab: 'java', label: 'Startup & Java', perm: 'server.view', desc: 'Memory, Java and what happens when the server starts or crashes.' },
        { tab: 'serverlist', label: 'Server list', perm: 'server.view', desc: 'How the server looks in the multiplayer list: message and icon.' },
        { tab: 'conduct', label: 'Code of conduct', perm: 'server.view', desc: 'Rules players read and accept once when they join.' },
        { tab: 'maintenance', label: 'Maintenance', perm: 'server.view', desc: 'Close the server for everyone but staff while you work on it.' }] },
      { id: 'gameplay', hue: '#c4a6ff', label: 'Gameplay', icon: 'bi-magic', subs: [
        { tab: 'tweaks', label: 'Items & tools', perm: 'server.view', desc: 'Tree felling, vein mining, anvil, grindstone, spawners and small tweaks.' },
        { tab: 'felling', label: 'World & nature', perm: 'server.view', desc: 'Portals, saplings, bone meal, hidden ores, crops and golems.' },
        { tab: 'chattweaks', label: 'Chat & tab list', perm: 'server.view', desc: '@Mentions in chat, the AFK tag, and the tab list\'s header, footer and dimensions.' }] },
      { id: 'tuning', hue: '#ffb35c', label: 'Tuning', icon: 'bi-speedometer', subs: [
        { tab: 'tuning', label: 'Tuning', perm: 'dashboard.view', desc: 'Make the server lighter: tick less where nobody is, cap what piles up, step down while it lags.' }] },
      { id: 'packs', hue: '#f5c451', label: 'Packs & mods', icon: 'bi-boxes', subs: [
        { tab: 'mod:packs', label: 'Data pack settings', perm: 'dashboard.view', desc: 'Options the data packs offer.' },
        { tab: 'configs', label: 'Mod configs', permAny: 'files.config files.read', desc: 'The mods\' settings files, grouped by mod.' }] },
      { id: 'public', hue: '#ff8fa3', label: 'Public pages', icon: 'bi-globe2', subs: [
        { tab: 'info', label: 'Info page', perm: 'settings.server', desc: 'A public page where players can read up on the server\'s settings.' },
        { tab: 'map', label: 'Map', perm: 'map.manage', desc: 'The public web map of the world.' },
        { tab: 'appearance', label: 'Appearance', permAny: 'users.admin map.manage settings.server', desc: 'Logos for the panel and the map, and the picture of the info page banner.' }] },
    ] },
    { group: 'Server', items: [
      { id: 'schedule', hue: '#ff8fc7', label: 'Schedule', icon: 'bi-calendar-check', subs: [
        { tab: 'schedule', label: 'Schedule', perm: 'server.view', desc: 'Things that happen on their own: restarts, backups, resets, messages.' }] },
      { id: 'backups', hue: '#62b6ff', label: 'Backups', icon: 'bi-archive', subs: [
        { tab: 'backups', label: 'Backups', perm: 'backup.view', desc: 'Copies of the world and server to go back to.' }] },
      { id: 'files', hue: '#f5c451', label: 'Files', icon: 'bi-folder2-open', subs: [
        { tab: 'files', label: 'All files', perm: 'files.read', desc: 'Everything in the server folder.' }] },
      { id: 'housekeeping', hue: '#f87171', label: 'Clean up', icon: 'bi-stars', subs: [
        { tab: 'housekeeping', label: 'Clean up', perm: 'files.read', desc: 'Leftovers of removed mods, turned-off files, old update files and logs, and the trash.' }] },
      { id: 'updates', hue: '#6ee7b7', label: 'Updates', icon: 'bi-cloud-arrow-down', subs: [
        { tab: 'versions', label: 'Minecraft', perm: 'server.view', desc: 'Move the server to another Minecraft version, with the mods to match.' },
        { tab: 'mod:updates', label: 'Mods', perm: 'dashboard.view', desc: 'Newer versions of the installed mods and the resource pack.' }] },
    ] },
    { group: 'Admin', items: [
      { id: 'support', hue: '#5fd6c8', label: 'Tickets', icon: 'bi-life-preserver', subs: [
        { tab: 'tickets', label: 'Tickets', perm: 'support.view', desc: 'Discord support tickets, open and archived: read, search, answer, claim and close them.' },
        { tab: 'supportsetup', label: 'Setup', perm: 'support.manage', desc: 'Ticket categories and their questions, staff roles, the ticket message, auto-close, and the discord-tickets import.' }] },
      { id: 'tags', hue: '#7fd6a8', label: 'Tags', icon: 'bi-tags', subs: [
        { tab: 'tags', label: 'Tags', perm: 'support.view', desc: 'Saved answers for /tag, and ones the bot posts on its own when a message matches.' }] },
      { id: 'moderation', hue: '#ff7a7a', label: 'Moderation', icon: 'bi-shield-check', subs: [
        { tab: 'modcases', label: 'Cases', perm: 'mod.view', desc: 'Look up members, warn, time out, kick or ban them, and every case so far.' },
        { tab: 'modlogs', label: 'Logs', perm: 'mod.view', desc: 'Deleted and edited messages, joins and leaves, bans, roles and nicknames on Discord.' },
        { tab: 'automod', label: 'Auto-mod', perm: 'mod.view', desc: 'Rules against flood, spam in every channel, invites, links, mass mentions, blocked words, capitals and new accounts.' },
        { tab: 'honeypots', label: 'Honeypots', perm: 'mod.view', desc: 'Trap channels for spam bots: whoever writes there is removed automatically.' },
        { tab: 'modsetup', label: 'Setup', perm: 'mod.view', desc: 'Moderation on/off, moderator roles, log channels, messages to members and escalation.' }] },
      { id: 'admin', hue: '#c4a6ff', label: 'Panel access', icon: 'bi-person-gear', subs: [
        { tab: 'users', label: 'Users & roles', perm: 'users.admin', desc: 'Who can log in to the panel and what they may do.' },
        { tab: 'audit', label: 'Audit log', perm: 'audit.view', desc: 'Every change made through the panel, and by whom.' }] },
    ] },
  ];
  /** Links from before the sidebar was reorganised still land on the same page. */
  const OLD_HASHES = {
    'tweaks': 'tweaks', 'tweaks/gameplay': 'tweaks', 'tweaks/trees-veins': 'felling', 'tweaks/trees-nature': 'felling', 'tweaks/market': 'market',
    'performance/tuning': 'tuning', 'settings/game': 'mod:server', 'settings/startup-java': 'java', 'settings/server-list': 'serverlist', 'settings/public-info': 'info',
    'files/all-files': 'files', 'files/mod-configs': 'configs', 'files/data-pack-settings': 'mod:packs', 'appearance': 'appearance', 'commands': 'commands',
    'games/points': 'points', 'games/reward-shops': 'rewardshops',
    'arenas': 'arenas', 'arenas/arenas': 'arenas', 'arenas/pools': 'arenas',
    'dungeons': 'dungeons', 'dungeons/dungeons': 'dungeons', 'dungeons/rooms': 'dungeons', 'dungeons/pads-queues': 'dungeons', 'dungeons/running-now': 'dungeons',
    'support/tags': 'tags',
    'players/maintenance': 'maintenance', 'performance/reports': 'mod:reports', 'users': 'users', 'audit': 'audit', 'world/map': 'map',
  };
  /** Pages outside the sidebar (the user menu). */
  const EXTRA = { account: { tab: 'account', label: 'Account', desc: 'Your picture, theme, password and SSH keys for SFTP.' } };
  const ENTRY_OF = {};
  const SUB_OF = {};
  NAV.forEach((g) => g.items.forEach((e) => e.subs.forEach((sub) => { ENTRY_OF[sub.tab] = e; SUB_OF[sub.tab] = sub; })));
  const allowed = (sub) => (sub.perm ? can(sub.perm) : sub.permAny ? sub.permAny.split(' ').some(can) : true);
  const subsOf = (entry) => entry.subs.filter(allowed);
  /** Badges by page (the mod's counts), added up on their sidebar entry. */
  const badges = {};
  /** Which badges are warnings (unread answers, updates waiting); the rest are plain counts like players online. */
  const badgeWarn = {};

  function renderSide() {
    $('pn-side-groups').innerHTML = NAV.map((g) => {
      const items = g.items.filter((e) => subsOf(e).length);
      if (!items.length) return '';
      return `<div class="pn-side-group">${g.group ? `<span class="pn-side-head">${esc(g.group)}</span>` : ''}
        ${items.map((e) => `<button type="button" class="np-tab" data-entry="${e.id}" style="--area:${e.hue}"><i class="bi ${e.icon}"></i><span>${esc(e.label)}</span><span class="pn-badge" hidden></span></button>`).join('')}</div>`;
    }).join('');
    renderBadges();
  }

  function renderBadges() {
    document.querySelectorAll('#pn-side-groups [data-entry]').forEach((b) => {
      const entry = NAV.flatMap((g) => g.items).find((e) => e.id === b.dataset.entry);
      const total = subsOf(entry).reduce((n, sub) => n + (Number(badges[sub.tab]) || 0), 0);
      const el = b.querySelector('.pn-badge');
      el.hidden = !total;
      el.textContent = total || '';
      el.classList.toggle('warn', subsOf(entry).some((sub) => badgeWarn[sub.tab] && Number(badges[sub.tab])));
    });
    document.querySelectorAll('#pn-subtabs [data-tab]').forEach((b) => {
      const el = b.querySelector('.pn-badge');
      const n = badges[b.dataset.tab];
      el.hidden = !n;
      el.textContent = n || '';
      el.classList.toggle('warn', !!badgeWarn[b.dataset.tab]);
    });
  }

  function renderPageHead(tab) {
    const entry = ENTRY_OF[tab];
    const sub = SUB_OF[tab] || EXTRA[tab];
    const subs = entry ? subsOf(entry) : [];
    $('pn-page-title').textContent = entry && subs.length > 1 ? entry.label : (sub ? sub.label : '');
    const area = entry ? entry.hue : '#b6c8ff';
    document.querySelector('.pn-content').style.setProperty('--area', area);
    $('pn-page-icon').innerHTML = `<i class="bi ${entry ? entry.icon : 'bi-person-circle'}"></i>`;
    $('pn-page-desc').textContent = sub ? sub.desc : '';
    $('pn-subtabs').hidden = subs.length < 2;
    $('pn-subtabs').innerHTML = subs.length < 2 ? '' : subs.map((x) => `<button type="button" role="tab" class="pn-subtab${x.tab === tab ? ' active' : ''}" aria-selected="${x.tab === tab}" data-tab="${x.tab}">${esc(x.label)}<span class="pn-badge" hidden></span></button>`).join('');
    renderBadges();
  }

  /** "#settings/maintenance" for a page, so links and reloads land on it. */
  function hashOf(tab) {
    const entry = ENTRY_OF[tab];
    if (!entry) return tab;
    const subs = entry.subs;
    return subs.length > 1 ? entry.id + '/' + subs.find((x) => x.tab === tab).label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : entry.id;
  }

  function tabFromHash(hash) {
    const key = hash.replace(/^#/, '').split(/[?]/)[0];
    if (OLD_HASHES[key] && allowed(SUB_OF[OLD_HASHES[key]] || {})) return OLD_HASHES[key];
    const [id, sub] = key.split('/');
    if (EXTRA[id]) return id;
    const entry = NAV.flatMap((g) => g.items).find((e) => e.id === id);
    if (!entry) return null;
    const subs = subsOf(entry);
    const hit = sub && subs.find((x) => hashOf(x.tab).split('/')[1] === sub);
    return (hit || subs[0] || {}).tab || null;
  }

  // ── Tabs and permissions ───────────────────────────────────────────────

  const TAB_KEY = 'pn-tab';

  function applyPermissions() {
    document.querySelectorAll('#pn-app [data-perm]').forEach((el) => { el.hidden = !can(el.dataset.perm); });
    document.querySelectorAll('#pn-app [data-perm-any]').forEach((el) => { el.hidden = !el.dataset.permAny.split(' ').some(can); });
    $('pn-power').hidden = !can('server.power');
    renderSide();
    $('pn-menu-btn').hidden = false;
    $('pn-command-form').hidden = !can('console.write');
    loadConsoleOps();
    const editable = can('settings.java');
    $('pn-settings').querySelectorAll('input, select, button').forEach((el) => { el.disabled = !editable; });
    // Links from the game (/ncc web) open ?tab=dashboard, optionally with #<dashboard tab>.
    const params = new URLSearchParams(location.search);
    let tab = params.get('tab');
    // Old links (?tab=dashboard#players) open that page of the mod's dashboard.
    if (tab === 'dashboard') tab = 'mod:' + (location.hash.slice(1).split(/[/?]/)[0] || 'overview');
    if (tab) history.replaceState(null, '', location.pathname);
    if (!tab && location.hash.length > 1) tab = tabFromHash(location.hash);
    if (!tab) {
      tab = 'mod:overview';
      try { tab = localStorage.getItem(TAB_KEY) || tab; } catch (e) { /* default */ }
    }
    selectTab(tab);
  }

  let dashboardHash = '';
  let activeTab = '';
  let homeTicks = 0;
  let memTicks = 0;
  let tkTicks = 0;

  // Backups and schedules change on their own (progress, next run): refresh the open tab.
  setInterval(() => {
    if (!loggedIn || document.hidden) return;
    if (activeTab === 'backups') loadBackups();
    if (activeTab === 'schedule') loadSchedule();
    if (activeTab === 'versions' && versionState.running) loadVersions(false);
    if (activeTab === 'world') worldTick();
    if (activeTab === 'java' && ++memTicks % 3 === 0) loadMemory();
    if (activeTab === 'tuning') loadPerfLive();
    if (activeTab === 'maintenance' && ++mtTicks % 2 === 0) refreshStaffList();
    if (activeTab === 'mod:overview' && ++homeTicks % 5 === 0) loadHome();
    if (activeTab === 'players' && !document.querySelector('#pn-pl-form :focus')) loadPlayerLists();
    if (activeTab === 'stats' && Date.now() - (statsData ? statsData.to : 0) > 60000) loadStats();
    // An open ticket shows new messages within a few seconds; the list follows less often.
    if (activeTab === 'tickets' && ++tkTicks && sp.openId) openTicket(sp.openId, true);
    if (activeTab === 'tickets' && tkTicks % 8 === 0 && !(document.activeElement && document.activeElement.closest('#pn-tk-filters'))) loadTickets(false);
  }, 2000);

  // ── The mod's dashboard inside the panel ──
  // It loads once and keeps running; the sidebar switches its pages (its own tab bar, tiles, console
  // and schedule are hidden: the panel has those). It's as tall as its content, so the page scrolls as one.

  const EMBED_CSS = `
    html, body { min-height: 0 !important; height: auto !important; }
    body.embedded { min-height: 0 !important; }
    /* The last card ends where the frame ends, on one line with the sidebar. */
    body.embedded .np-shell { padding-bottom: 0 !important; }
    body.embedded > .navbar, body.embedded .np-tabs, body.embedded .np-toasts { display: none !important; }
    /* Busiest chunks and redstone are on the panel's Chunks page. */
    body.embedded .np-chunk-cards { display: none !important; }
    /* The player list runs as long as the open card (at least 640px) and scrolls inside. */
    body.embedded .np-inspector { align-items: stretch !important; }
    /* Console, chat and the player list grow with the browser window (the panel passes its height in as --pn-vh). */
    body.embedded .np-inspector-list { height: auto !important; contain: size; position: static !important; }
    /* Kick and ban live on Players → Whitelist & bans. */
    body.embedded .np-moderation, body.embedded .np-subhead:has(+ .np-moderation) { display: none !important; }
    /* On Home the health banner is part of the panel's greeting card; on pages without a time window it's left out. */
    body.embedded.pn-overview #np-banner { display: none !important; }
    body.embedded[data-tab]:not([data-tab="overview"]):not([data-tab="performance"]):not([data-tab="world"]) #np-banner { display: none !important; }
    /* The panel shows the Save/Cancel bar under the frame (in here it would sit at the end of the page). */
    body.embedded .np-save-bar { display: none !important; }`;
  let frameResize = null;

  function showDashboard(page) {
    const frame = $('pn-dashboard-frame');
    if (!frame.dataset.loaded) {
      frame.dataset.loaded = '1';
      frame.onload = () => {
        try {
          const doc = frame.contentDocument;
          const style = doc.createElement('style');
          style.textContent = EMBED_CSS;
          doc.head.appendChild(style);
          if (frameResize) frameResize.disconnect();
          // Sized to its content. Pages that fill the window (the "server is offline" page) would grow
          // with every resize, so heights are measured without that, and only real changes count.
          const fit = () => {
            const h = Math.max(160, Math.ceil(doc.body.scrollHeight));
            if (Math.abs(h - frame.offsetHeight) > 2) {
              frame.style.height = h + 'px';
              // The page below moved: the sidebar and the boxes that fill the window follow.
              requestAnimationFrame(fitHeights);
            }
          };
          const vh = () => { doc.documentElement.style.setProperty('--pn-vh', window.innerHeight + 'px'); fitHeights(); };
          vh();
          window.addEventListener('resize', vh);
          frame.contentWindow.addEventListener('hashchange', () => setTimeout(fitHeights, 50));
          frameResize = new ResizeObserver(fit);
          frameResize.observe(doc.body);
          fit();
          watchFrameSave(doc);
          pauseFrame();
        } catch (e) { /* another origin: leave it as it is */ }
      };
      frame.src = 'dashboard/#' + page;
      return;
    }
    try {
      if (frame.contentWindow.location.hash.slice(1) !== page) frame.contentWindow.location.hash = page;
    } catch (e) {
      frame.src = 'dashboard/#' + page;
    }
  }

  /**
   * Console, chat, log files and the player list fill the window down to its bottom edge: each box gets the
   * room from where it starts (on the page, or inside the frame) to the bottom, minus what sits below it.
   */
  function fitHeights() {
    // Sidebar and boxes end on one line just above the footer; on pages with a box that fills the window, the spacing
    // below the content comes off too (a second pass), so the footer sits at the bottom without scrolling.
    const filling = sizeToBottom(0);
    const over = document.documentElement.scrollHeight - window.innerHeight;
    if (over <= 0 || over >= 150) return;
    sizeToBottom(over);
    // A short page (nothing that fills the window): only worth it if the page really got shorter.
    if (!filling && document.documentElement.scrollHeight - window.innerHeight >= over) sizeToBottom(0);
  }

  /** One pass; extra: pixels taken off the line. Returns whether a box that fills the window is shown. */
  /** The sidebar fades out at the bottom while there's more to scroll to. */
  function sideFade() {
    const side = document.querySelector('.pn-side');
    side.classList.toggle('more', side.scrollHeight - side.scrollTop - side.clientHeight > 4);
  }
  document.querySelector('.pn-side').addEventListener('scroll', sideFade, { passive: true });

  function sizeToBottom(extra) {
    const target = window.innerHeight - footHeight() - 12 - extra;
    const side = document.querySelector('.pn-side');
    if (side && getComputedStyle(side).position === 'sticky') {
      const top = side.parentElement.getBoundingClientRect().top + window.scrollY;
      side.style.height = side.style.maxHeight = Math.max(300, Math.floor(target - top)) + 'px';
    } else if (side) {
      side.style.height = side.style.maxHeight = '';
    }
    if (side) sideFade();
    let filling = false;
    // below: space under the card that belongs to the box's page (the embedded page's own bottom spacing).
    const fit = (el, offset, min, below = 0) => {
      if (!el || !el.offsetParent) return;
      filling = true;
      const card = el.closest('.np-card') || el;
      const cardBottom = card.getBoundingClientRect().bottom + offset;
      el.style.setProperty('height', Math.max(min, Math.floor(el.offsetHeight + target - below - cardBottom)) + 'px', 'important');
    };
    // Measured as if scrolled to the top (the page may be scrolled).
    fit($('pn-log'), window.scrollY, 260);
    fit(document.querySelector('.pn-logf-lines'), window.scrollY, 260);
    const frame = $('pn-dashboard-frame');
    try {
      if (frame.offsetParent) {
        const doc = frame.contentDocument;
        const offset = frame.getBoundingClientRect().top + window.scrollY + doc.defaultView.scrollY;
        const spacing = (el) => {
          const card = el.closest('.np-card');
          return card ? Math.max(0, doc.body.scrollHeight - (card.getBoundingClientRect().bottom + doc.defaultView.scrollY)) : 0;
        };
        doc.querySelectorAll('.np-console-log').forEach((el) => fit(el, offset, 260, el.offsetParent ? spacing(el) : 0));
        doc.querySelectorAll('.np-inspector-list').forEach((el) => fit(el, offset, 360, el.offsetParent ? spacing(el) : 0));
      }
    } catch (e) { /* frame not ready */ }
    return filling;
  }
  window.addEventListener('resize', fitHeights);

  // ── Descriptions as "?" tooltips ──
  // A setting's explanation (.pn-comment) turns into a small "?" that shows it on hover, focus or tap. Ones the
  // code fills in (with an id) stay as text, since they change.
  function helpify(root) {
    root.querySelectorAll('.pn-comment:not([id]):not(.pn-help)').forEach((c) => {
      const text = c.textContent.replace(/\s+/g, ' ').trim();
      if (!text) return;
      c.dataset.tip = text;
      c.setAttribute('tabindex', '0');
      c.setAttribute('aria-label', text);
      c.textContent = '?';
      c.classList.add('pn-help');
    });
  }
  /** Another text for an explanation that may already be a "?". */
  function setHelp(el, text) {
    if (!el.classList.contains('pn-help')) { el.textContent = text; return; }
    el.dataset.tip = text;
    el.setAttribute('aria-label', text);
  }
  helpify(document.body);
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1) helpify(n.matches && n.matches('.pn-comment') ? n.parentElement || n : n);
  }).observe(document.body, { childList: true, subtree: true });
  // A "?" inside a label mustn't flip the switch next to it; a tap opens it on touch screens.
  document.addEventListener('click', (e) => {
    const h = e.target.closest('.pn-help');
    document.querySelectorAll('.pn-help.open').forEach((x) => { if (x !== h) x.classList.remove('open'); });
    if (!h) return;
    e.preventDefault();
    h.classList.toggle('open');
  });

  // The mod pages' Save/Cancel bar: the panel's own bar under the frame does what the hidden one inside would.
  let frameSaveWatch = null;

  function frameBar() {
    try {
      const doc = $('pn-dashboard-frame').contentDocument;
      // The bar itself is hidden in the frame, so its form counts as shown when no parent is hidden.
      const shown = (el) => {
        for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
          if (e.hidden || e.ownerDocument.defaultView.getComputedStyle(e).display === 'none') return false;
        }
        return true;
      };
      return doc ? [...doc.querySelectorAll('.np-save-bar')].find((b) => !b.hidden && b.closest('form') && shown(b.closest('form'))) || null : null;
    } catch (e) {
      return null;
    }
  }

  function mirrorFrameSave() {
    const inner = activeTab.startsWith('mod:') ? frameBar() : null;
    $('pn-frame-save').hidden = !inner;
    if (!inner) return;
    const [save, cancel] = inner.querySelectorAll('button');
    for (const [mine, theirs] of [[$('pn-frame-save-btn'), save], [$('pn-frame-cancel-btn'), cancel]]) {
      mine.hidden = !theirs || theirs.hidden;
      mine.disabled = !!(theirs && theirs.disabled);
    }
    const msg = inner.querySelector('.np-form-msg');
    $('pn-frame-save-msg').textContent = msg ? msg.textContent : '';
  }

  function watchFrameSave(doc) {
    if (frameSaveWatch) frameSaveWatch.disconnect();
    frameSaveWatch = new MutationObserver(() => queueMicrotask(mirrorFrameSave));
    frameSaveWatch.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'class'] });
    doc.defaultView.addEventListener('hashchange', mirrorFrameSave);
    mirrorFrameSave();
  }

  $('pn-frame-save-btn').addEventListener('click', () => {
    const inner = frameBar();
    if (inner) inner.closest('form').requestSubmit();
  });
  $('pn-frame-cancel-btn').addEventListener('click', () => {
    const inner = frameBar();
    const cancel = inner && inner.querySelectorAll('button')[1];
    if (cancel) cancel.click();
  });

  /** The mod's page shown in the frame, or null. */
  function framePage() {
    try {
      const frame = $('pn-dashboard-frame');
      return frame.dataset.loaded ? frame.contentWindow.location.hash.slice(1).split(/[/?]/)[0] || null : null;
    } catch (e) {
      return null;
    }
  }

  // Follow page changes made inside the dashboard (its own links), and copy its tab badges to the sidebar.
  setInterval(() => {
    if (!loggedIn) return;
    const page = framePage();
    if (page && activeTab.startsWith('mod:') && activeTab !== 'mod:' + page && SUB_OF['mod:' + page]) markTab('mod:' + page);
    try {
      const doc = $('pn-dashboard-frame').contentDocument;
      let changed = false;
      doc.querySelectorAll('#np-tabs .np-tab').forEach((t) => {
        const src = t.querySelector('.np-tab-badge');
        // The Game page's count (settings worth a look) says nothing next to "Server"; Home lists those.
        if (!src || t.dataset.tab === 'server' || t.dataset.tab === 'checks') return;
        const warn = src.classList.contains('warn');
        let n = src.hidden ? '' : src.textContent.trim();
        // Players online come from the navbar's live data (the frame only counts when its page is open); unread answers win.
        if (t.dataset.tab === 'players' && !warn) n = liveOnline ? String(liveOnline) : '';
        if ((badges['mod:' + t.dataset.tab] || '') !== n || !!badgeWarn['mod:' + t.dataset.tab] !== warn) {
          badges['mod:' + t.dataset.tab] = n;
          badgeWarn['mod:' + t.dataset.tab] = warn;
          changed = true;
        }
      });
      if (changed) renderBadges();
    } catch (e) { /* not loaded */ }
    syncHeroHealth();
    // Without the frame (never opened a mod page) the online count still shows.
    if (!$('pn-dashboard-frame').dataset.loaded && (badges['mod:players'] || '') !== (liveOnline ? String(liveOnline) : '')) {
      badges['mod:players'] = liveOnline ? String(liveOnline) : '';
      renderBadges();
    }
  }, 700);

  /** The dashboard in the frame only polls while one of its pages is shown (it keeps running in the background otherwise). */
  function pauseFrame() {
    try {
      const win = $('pn-dashboard-frame').contentWindow;
      if (win) win.nccPaused = !activeTab.startsWith('mod:');
    } catch (e) { /* not loaded */ }
  }

  function markTab(tab) {
    activeTab = tab;
    pauseFrame();
    const entry = ENTRY_OF[tab];
    document.querySelectorAll('#pn-side-groups [data-entry]').forEach((b) => {
      const on = !!entry && b.dataset.entry === entry.id;
      b.classList.toggle('active', on);
      b.setAttribute('aria-current', on ? 'page' : 'false');
    });
    renderPageHead(tab);
    history.replaceState(null, '', '#' + hashOf(tab));
    try { localStorage.setItem(TAB_KEY, tab); } catch (e) { /* not remembered */ }
  }

  function selectTab(tab) {
    const visible = NAV.flatMap((g) => g.items).flatMap(subsOf).map((x) => x.tab).concat(Object.keys(EXTRA));
    if (!visible.includes(tab)) tab = visible[0];
    const panel = tab.startsWith('mod:') ? 'dashboard' : tab;
    markTab(tab);
    if (ENTRY_OF[tab]) try { localStorage.setItem('pn-sub-' + ENTRY_OF[tab].id, tab); } catch (e) { /* not remembered */ }
    $('pn-home').hidden = tab !== 'mod:overview';
    if (tab === 'mod:overview') loadHome();
    if (tab === 'tuning') loadTuning();
    if (tab === 'chunks') loadChunks();
    if (tab === 'cleanup') loadCensus();
    if (tab === 'maintenance') loadMaintenance();
    if (tab === 'serverlist') loadServerList();
    if (tab === 'conduct') loadConduct();
    if (tab === 'rewards') loadRewards();
    if (tab === 'games' || tab === 'arenas') loadGames();
    if (tab === 'dungeons' || tab === 'rogue') loadDungeons();
    if (tab === 'points' || tab === 'rewardshops') loadPoints();
    if (tab === 'npcs') loadNpcs();
    if (tab === 'slots') loadSlots();
    if (tab === 'owncommands') loadOwnCommands();
    if (tab === 'info') loadInfo();
    if (tab === 'commands') loadCommands();
    if (tab === 'claims') loadClaims();
    if (tab === 'claimblocks') loadClaimBlocks();
    if (tab === 'hubs') loadHubs();
    if (tab === 'claimsettings') loadClaimSettings();
    if (tab === 'tweaks' || tab === 'felling' || tab === 'chattweaks') loadTweaks();
    if (tab === 'market' || tab === 'servershop' || tab === 'pets') { loadMarket(); loadPets(); }
    document.querySelectorAll('#pn-app .np-tab-panel').forEach((p) => { p.hidden = p.dataset.tab !== panel; });
    document.body.classList.remove('pn-nav-open');
    if (panel === 'dashboard') showDashboard(tab.slice(4));
    if (tab === 'backups') loadBackups();
    if (tab === 'java') loadMemory();
    if (tab === 'files') loadFiles();
    if (tab === 'housekeeping') { loadLeftovers(); loadCleanup(); loadTrash(); }
    if (tab === 'configs') loadConfigs();
    if (tab === 'versions') loadVersions(true);
    if (tab === 'discord') loadDiscord();
    mirrorFrameSave();
    if (tab === 'map') loadMap();
    if (tab === 'world') loadWorld();
    if (tab === 'stats') loadStats();
    if (tab === 'players') loadPlayerLists();
    if (tab === 'schedule') loadSchedule();
    if (tab === 'users') loadUsers();
    if (tab === 'audit') loadAudit(true);
    if (tab === 'tickets') { sp.lastSig = ''; loadTickets(true); }
    if (tab === 'tags') loadTags();
    if (tab === 'supportsetup') loadSupportSetup();
    if (tab === 'modcases') loadModCases();
    if (tab === 'modlogs') loadModLogs();
    if (tab === 'automod' || tab === 'honeypots' || tab === 'modsetup') loadModSetup();
    if (tab === 'logfiles') loadLogFiles();
    // Boxes that fill the window are measured once the page shows (and again when the frame has drawn).
    setTimeout(fitHeights, 80);
    setTimeout(fitHeights, 700);
    if (tab === 'account') { renderAccount(); renderThemes(); }
    if (tab === 'appearance') loadLogos();
    if (tab === 'server') { const log = $('pn-log'); log.scrollTop = log.scrollHeight; }
    window.scrollTo({ top: 0 });
  }

  // Phones: the sidebar slides in from the left.
  const sideBackdrop = document.createElement('div');
  sideBackdrop.className = 'pn-side-backdrop';
  document.body.appendChild(sideBackdrop);
  sideBackdrop.addEventListener('click', () => document.body.classList.remove('pn-nav-open'));
  $('pn-menu-btn').addEventListener('click', () => document.body.classList.toggle('pn-nav-open'));

  // The sidebar sticks below the navbar, whose height changes with the tiles.
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--pn-nav-h', document.querySelector('.navbar').offsetHeight + 'px');
    // Everything below moved: the boxes that fill the window are measured again.
    requestAnimationFrame(fitHeights);
  }).observe(document.querySelector('.navbar'));
  // The footer's height (with its spacing), so the sidebar and the boxes that fill the window end just above it.
  function footHeight() {
    const f = document.querySelector('.np-footer');
    if (!f || !f.offsetParent) return 0;
    const cs = getComputedStyle(f);
    return f.offsetHeight + parseFloat(cs.marginTop || 0) + parseFloat(cs.marginBottom || 0);
  }
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--pn-foot-h', footHeight() + 'px');
    requestAnimationFrame(fitHeights);
  }).observe(document.querySelector('.np-footer'));

  // ── Logos (Appearance) ──

  /** fresh: after an upload, skip the browser's copy. Otherwise the cached logo is checked with its ETag. */
  function showBrandLogo(fresh) {
    const img = $('pn-brand-logo');
    const login = $('pn-login-logo');
    const remember = (on) => { try { localStorage.setItem('pn-logo', on ? '1' : '0'); } catch (e) { /* not remembered */ } };
    const shown = () => { img.hidden = false; $('pn-brand-text').hidden = true; login.src = img.src; login.hidden = false; remember(true); };
    img.onload = shown;
    img.onerror = () => { img.hidden = true; $('pn-brand-text').hidden = false; login.hidden = true; document.documentElement.classList.remove('pn-has-logo'); remember(false); };
    if (fresh) img.src = 'branding/panel?t=' + Date.now();
    else if (img.complete) (img.naturalWidth ? shown : img.onerror)();
  }
  showBrandLogo(false);

  function loadLogos() {
    document.querySelectorAll('.pn-logo-slot[data-logo]').forEach((slot) => {
      const img = slot.querySelector('img');
      const empty = slot.querySelector('.pn-logo-preview span');
      img.onload = () => { img.hidden = false; empty.hidden = true; };
      img.onerror = () => { img.hidden = true; empty.hidden = false; };
      img.src = ({ panel: 'branding/panel', map: 'map/data/logo', infobanner: 'info/banner' }[slot.dataset.logo]) + '?t=' + Date.now();
    });
  }

  /**
   * Picking the part of a picture for the info page banner: the picture in a banner-shaped frame
   * (7:1, like the banner on a wide screen), moved by dragging and zoomed by the slider or the wheel.
   * Resolves with a 2450 × 350 JPEG of that part, or null when cancelled.
   */
  function cropBanner(file) {
    return new Promise((resolve) => {
      const dlg = $('pn-crop');
      const frame = $('pn-crop-frame');
      const img = $('pn-crop-img');
      const zoom = $('pn-crop-zoom');
      const url = URL.createObjectURL(file);
      const st = { x: 0, y: 0, s: 1, base: 1 };
      const size = () => ({ fw: frame.clientWidth, fh: frame.clientHeight });
      const place = () => {
        const { fw, fh } = size();
        const w = img.naturalWidth * st.s;
        const h = img.naturalHeight * st.s;
        st.x = Math.min(0, Math.max(fw - w, st.x));
        st.y = Math.min(0, Math.max(fh - h, st.y));
        img.style.width = w + 'px';
        img.style.height = h + 'px';
        img.style.transform = `translate(${st.x}px, ${st.y}px)`;
      };
      /** Zoom to z (1 = the picture just covers the frame), keeping the point (cx, cy) of the frame still. */
      const zoomTo = (z, cx, cy) => {
        const { fw, fh } = size();
        if (cx == null) { cx = fw / 2; cy = fh / 2; }
        const next = st.base * Math.min(5, Math.max(1, z));
        st.x = cx - (cx - st.x) * (next / st.s);
        st.y = cy - (cy - st.y) * (next / st.s);
        st.s = next;
        zoom.value = String(next / st.base);
        place();
      };
      const finish = (result) => {
        dlg.close();
        URL.revokeObjectURL(url);
        frame.onpointerdown = null;
        frame.onwheel = null;
        zoom.oninput = null;
        $('pn-crop-ok').onclick = null;
        $('pn-crop-cancel').onclick = null;
        dlg.oncancel = null;
        resolve(result);
      };
      img.onerror = () => { URL.revokeObjectURL(url); formMsg('pn-logo-msg', 'That file isn\'t a picture the browser can open.', false); resolve(null); };
      img.onload = () => {
        dlg.showModal();
        const { fw, fh } = size();
        st.base = Math.max(fw / img.naturalWidth, fh / img.naturalHeight);
        st.s = st.base;
        st.x = (fw - img.naturalWidth * st.s) / 2;
        st.y = (fh - img.naturalHeight * st.s) / 2;
        zoom.value = '1';
        place();
      };
      img.src = url;
      frame.onpointerdown = (e) => {
        e.preventDefault();
        frame.setPointerCapture(e.pointerId);
        const start = { px: e.clientX, py: e.clientY, x: st.x, y: st.y };
        frame.onpointermove = (m) => { st.x = start.x + m.clientX - start.px; st.y = start.y + m.clientY - start.py; place(); };
        frame.onpointerup = () => { frame.onpointermove = null; frame.onpointerup = null; };
      };
      frame.onwheel = (e) => {
        e.preventDefault();
        const r = frame.getBoundingClientRect();
        zoomTo((st.s / st.base) * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
      };
      zoom.oninput = () => zoomTo(Number(zoom.value));
      dlg.oncancel = (e) => { e.preventDefault(); finish(null); };
      $('pn-crop-cancel').onclick = () => finish(null);
      $('pn-crop-ok').onclick = () => {
        const { fw } = size();
        const out = document.createElement('canvas');
        out.width = 2450;
        out.height = 350;
        const k = out.width / fw;
        const ctx = out.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, st.x * k, st.y * k, img.naturalWidth * st.s * k, img.naturalHeight * st.s * k);
        out.toBlob((blob) => finish(blob), 'image/jpeg', 0.9);
      };
    });
  }

  document.querySelectorAll('.pn-logo-slot[data-logo]').forEach((slot) => {
    const which = slot.dataset.logo;
    slot.querySelector('input[type="file"]').addEventListener('change', async (e) => {
      let file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (which === 'infobanner') {
        const cropped = await cropBanner(file);
        if (!cropped) return;
        file = new File([cropped], 'banner.jpg', { type: 'image/jpeg' });
      }
      const form = new FormData();
      form.append('logo', file);
      try {
        const res = await fetch('api/branding/' + which, { method: 'POST', headers: { 'X-NCC': '1' }, body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || res.statusText);
        formMsg('pn-logo-msg', 'Saved.', true);
        loadLogos();
        if (which === 'panel') showBrandLogo(true);
      } catch (err) {
        formMsg('pn-logo-msg', err.message, false);
      }
    });
    slot.querySelector('[data-logo-remove]').addEventListener('click', async () => {
      try {
        await api('api/branding/' + which + '/remove', {});
        formMsg('pn-logo-msg', 'Removed.', true);
        loadLogos();
        if (which === 'panel') showBrandLogo(true);
      } catch (err) {
        formMsg('pn-logo-msg', err.message, false);
      }
    });
  });

  // ── Replies from players (/nccreply), shown on every page ──

  let repliesSeen = 0;
  try { repliesSeen = Number(localStorage.getItem('pn-replies-seen')) || 0; } catch (e) { /* none */ }

  function renderReplies(replies) {
    let box = $('pn-toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'pn-toasts';
      box.className = 'np-toasts pn-toasts';
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
      box.addEventListener('click', (e) => {
        const toast = e.target.closest('.np-toast');
        if (!toast) return;
        repliesSeen = Math.max(repliesSeen, Number(toast.dataset.time));
        try { localStorage.setItem('pn-replies-seen', String(repliesSeen)); } catch (err) { /* not remembered */ }
        toast.remove();
        if (e.target.closest('.np-toast-close')) return;
        // Open the conversation in the dashboard: its own (hidden) toast does that when clicked.
        selectTab('mod:players');
        const uuid = toast.dataset.uuid;
        setTimeout(() => {
          try { $('pn-dashboard-frame').contentDocument.querySelector(`.np-toast[data-uuid="${uuid}"]`)?.click(); } catch (err) { /* not loaded */ }
        }, 600);
      });
    }
    const open = new Set();
    for (const r of replies || []) {
      if (r.time <= repliesSeen) continue;
      open.add(r.uuid);
      let toast = box.querySelector(`.np-toast[data-uuid="${r.uuid}"]`);
      if (!toast) {
        toast = document.createElement('div');
        toast.className = 'np-toast';
        toast.dataset.uuid = r.uuid;
        toast.setAttribute('role', 'button');
        toast.title = 'Open the conversation';
        box.appendChild(toast);
      }
      toast.dataset.time = r.time;
      const html = `<img src="https://mc-heads.net/avatar/${encodeURIComponent(r.uuid)}/32" alt="" width="32" height="32"><div class="np-toast-body"><b>${esc(r.name)} answered${r.unread > 1 ? ` (${r.unread})` : ''}</b>
        <span>${esc(r.text)}</span></div><button type="button" class="np-toast-close" aria-label="Dismiss"><i class="bi bi-x"></i></button>`;
      if (toast.dataset.html !== html) { toast.innerHTML = html; toast.dataset.html = html; }
    }
    box.querySelectorAll('.np-toast').forEach((t) => { if (!open.has(t.dataset.uuid)) t.remove(); });
  }

  $('pn-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-entry]');
    if (!b) return;
    const entry = NAV.flatMap((g) => g.items).find((x) => x.id === b.dataset.entry);
    // Back to the sub-tab last used in this area.
    let last = null;
    try { last = localStorage.getItem('pn-sub-' + entry.id); } catch (err) { /* first one */ }
    const subs = subsOf(entry);
    selectTab((subs.find((x) => x.tab === last) || subs[0]).tab);
  });
  $('pn-subtabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) selectTab(b.dataset.tab);
  });
  window.addEventListener('hashchange', () => {
    const tab = tabFromHash(location.hash);
    if (loggedIn && tab && tab !== activeTab) selectTab(tab);
  });

  // User menu: account and log out.
  $('pn-user-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('pn-user-pop');
    pop.hidden = !pop.hidden;
    $('pn-user-btn').setAttribute('aria-expanded', String(!pop.hidden));
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('#pn-user-menu')) $('pn-user-pop').hidden = true; });
  $('pn-user-pop').addEventListener('click', (e) => {
    const b = e.target.closest('[data-menu]');
    if (!b) return;
    $('pn-user-pop').hidden = true;
    if (b.dataset.menu === 'account') selectTab('account');
    if (b.dataset.menu === 'theme') selectTab('account');
  });

  $('pn-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('pn-login-msg');
    msg.className = 'np-form-msg';
    msg.textContent = 'Logging in…';
    try {
      await api('api/login', { user: $('pn-user').value, password: $('pn-password').value });
      $('pn-password').value = '';
      msg.textContent = '';
      showApp();
    } catch (err) {
      msg.className = 'np-form-msg error';
      msg.textContent = err.message;
    }
  });

  $('pn-logout').addEventListener('click', async () => {
    try { await api('api/logout', {}); } catch (e) { /* logged out locally anyway */ }
    showLogin();
  });

  // ── Server state ───────────────────────────────────────────────────────

  const STATES = {
    STOPPED: ['Stopped', 'info', 'off'],
    STARTING: ['Starting…', 'warn', 'paused'],
    RUNNING: ['Running', 'good', 'on'],
    STOPPING: ['Stopping…', 'warn', 'paused'],
    CRASHED: ['Crashed', 'poor', 'off'],
  };

  function duration(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m ${s % 60}s` : `${s}s`;
  }

  function renderServer(st) {
    const [label, dot, pill] = st.state === 'RUNNING' && serverPaused ? ['Paused', 'good', 'paused'] : STATES[st.state] || [st.state, 'info', 'off'];
    $('pn-state-pill').className = 'np-live ' + pill;
    $('pn-state-text').textContent = label;
    // Uptime goes in the navbar badge; anything worth reading (crash, restart countdown, missing jar) in the note below it.
    const up = st.state === 'RUNNING' && st.runningSince ? duration(Date.now() - st.runningSince)
      : st.state === 'STARTING' && st.startedAt ? duration(Date.now() - st.startedAt) : '';
    $('pn-uptime').textContent = up;
    $('pn-state-pill').title = `Server ${label.toLowerCase()}${up ? ', ' + (st.state === 'RUNNING' ? 'up ' : 'starting for ') + up : ''}${st.pid ? ' · PID ' + st.pid : ''}`;
    const parts = [];
    if (st.message && st.state !== 'RUNNING') parts.push(st.message);
    if (st.nextRestartAt) parts.push('restarting in ' + duration(st.nextRestartAt - Date.now()));
    if (st.recentCrashes && st.state !== 'CRASHED') parts.push(`${st.recentCrashes} crash${st.recentCrashes === 1 ? '' : 'es'} in the last 15 minutes`);
    if (st.ready && (st.state === 'STOPPED' || st.state === 'CRASHED') && st.ready !== st.message) parts.push(st.ready);
    $('pn-sub').textContent = parts.join(' · ');
    $('pn-sub').hidden = !parts.length;
    $('pn-sub').className = 'pn-state-note ' + dot;
    backupBytes = st.backupBytes;
    serverRunning = st.state === 'RUNNING';
    if (!serverRunning) serverPaused = false;
    if (serverRunning && !liveTimer && can('dashboard.view')) pollLive();
    if (!serverRunning) {
      liveOnline = 0;
      $('pn-pregen-pill').hidden = true;
      $('pn-stats').hidden = true;
      $('pn-clock').hidden = true;
    }
    const running = st.state === 'RUNNING' || st.state === 'STARTING';
    const enabled = {
      start: !running && st.state !== 'STOPPING' && !st.ready,
      restart: running,
      stop: running || st.state === 'CRASHED',
      kill: !!st.pid,
    };
    document.querySelectorAll('[data-action]').forEach((b) => { b.disabled = !enabled[b.dataset.action]; });
    $('pn-eula').hidden = st.eula || !can('server.power');
    $('pn-command').disabled = !running;
  }

  // ── Navbar: stat tiles and game clock (from the mod's live data) ───────

  let serverRunning = false;
  /** The backup folder's size (from the panel; outside the server folder the mod measures). */
  let backupBytes = null;
  /** Players online from the last live reading: the sidebar's Players count. */
  let liveOnline = 0;
  let liveTimer = null;
  let liveAfter = 0;

  const fixed = (v, d) => (v == null || Number.isNaN(v) ? '–' : Number(v).toFixed(d));
  const num = (v) => (v == null ? '–' : Math.round(v).toLocaleString());

  async function pollLive() {
    clearTimeout(liveTimer);
    liveTimer = null;
    if (!loggedIn || !serverRunning || !can('dashboard.view')) return;
    try {
      const data = await api('dashboard/api/live?after=' + (liveAfter || Date.now() - 2000));
      if (data.points && data.points.length) liveAfter = data.points[data.points.length - 1].t;
      renderTiles(data);
      renderPregenPill(data.pregen);
      renderGameClock(data.clock);
      renderReplies(data.replies);
    } catch (e) {
      $('pn-stats').hidden = true;
    }
    liveTimer = setTimeout(pollLive, document.hidden ? 5000 : 1000);
  }

  /** The mod's stat tiles (same look as its dashboard), pinned in the panel's navbar on every tab. */
  function renderTiles(d) {
    const p = d.latest;
    const cur = d.current;
    if (!p) return;
    liveOnline = p.players || 0;
    // Paused (nobody online for a while: pause-when-empty-seconds) shows in the status capsule.
    serverPaused = !!p.paused;
    if (serverRunning) {
      $('pn-state-text').textContent = serverPaused ? 'Paused' : STATES.RUNNING[0];
      $('pn-state-pill').className = 'np-live ' + (serverPaused ? 'paused' : 'on');
      if (serverPaused) $('pn-state-pill').title = 'Running, paused while nobody is online (pause-when-empty-seconds)';
    }
    const budget = 50;
    const tpsClass = p.tps >= 19.4 ? 'good' : p.tps >= 17 ? 'warn' : 'poor';
    const msptClass = (v) => (v <= budget * 0.7 ? 'good' : v <= budget ? 'warn' : 'poor');
    const livePct = p.heapMax ? (p.heapLive || p.heapUsed) / p.heapMax * 100 : 0;
    const heapClass = livePct < 80 ? 'good' : livePct < 90 ? 'warn' : 'poor';
    const usedPct = p.heapMax ? p.heapUsed / p.heapMax * 100 : 0;
    const usedClass = usedPct < 85 ? 'good' : usedPct < 95 ? 'warn' : 'poor';
    const cpuClass = p.cpuSystem >= 90 ? 'poor' : p.cpuSystem >= 70 ? 'warn' : 'good';
    const gcPct = cur && cur.wallMs ? cur.gcTimeMs * 100 / cur.wallMs : 0;
    const bg = cur && cur.wallMs ? Math.min(100, (cur.gcBackgroundMs || 0) * 100 / cur.wallMs) : 0;
    // Same rules as the mod's tile. ZGC hardly ever pauses, its work runs next to the server, so the tile
    // shows whichever is bigger; background work only turns it yellow or red once the heap is filling up.
    const pauseClass = gcPct >= 10 ? 'poor' : gcPct >= 5 ? 'warn' : 'good';
    const bgClass = bg >= 95 && livePct >= 85 ? 'poor' : bg >= 80 && livePct >= 70 ? 'warn' : 'good';
    const rank = { good: 0, warn: 1, poor: 2 };
    const showBusy = rank[bgClass] > rank[pauseClass] || (rank[bgClass] === rank[pauseClass] && bg > gcPct);
    const gcClass = rank[bgClass] > rank[pauseClass] ? bgClass : pauseClass;
    const ms = (v) => (v >= 100 ? fixed(v, 0) : fixed(v, 1));
    // Short sizes for the tiles: "54 MB", "2.0 GB", "540 GB".
    const short = (b) => { const [v, u] = b >= 1073741824 ? [b / 1073741824, 'GB'] : [b / 1048576, 'MB']; return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ' + u; };
    const sizes = (cols) => `<div class="np-mspt">${cols.map(([l, v, cls]) => { const [n, u = ''] = short(v || 0).split(' '); return `<span class="${cls}"><b>${n}<i>${u}</i></b><small>${l}</small></span>`; }).join('')}</div>`;
    const tiles = [
      ['TPS', `<span class="${tpsClass}">${fixed(p.tps, 1)}</span>`, 'target 20'],
      ['MSPT', null, null, cur ? `<div class="np-mspt">${[['min', cur.msptMin], ['med', cur.msptMedian], ['95%ile', cur.msptP95], ['max', cur.msptMax]]
        .map(([l, v]) => `<span class="${msptClass(v)}">${ms(v)}<small>${l}</small></span>`).join('')}</div>` : ''],
      // In cores too: docker stats counts 100 % per core, this tile a share of the whole machine.
      ['CPU', `<span class="${cpuClass}">${fixed(p.cpuProcess, 0)}%</span>`, d.server && d.server.cores
        ? `${fixed(p.cpuProcess * d.server.cores / 100, 1)} / ${d.server.cores} cores` : `machine ${fixed(p.cpuSystem, 0)}%`],
      ['Memory', null, null, sizes([[p.heapLive ? 'after GC' : 'in use', p.heapLive || p.heapUsed, heapClass], ['w/ garbage', p.heapUsed, usedClass], ['max', p.heapMax, '']])],
    ];
    if (d.disk) {
      const freePct = d.disk.total ? d.disk.free / d.disk.total * 100 : 100;
      tiles.push(['Disk', null, null, sizes([['world', d.disk.world, ''], ['server', d.disk.server, ''], ...(backupBytes != null ? [['backups', backupBytes, '']] : []), ['free', d.disk.free, freePct < 5 ? 'poor' : freePct < 10 ? 'warn' : 'good']])]);
    }
    tiles.push(
      ['GC', showBusy ? `<span class="${gcClass}">${fixed(bg, 0)}%</span><small> busy</small>` : `<span class="${gcClass}">${fixed(gcPct, 1)}%</span><small> paused</small>`,
        showBusy ? `paused ${fixed(gcPct, 1)}%` : `${num(cur ? cur.gcCount : 0)} pauses`],
      ['Loaded', null, null, `<div class="np-mspt">${[['chunks', p.chunks], ['entities', p.entities], ['block ent.', p.blockEntities]]
        .map(([l, v]) => `<span>${num(v)}<small>${l}</small></span>`).join('')}</div>`],
      ['Distances', null, null, `<div class="np-mspt">${[['view', p.view], ['sim', p.sim]]
        .map(([l, v]) => `<span title="${l === 'view' ? 'View distance (chunks)' : 'Simulation distance (chunks)'}">${v ?? '–'}<small>${l}</small></span>`).join('')}</div>`],
      // The mob cap right now: the lag ladder lowers it while the server lags.
      ['Mob cap', d.mobCap != null ? `<span class="${d.mobCap < 100 ? 'warn' : 'good'}">${d.mobCap}%</span>` : '–',
        d.mobCap == null ? 'not known' : d.mobCap < 100 ? 'lowered while it lags' : 'normal'],
      ['Players', num(p.players), d.server && d.server.maxPlayers ? `online of ${num(d.server.maxPlayers)}` : 'online'],
    );
    // Each tile a fixed base width that fits its usual content, growing in proportion on wider screens: the widths
    // never follow the values shown, so nothing shifts when a number gets longer.
    const BASIS = { TPS: 70, MSPT: 178, CPU: 98, Memory: 196, Disk: 236, GC: 114, Loaded: 174, Distances: 78, 'Mob cap': 70, Players: 86 };
    $('pn-stats').innerHTML = tiles.map(([label, value, sub, extra]) => `<div class="np-stat-card" style="flex: ${(BASIS[label] || 90) / 100} 0 ${BASIS[label] || 90}px">
      <span class="np-stat-label">${label}</span>${value == null ? '' : `<span class="np-stat-value">${value}</span>`}${extra || ''}${sub == null ? '' : `<span class="np-stat-sub">${esc(sub)}</span>`}</div>`).join('');
    $('pn-stats').hidden = false;
  }

  /** "Overworld: 42%" left of the game clock, only while chunks are being pregenerated. */
  function renderPregenPill(st) {
    const pill = $('pn-pregen-pill');
    if (!st || !st.running) {
      pill.hidden = true;
      return;
    }
    const dim = (worldDims.find((x) => x.id === st.dimension) || {}).name
      || String(st.dimension || '').replace(/^minecraft:/, '').replace(/^[^:]*:/, '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const pct = st.total ? Math.floor(st.done / st.total * 100) : 0;
    const eta = !st.paused && st.phase !== 'lods' && !st.counting && st.etaSeconds > 0 ? ' · ' + duration(st.etaSeconds * 1000) : '';
    const status = (st.paused ? 'paused (' + st.paused + ')' : st.phase === 'lods' ? 'LODs' : st.counting ? 'counting…' : pct + '%') + eta;
    const html = `<i class="bi bi-grid-3x3-gap"></i><b>${esc(dim)}:</b><span>${esc(status)}</span>`;
    if (pill.dataset.html !== html) { pill.innerHTML = html; pill.dataset.html = html; }
    pill.title = (st.phase === 'lods' ? `Pregenerating Distant Horizons LODs in ${dim}: ${st.lodStatus || 'working…'}` : `Pregenerating ${dim}: ${(st.done || 0).toLocaleString()} of ${(st.total || 0).toLocaleString()} chunks`)
      + `${st.paused ? ' · paused: ' + st.paused : st.etaSeconds > 0 ? ' · about ' + duration(st.etaSeconds * 1000) + ' left' : ''}`
      + `${(st.queued || []).length ? ' · then ' + st.queued.length + ' more' : ''}`;
    pill.hidden = false;
  }
  $('pn-pregen-pill').addEventListener('click', () => selectTab('world'));

  /** The in-game clock badge, like in the mod's navbar. */
  function renderGameClock(c) {
    const box = $('pn-clock');
    if (!c) {
      box.hidden = true;
      return;
    }
    const icon = c.weather === 'thunder' ? 'bi-cloud-lightning-rain' : c.weather === 'rain' ? 'bi-cloud-rain' : c.day ? 'bi-sun' : 'bi-moon-stars';
    let time = c.time;
    if (c.minuteOfDay != null) {
      const m = ((Math.floor(c.minuteOfDay) % 1440) + 1440) % 1440;
      const h = Math.floor(m / 60);
      const mm = String(m % 60).padStart(2, '0');
      time = c.twelveHour ? `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? 'AM' : 'PM'}` : `${String(h).padStart(2, '0')}:${mm}`;
    }
    const html = `<i class="bi ${icon}"></i><b class="np-clock-time">${esc(time || '')}</b><span class="np-clock-date">${c.weekday ? esc(c.weekday.slice(0, 3)) + ', ' : ''}${esc(c.date || '')}</span>`;
    // Rewriting the same markup makes the icon blink in some browsers.
    if (box.dataset.html !== html) { box.innerHTML = html; box.dataset.html = html; }
    box.title = [c.weekday, c.date, c.detail].filter(Boolean).join(' · ');
    box.hidden = false;
  }

  async function pollServer() {
    clearTimeout(pollServer.timer);
    if (!loggedIn) return;
    try {
      renderServer(await api('api/server'));
    } catch (e) { /* shown by the console connection state */ }
    pollServer.timer = setTimeout(pollServer, 1500);
  }

  /** A styled yes/no question (resolves true on OK). Cancel has the focus, so Enter or a stray click doesn't confirm. */
  function confirmDialog({ title, text, ok = 'OK', icon = 'bi-exclamation-octagon', danger = true }) {
    const dlg = $('pn-confirm');
    $('pn-confirm-title').textContent = title;
    $('pn-confirm-text').textContent = text;
    $('pn-confirm-ok').innerHTML = `<i class="bi ${icon}"></i> ${esc(ok)}`;
    $('pn-confirm-ok').className = 'np-btn ' + (danger ? 'danger' : 'primary');
    $('pn-confirm-icon').innerHTML = `<i class="bi ${icon}"></i>`;
    $('pn-confirm-icon').classList.toggle('danger', danger);
    return new Promise((resolve) => {
      const done = (v) => { dlg.close(); $('pn-confirm-ok').onclick = $('pn-confirm-cancel').onclick = dlg.oncancel = dlg.onclick = null; resolve(v); };
      $('pn-confirm-ok').onclick = () => done(true);
      $('pn-confirm-cancel').onclick = () => done(false);
      dlg.oncancel = (e) => { e.preventDefault(); done(false); };
      dlg.onclick = (e) => { if (e.target === dlg) done(false); };
      dlg.showModal();
      $('pn-confirm-cancel').focus();
    });
  }

  const POWER_ASK = {
    kill: { title: 'Kill the server?', text: 'This ends the server process at once, without saving: anything players did since the last save is lost. Use Stop for a normal shutdown.', ok: 'Kill it', icon: 'bi-x-octagon' },
    stop: { title: 'Stop the server?', text: 'Everyone online is disconnected; the world is saved first.', ok: 'Stop', icon: 'bi-stop-fill' },
    restart: { title: 'Restart the server?', text: 'Everyone online is disconnected for a moment; the world is saved first.', ok: 'Restart', icon: 'bi-arrow-repeat', danger: false },
  };
  document.querySelectorAll('[data-action]').forEach((button) => button.addEventListener('click', async () => {
    const action = button.dataset.action;
    if (POWER_ASK[action] && !(await confirmDialog(POWER_ASK[action]))) return;
    button.disabled = true;
    try {
      await api('api/server/' + action, {});
    } catch (err) {
      alert(err.message);
    }
    pollServer();
  }));

  $('pn-eula-accept').addEventListener('click', async () => {
    try {
      await api('api/server/eula', {});
    } catch (err) {
      alert(err.message);
    }
    pollServer();
  });

  // ── Console ────────────────────────────────────────────────────────────

  let socket = null;
  let reconnect = null;
  const MAX_LINES = 2000;

  /** Panel notes and command echoes start with their time like the server's lines: "[14:03:22] [panel] …". */
  const STAMP = /^\[\d\d:\d\d:\d\d\] /;
  const unstamped = (line) => line.replace(STAMP, '');
  /** What the mod logged while doing something the panel asked for: "[Server thread/INFO]: [panel] …". */
  const MOD_PANEL = /^\[[^\]]+\/(FATAL|ERROR|WARN|INFO|DEBUG|TRACE)\]: \[panel\] /;

  function lineClass(line) {
    if (unstamped(line).startsWith('[panel] ')) return 'panel';
    const mod = unstamped(line).match(MOD_PANEL);
    if (mod) return mod[1] === 'ERROR' || mod[1] === 'FATAL' ? 'poor' : mod[1] === 'WARN' ? 'warn' : 'panel';
    if (unstamped(line).startsWith('> ')) return 'panel cmd';
    if (/\b(ERROR|FATAL)\b|Exception|^\s+at /.test(line)) return 'poor';
    if (/\bWARN\b/.test(line)) return 'warn';
    return '';
  }

  // ── Console filters: level chips, debug lines, search ──
  let conFilter = 'all';
  let lastLevel = 'INFO';

  /** The line's level; stack trace lines ("at …", "Caused by") belong to the line above them. */
  function lineLevel(line) {
    if (unstamped(line).startsWith('[panel] ') || unstamped(line).startsWith('> ')) return 'PANEL';
    // The mod's lines for panel requests: a Panel entry, unless they're warnings or errors (those keep their level).
    const mod = unstamped(line).match(MOD_PANEL);
    if (mod) return (lastLevel = ['INFO', 'DEBUG', 'TRACE'].includes(mod[1]) ? 'PANEL' : mod[1]);
    const m = line.match(/\/(ERROR|FATAL|WARN|INFO|DEBUG|TRACE)\]/);
    if (m) return (lastLevel = m[1]);
    if (/^\s+at |^\s*Caused by:|^\s*\.\.\. \d+ more/.test(line)) return lastLevel;
    return (lastLevel = /\b(ERROR|FATAL)\b|Exception/.test(line) ? 'ERROR' : /\bWARN/.test(line) ? 'WARN' : 'INFO');
  }

  function lineVisible(div) {
    const level = div.dataset.level;
    const q = $('pn-console-search').value.trim().toLowerCase();
    if (q && !div.textContent.toLowerCase().includes(q)) return false;
    if (!$('pn-console-debug').checked && (level === 'DEBUG' || level === 'TRACE')) return false;
    switch (conFilter) {
      case 'errors': return level === 'ERROR' || level === 'FATAL';
      case 'warnings': return level === 'WARN';
      // The mod's lines ("[panel] Section: …", warnings and errors too) and the panel's own notes; not other mods' lines
      // that only name an NCC dimension (Distant Horizons' "…[nicecontrolcenter:dungeons]…").
      case 'ncc': return level === 'PANEL' || MOD_PANEL.test(unstamped(div.textContent));
      default: return true;
    }
  }

  function refilterConsole() {
    for (const div of $('pn-log').children) div.hidden = !lineVisible(div);
    if ($('pn-console-follow').checked) $('pn-log').scrollTop = $('pn-log').scrollHeight;
  }

  $('pn-console-filters').addEventListener('click', (e) => {
    const b = e.target.closest('[data-confilter]');
    if (!b) return;
    conFilter = b.dataset.confilter;
    $('pn-console-filters').querySelectorAll('[data-confilter]').forEach((x) => x.classList.toggle('active', x === b));
    refilterConsole();
  });
  $('pn-console-debug').addEventListener('change', refilterConsole);

  /** A mod line's section ("Claims: …", "Nice Actions: …") and the area each one is coloured by (else admin). */
  const LOG_SECTION = /^([A-Z][A-Za-z-]*(?: [A-Za-z-]+){0,3}): /;
  const LOG_AREAS = Object.fromEntries([
    ...['Claims', 'Market', 'Pets', 'Rewards', 'Perks', 'Fly', 'Hubs', 'Players', 'Map'].map((k) => [k, 'players']),
    ...['Games', 'Dungeons', 'Points'].map((k) => [k, 'games']),
    ...['Performance', 'Pregen', 'Chunks', 'Borders', 'Lag', 'Reports', 'Checks', 'Reload'].map((k) => [k, 'perf']),
  ]);

  /** Notes made here in the browser get the time like the rest. */
  const panelNote = (text) => `[${new Date().toTimeString().slice(0, 8)}] [panel] ${text}`;

  function addLines(lines) {
    const log = $('pn-log');
    const frag = document.createDocumentFragment();
    for (const line of lines) {
      const div = document.createElement('div');
      div.className = lineClass(line);
      div.dataset.level = lineLevel(line);
      // Everything the panel itself writes (its notes and the commands sent from here) gets one "Panel" mark.
      const rest = unstamped(line);
      const mod = rest.match(MOD_PANEL);
      if (div.dataset.level === 'PANEL' || mod) {
        const stamp = line.slice(0, line.length - rest.length);
        const text = mod ? rest.slice(mod[0].length) : rest.startsWith('[panel] ') ? rest.slice(8) : '/' + rest.slice(2).replace(/^\//, '');
        div.append(stamp, Object.assign(document.createElement('span'), { className: 'pn-log-tag', textContent: 'Panel' }), ' ');
        // The mod's lines start with their section ("Claims: …"): coloured by its area, so it's easy to see what's going on.
        const sec = text.match(LOG_SECTION);
        if (sec) div.append(Object.assign(document.createElement('span'), { className: 'pn-log-sec', textContent: sec[1] }), text.slice(sec[1].length));
        else div.append(text);
        if (sec) div.lastElementChild.dataset.area = LOG_AREAS[sec[1]] || 'admin';
      } else {
        div.textContent = line;
      }
      div.hidden = !lineVisible(div);
      frag.appendChild(div);
    }
    log.appendChild(frag);
    while (log.childElementCount > MAX_LINES) log.firstElementChild.remove();
    if ($('pn-console-follow').checked) log.scrollTop = log.scrollHeight;
  }

  function openConsole() {
    closeConsole();
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + location.pathname.replace(/[^/]*$/, '') + 'api/console';
    socket = new WebSocket(url);
    consoleHeard = Date.now();
    socket.onmessage = (e) => {
      consoleHeard = Date.now();
      const msg = JSON.parse(e.data);
      if (msg.ping) return;
      if (msg.history) {
        $('pn-log').textContent = '';
        addLines(msg.history);
      } else if (msg.line != null) {
        addLines([msg.line]);
      }
    };
    socket.onclose = (e) => {
      socket = null;
      if (e.code === 4401) return showLogin();
      if (e.code === 4403) return;
      if (loggedIn) reconnect = setTimeout(() => { reconnect = null; openConsole(); }, 3000);
    };
  }

  // The server sends something at least every 25 s. A connection that went quiet (sleep, network
  // change, a proxy dropping it without closing) is replaced, so the console never needs a reload.
  let consoleHeard = 0;
  function checkConsole() {
    if (!loggedIn || !can('console.read')) return;
    const dead = !socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING;
    if ((socket && socket.readyState === WebSocket.OPEN && Date.now() - consoleHeard > 70000) || (dead && !reconnect)) openConsole();
  }
  setInterval(checkConsole, 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkConsole(); });
  window.addEventListener('online', () => checkConsole());

  function closeConsole() {
    clearTimeout(reconnect);
    reconnect = null;
    if (socket) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
  }

  $('pn-console-search').addEventListener('input', refilterConsole);

  $('pn-command-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('pn-command');
    const command = input.value.trim();
    if (!command) return;
    try {
      await api('api/server/command', { command });
      input.value = '';
    } catch (err) {
      addLines([panelNote(err.message)]);
    }
  });

  /** "Show to ops in game": commands run here appear for operators in chat. Off by default. */
  async function loadConsoleOps() {
    const wrap = $('pn-console-ops-wrap');
    wrap.hidden = !can('settings.server') || !can('server.view');
    if (wrap.hidden) return;
    try {
      $('pn-console-ops').checked = !!(await api('api/settings')).settings.consoleToOps;
    } catch (e) {
      wrap.hidden = true;
    }
  }
  $('pn-console-ops').addEventListener('change', async (e) => {
    const on = e.target.checked;
    try {
      await api('api/console/ops', { on });
      addLines([panelNote(`Commands run here are ${on ? 'now shown to operators in game' : 'no longer shown to operators in game'}.`)]);
    } catch (err) {
      e.target.checked = !on;
      addLines([panelNote(err.message)]);
    }
  });

  // ── Settings ───────────────────────────────────────────────────────────

  let presets = [];

  function fillSettings(view) {
    const form = $('pn-settings');
    presets = view.presets;
    form.preset.innerHTML = presets.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    form.javaPath.innerHTML = view.runtimes.map((r) => `<option value="${esc(r)}">${esc(r === 'java' ? 'Built-in (Java 25)' : r)}</option>`).join('');
    const s = view.settings;
    for (const [key, value] of Object.entries(s)) {
      const field = form.elements[key];
      if (!field) continue;
      if (field.type === 'checkbox') field.checked = !!value;
      else field.value = value;
    }
    $('pn-preview').textContent = view.command;
    Dirty.reset('settings');
  }

  function readSettings() {
    const form = $('pn-settings');
    return {
      autoStart: form.autoStart.checked,
      autoRestart: form.autoRestart.checked,
      companionMod: form.companionMod.checked,
      memoryMinMb: Number(form.memoryMinMb.value),
      memoryMaxMb: Number(form.memoryMaxMb.value),
      preset: form.preset.value,
      javaPath: form.javaPath.value,
      serverJar: form.serverJar.value.trim(),
      stopTimeoutSeconds: Number(form.stopTimeoutSeconds.value),
      customArgs: form.customArgs.value.trim(),
    };
  }

  /** The preview follows the form while typing; the server builds the real one on save. */
  function previewCommand() {
    const s = readSettings();
    const preset = presets.find((p) => p.id === s.preset);
    const flags = preset && preset.flags.replace('{softMax}', Math.floor(s.memoryMaxMb / 8) * 7);
    $('pn-preview').textContent = [s.javaPath, `-Xms${s.memoryMinMb}M`, `-Xmx${s.memoryMaxMb}M`, flags, s.customArgs, '-jar', s.serverJar, 'nogui']
      .filter(Boolean).join(' ');
  }

  async function loadSettings() {
    try {
      fillSettings(await api('api/settings'));
    } catch (e) { /* the form stays empty; saving shows the error */ }
  }

  /**
   * Where the container's memory goes: the Minecraft process (its heap plus what Java and the mods use outside
   * it), the panel, and the file cache the kernel gives back when needed (Linux containers only).
   */
  async function loadMemory() {
    let m;
    try {
      m = (await api('api/server?memory=1')).memory;
    } catch (e) {
      return;
    }
    const box = $('pn-memory');
    if (!m || (!m.server && !m.container)) {
      box.hidden = true;
      return;
    }
    const gb = (b) => (b / 1073741824).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' GB';
    const heap = Number($('pn-settings').memoryMaxMb.value) * 1048576;
    const rows = [];
    if (m.server) rows.push(['Minecraft server', gb(m.server), heap ? `${gb(heap)} heap (maximum memory) plus ${gb(Math.max(0, m.server - heap))} outside it: Java itself, mods' code, network buffers and native libraries (Distant Horizons' database, C2ME…)` : '']);
    if (m.panel) rows.push(['Panel', gb(m.panel), `map, backups, website sync; heap limit ${gb(m.panelHeapMax)}`]);
    if (m.container) rows.push(['Whole container', gb(m.container), m.fileCache ? `incl. ${gb(m.fileCache)} file cache (region files, backups): Docker counts it, but the system gives it back as soon as something needs memory` : '']);
    box.innerHTML = `<p class="pn-preview-label">Memory right now</p><dl>${rows.map(([k, v, note]) => `<dt>${esc(k)}</dt><dd><b>${esc(v)}</b>${note ? ` <span class="pn-hint">${esc(note)}</span>` : ''}</dd>`).join('')}</dl>`;
    box.hidden = false;
  }

  $('pn-settings').addEventListener('input', previewCommand);
  $('pn-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      fillSettings(await api('api/settings', readSettings()));
      formMsg('pn-settings-msg', 'Saved. Applies on the next start.', true);
    } catch (err) {
      formMsg('pn-settings-msg', err.message, false);
    }
  });

  // ── Users and roles ────────────────────────────────────────────────────

  let accounts = null;
  const dateTime = (t) => t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never';

  function dbNotice(text) {
    $('pn-db-notice').hidden = !text;
    $('pn-db-notice').textContent = text || '';
    // Without the database there's nothing to list or create, so only the notice stays.
    document.querySelectorAll('#pn-app .np-tab-panel[data-tab="users"] > .np-card').forEach((c) => { c.hidden = !!text; });
  }

  async function loadUsers() {
    try {
      accounts = await api('api/users');
      dbNotice('');
      renderUsers();
      renderRoles();
    } catch (err) {
      dbNotice(err.message);
    }
  }

  function roleName(id) {
    const r = accounts.roles.find((x) => x.id === id);
    return r ? r.name : '?';
  }

  /** Profile pictures for [data-avatar] elements; the first letter stays where there's none. */
  // Remembered per page load, so a re-drawn list shows the picture at once instead of the letter first.
  const avatarSeen = new Map();
  function loadAvatars(root) {
    root.querySelectorAll('[data-avatar]').forEach((el) => {
      const url = `api/avatar/${encodeURIComponent(el.dataset.avatar)}`;
      const show = () => { el.style.backgroundImage = `url("${url}")`; el.classList.add('pic'); };
      const known = avatarSeen.get(url);
      if (known === true) { show(); return; }
      if (known === false) return;
      const img = new Image();
      img.onload = () => { avatarSeen.set(url, true); show(); };
      img.onerror = () => avatarSeen.set(url, false);
      img.src = url;
    });
  }

  /**
   * innerHTML for things re-drawn on a timer: nothing happens when it's the same, and pictures already
   * on screen are kept (moved into the new markup) so they don't flash while reloading.
   */
  const drawn = new WeakMap();
  function setHtml(el, html) {
    if (!el) return false;
    // Skipped only if nothing else wrote into it since (an error message, say).
    const last = drawn.get(el);
    if (last && last.html === html && last.first === el.firstChild) return false;
    const t = document.createElement('template');
    t.innerHTML = html;
    const old = new Map();
    el.querySelectorAll('img[src]').forEach((img) => {
      // By the written src: in a template, relative ones aren't resolved, so img.src would never match.
      const src = img.getAttribute('src');
      if (!old.has(src)) old.set(src, []);
      old.get(src).push(img);
    });
    t.content.querySelectorAll('img[src]').forEach((img) => {
      const reuse = old.get(img.getAttribute('src'));
      if (reuse && reuse.length) {
        const keep = reuse.shift();
        keep.className = img.className;
        img.replaceWith(keep);
      }
    });
    el.replaceChildren(t.content);
    drawn.set(el, { html, first: el.firstChild });
    return true;
  }

  function renderUsers() {
    $('pn-env-note').textContent = `${accounts.envAdmin} (from the container settings) can always log in and isn't listed here.`;
    $('pn-user-rows').innerHTML = accounts.users.map((u) => `<tr class="${u.disabled ? 'disabled' : ''}" data-user="${u.id}">
      <td class="name"><span class="pn-user-cell"><span class="pn-avatar small" data-avatar="${esc(u.name)}">${esc(u.name.slice(0, 1).toUpperCase())}</span><span>${esc(u.name)}${u.disabled ? '<small>disabled</small>' : ''}</span></span></td>
      <td><div class="np-chips">${u.roles.map((r) => `<span class="np-chip">${esc(roleName(r))}</span>`).join('') || '<span class="np-chip">no role</span>'}</div></td>
      <td>${esc(dateTime(u.lastLogin))}</td>
      <td><div class="pn-row-actions">
        <button type="button" class="np-btn small" data-user-act="edit">Edit</button>
        <button type="button" class="np-btn small" data-user-act="toggle">${u.disabled ? 'Enable' : 'Disable'}</button>
        <button type="button" class="np-btn small danger" data-user-act="delete">Delete</button>
      </div></td></tr>`).join('') || '<tr><td colspan="4" class="np-empty">No users yet. Create the first one below.</td></tr>';
    loadAvatars($('pn-user-rows'));
    resetUserForm();
  }

  function resetUserForm(user) {
    const form = $('pn-user-form');
    form.id.value = user ? user.id : '';
    form.name.value = user ? user.name : '';
    form.name.disabled = !!user;
    form.password.value = '';
    $('pn-user-form-title').textContent = user ? 'Edit ' + user.name : 'New user';
    $('pn-user-submit').textContent = user ? 'Save' : 'Create user';
    $('pn-user-pw-label').textContent = user ? 'New password (leave empty to keep it)' : 'Password';
    $('pn-user-cancel').hidden = !user;
    const chosen = user ? user.roles : [];
    $('pn-user-roles').innerHTML = accounts.roles.map((r) => `<label><input type="checkbox" value="${r.id}" ${chosen.includes(r.id) ? 'checked' : ''}> ${esc(r.name)}</label>`).join('');
  }

  function formMsg(id, text, ok) {
    $(id).className = 'np-form-msg ' + (ok ? 'ok' : 'error');
    $(id).textContent = text;
    Dirty.saved(id, ok);
  }

  // ── Unsaved changes ─────────────────────────────────────────────────────
  // A settings form's Save button (and a Cancel next to it) only shows once something differs from what
  // was loaded. Cancel loads the saved values again. Lists that grow and shrink count as changes too.

  const Dirty = (() => {
    const forms = new Map();
    /** The fields' values, leaving out search boxes and anything marked data-dirty-ignore. */
    const fields = (el) => JSON.stringify([...el.querySelectorAll('input, select, textarea')]
      .filter((i) => !i.closest('[data-dirty-ignore]') && !['search', 'file', 'button', 'submit'].includes(i.type))
      .map((i) => (i.type === 'checkbox' || i.type === 'radio' ? i.checked : i.value)));
    const state = (f) => fields(f.el) + (f.extra ? JSON.stringify(f.extra()) : '');

    function show(f, on) {
      f.dirty = on;
      f.el.classList.toggle('pn-dirty', on);
      for (const b of f.buttons) b.hidden = !on;
      if (f.bar) {
        // After saving, the bar stays a moment so "Saved." can be read.
        if (on) {
          clearTimeout(f.barTimer);
          f.barTimer = null;
          f.bar.hidden = false;
        } else if (!f.barTimer && !f.bar.hidden) {
          f.barTimer = setTimeout(() => { f.barTimer = null; if (!f.dirty) f.bar.hidden = true; }, f.justSaved ? 2500 : 0);
        }
      }
      f.justSaved = false;
    }
    function check(f) {
      if (f.snap === null) return;
      show(f, state(f) !== f.snap);
    }

    return {
      /** name: key; el: the form or card; saveButtons: what to show/hide; reload: what Cancel does; extra(): state kept outside the fields. */
      track(name, el, { saveButtons, reload, extra }) {
        const f = { el, reload, extra, snap: null, dirty: false, buttons: [], bar: null };
        const saves = saveButtons || [...el.querySelectorAll('button[type="submit"]')];
        for (const save of saves) {
          const cancel = document.createElement('button');
          cancel.type = 'button';
          cancel.className = 'np-btn';
          cancel.innerHTML = '<i class="bi bi-x-lg"></i> Cancel';
          cancel.addEventListener('click', () => { f.snap = null; show(f, false); reload(); });
          save.after(cancel);
          f.buttons.push(save, cancel);
          save.addEventListener('click', () => { f.saving = true; });
          if (save.parentElement.classList.contains('pn-sticky-save')) f.bar = save.parentElement;
        }
        el.addEventListener('submit', () => { f.saving = true; });
        const recheck = () => check(f);
        el.addEventListener('input', recheck);
        el.addEventListener('change', recheck);
        // Rows added or removed (rules, chips) count too.
        new MutationObserver(() => queueMicrotask(recheck)).observe(el, { childList: true, subtree: true });
        forms.set(name, f);
        show(f, false);
      },
      /** The form was just filled from the server: this is the saved state. */
      reset(name) {
        const f = forms.get(name);
        if (!f) return;
        f.snap = state(f);
        show(f, false);
      },
      /** A success message after Save: the current state is the saved one. */
      saved(msgId, ok) {
        const msg = document.getElementById(msgId);
        for (const f of forms.values()) {
          if (!f.saving || !f.el.contains(msg) && !(f.bar && f.bar.contains(msg))) continue;
          f.saving = false;
          if (ok) { f.snap = state(f); f.justSaved = true; show(f, false); }
        }
      },
      any: () => [...forms.values()].some((f) => f.dirty),
      /**
       * Someone else saved settings: every form without unsaved changes loads the new state (now if it's on screen,
       * else when it's next shown). Forms with unsaved changes stay as they are; their Save is refused if it was
       * theirs that changed (the server checks), and Cancel loads the new state.
       */
      remote() {
        let dirtyShown = false;
        for (const f of forms.values()) {
          if (f.dirty) {
            if (shown(f.el)) dirtyShown = true;
            continue;
          }
          if (shown(f.el)) {
            f.snap = null;
            f.reload();
          } else f.stale = true;
        }
        return dirtyShown;
      },
      /** Forms that went stale while hidden and are on screen now: loaded again. */
      refreshStale() {
        for (const f of forms.values()) {
          if (!f.stale || f.dirty || !shown(f.el)) continue;
          f.stale = false;
          f.snap = null;
          f.reload();
        }
      },
    };
  })();
  /** On screen (not in a hidden tab). */
  function shown(el) {
    return !!el && el.getClientRects().length > 0;
  }
  setInterval(() => Dirty.refreshStale(), 1500);

  // Saves made in other panels, as they happen.
  let live = null;
  let liveRetry = 0;
  function connectLive() {
    if (live || !loggedIn) return;
    const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + location.pathname.replace(/[^/]*$/, '') + 'api/live';
    try {
      live = new WebSocket(url);
    } catch (e) {
      live = null;
      return;
    }
    live.onopen = () => { liveRetry = 0; };
    live.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (!m || m.tab === TAB) return;
      const dirtyShown = Dirty.remote();
      liveNotice(m.by, m.path, dirtyShown);
    };
    live.onclose = () => {
      live = null;
      if (loggedIn) setTimeout(connectLive, Math.min(30000, 1000 * 2 ** liveRetry++));
    };
  }
  function closeLive() {
    if (!live) return;
    const s = live;
    live = null;
    s.onclose = null;
    s.close();
  }
  /** A short note in the corner: who saved what (a warning when this page has unsaved changes). */
  function liveNotice(by, path, warn) {
    let box = $('pn-live-toasts');
    if (!box) {
      box = document.createElement('div');
      box.id = 'pn-live-toasts';
      box.className = 'np-toasts pn-toasts';
      box.setAttribute('aria-live', 'polite');
      document.body.appendChild(box);
      box.addEventListener('click', (e) => e.target.closest('.np-toast')?.remove());
    }
    const what = String(path || '').replace(/^api\//, '').replace(/\//g, ' › ');
    const t = document.createElement('div');
    t.className = 'np-toast';
    t.innerHTML = `<div class="np-toast-body"><b>${esc(by)} saved ${esc(what)}</b><span>${warn
      ? 'This page has unsaved changes: if they are on the same settings, Save will be refused so nothing of theirs is lost. Cancel loads their version.'
      : 'Pages you have open show it now.'}</span></div><button type="button" class="np-toast-close" aria-label="Dismiss"><i class="bi bi-x"></i></button>`;
    box.appendChild(t);
    setTimeout(() => t.remove(), warn ? 15000 : 6000);
  }

  window.addEventListener('beforeunload', (e) => { if (Dirty.any()) { e.preventDefault(); e.returnValue = ''; } });

  // ── Sorting tables ──────────────────────────────────────────────────────
  // Every table's column headers sort it (click again: the other way). The order stays when the table is drawn
  // again. Tables of input rows (editors) aren't sorted; a row spanning all columns right after another (details)
  // moves with it.
  const TableSort = (() => {
    const state = new Map();
    const key = (t) => t.id || [...document.querySelectorAll('table.np-table')].indexOf(t);
    const busy = new WeakSet();
    const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i;
    function value(td) {
      if (!td) return { kind: 2, v: '' };
      const raw = (td.dataset.sort ?? td.textContent).trim();
      if (raw === '' || raw === '—' || raw === '-') return { kind: 2, v: '' };
      const n = raw.match(/^[+-−]?\s*\d[\d,]*(\.\d+)?/);
      if (n && td.dataset.sort === undefined && !MONTH.test(raw)) return { kind: 0, v: Number(n[0].replace(/[,\s]/g, '').replace('−', '-')) };
      if (td.dataset.sort !== undefined && raw !== '' && !Number.isNaN(Number(raw))) return { kind: 0, v: Number(raw) };
      if (MONTH.test(raw) && /\d/.test(raw)) { const d = Date.parse(raw.replace(/ · .*/, '')); if (Number.isFinite(d)) return { kind: 0, v: d }; }
      return { kind: 1, v: raw.toLowerCase() };
    }
    // Tables put in order by hand (OrderRows) show that order.
    const sortable = (t) => t.tBodies[0] && !t.classList.contains('pn-order') && !t.tBodies[0].querySelector('input:not([type="checkbox"]), select, textarea');
    function apply(t) {
      if (t.classList.contains('pn-order')) return;
      const s = state.get(key(t));
      t.querySelectorAll('thead th').forEach((th, i) => {
        th.classList.toggle('pn-sort-asc', !!s && s.col === i && s.dir > 0);
        th.classList.toggle('pn-sort-desc', !!s && s.col === i && s.dir < 0);
        if (th.textContent.trim()) th.classList.add('pn-sortable');
      });
      if (!s || !sortable(t)) return;
      const body = t.tBodies[0];
      const groups = [];
      for (const tr of [...body.rows]) {
        const span = tr.cells.length === 1 && tr.cells[0].colSpan > 1;
        if (span && groups.length) groups[groups.length - 1].push(tr);
        else groups.push([tr]);
      }
      // A lone spanning row is an empty-state line: nothing to sort.
      if (groups.length < 2) return;
      const sorted = groups.map((g, i) => ({ g, i, v: value(g[0].cells[s.col]) })).sort((a, b) => {
        if (a.v.kind !== b.v.kind) return a.v.kind - b.v.kind;
        const c = a.v.kind === 1 ? a.v.v.localeCompare(b.v.v, undefined, { numeric: true }) : a.v.v - b.v.v;
        return (c || a.i - b.i) * (a.v.kind === 2 ? 1 : s.dir);
      });
      if (sorted.every((x, i) => x.i === i)) return;
      busy.add(t);
      for (const x of sorted) for (const tr of x.g) body.appendChild(tr);
      queueMicrotask(() => busy.delete(t));
    }
    document.addEventListener('click', (e) => {
      const th = e.target.closest('table.np-table thead th');
      if (!th || e.target.closest('input, button, select, a') || !th.textContent.trim()) return;
      const t = th.closest('table');
      if (!sortable(t)) return;
      const col = [...th.parentElement.children].indexOf(th);
      const s = state.get(key(t));
      state.set(key(t), { col, dir: s && s.col === col ? -s.dir : 1 });
      apply(t);
    });
    // Drawn again (new data): sorted the same way again.
    const watch = (t) => new MutationObserver(() => { if (!busy.has(t)) apply(t); }).observe(t, { childList: true, subtree: true });
    document.querySelectorAll('table.np-table').forEach((t) => { watch(t); apply(t); });
    return { apply };
  })();

  // ── Rows put in order by hand ──
  // Drag a row by its grip (mouse or touch), or press the arrow keys on it; Escape puts a dragged row back.
  // save(order, table) gets the old positions in their new order and draws the table again.
  const dragGrip = (name, on) => (on ? `<button type="button" class="pn-drag" title="Drag to change the order" aria-label="Move ${esc(name)} (arrow keys)"><i class="bi bi-grip-vertical"></i></button>` : '');
  const reordered = (list, order) => order.map((i) => list[i]);
  function orderRows(root, save) {
    let busy = false;
    const tables = () => (root.tagName === 'TABLE' ? [root] : [...root.querySelectorAll('table.pn-order')]);
    async function commit(table, before) {
      const order = [...table.tBodies[0].rows].map((r) => before.indexOf(r));
      if (order.every((x, i) => x === i)) return;
      busy = true;
      try { await save(order, table); } finally { busy = false; }
    }
    root.addEventListener('pointerdown', (e) => {
      const grip = e.target.closest('.pn-drag');
      if (!grip || busy || e.button) return;
      e.preventDefault();
      grip.focus({ preventScroll: true });
      const row = grip.closest('tr');
      const table = grip.closest('table');
      const body = table.tBodies[0];
      const before = [...body.rows];
      busy = true;
      row.classList.add('pn-dragging');
      document.body.classList.add('pn-ordering');
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (ev.clientY < 90) window.scrollBy(0, -12); else if (ev.clientY > innerHeight - 60) window.scrollBy(0, 12);
        const next = [...body.rows].find((r) => { const b = r.getBoundingClientRect(); return r !== row && ev.clientY < b.top + b.height / 2; }) || null;
        if (next !== row.nextElementSibling) body.insertBefore(row, next);
      };
      const end = (ev) => {
        if (ev.type === 'keydown' ? ev.key !== 'Escape' : ev.pointerId !== e.pointerId) return;
        document.removeEventListener('pointermove', move);
        for (const t of ['pointerup', 'pointercancel', 'keydown']) document.removeEventListener(t, end);
        row.classList.remove('pn-dragging');
        document.body.classList.remove('pn-ordering');
        busy = false;
        // Drawn again while dragging (someone else saved): nothing to save.
        if (!row.isConnected) return;
        if (ev.type === 'pointerup') commit(table, before); else body.append(...before);
      };
      document.addEventListener('pointermove', move);
      for (const t of ['pointerup', 'pointercancel', 'keydown']) document.addEventListener(t, end);
    });
    root.addEventListener('keydown', async (e) => {
      const grip = e.target.closest('.pn-drag');
      if (!grip || busy || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      e.preventDefault();
      const row = grip.closest('tr');
      const table = grip.closest('table');
      const before = [...table.tBodies[0].rows];
      const to = before.indexOf(row) + (e.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= before.length) return;
      const at = tables().indexOf(table);
      if (e.key === 'ArrowUp') before[to].before(row); else before[to].after(row);
      await commit(table, before);
      tables()[at]?.tBodies[0].rows[to]?.querySelector('.pn-drag')?.focus();
    });
  }

  // The browser never blocks a Save by itself: a saved value off a field's step (2304 MB with steps of 256) made it
  // refuse silently. The panel checks every value and says what's wrong.
  document.querySelectorAll('form').forEach((f) => { f.noValidate = true; });

  $('pn-user-rows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-user-act]');
    if (!b) return;
    const user = accounts.users.find((u) => u.id === Number(b.closest('tr').dataset.user));
    if (!user) return;
    const act = b.dataset.userAct;
    if (act === 'edit') {
      resetUserForm(user);
      $('pn-user-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (act === 'delete' && !confirm(`Delete ${user.name}? This can't be undone.`)) return;
    try {
      if (act === 'toggle') await api('api/users/' + user.id, { disabled: !user.disabled });
      else await api('api/users/' + user.id + '/delete', {});
      loadUsers();
    } catch (err) {
      alert(err.message);
    }
  });

  $('pn-user-cancel').addEventListener('click', () => resetUserForm());

  $('pn-user-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const roles = [...$('pn-user-roles').querySelectorAll('input:checked')].map((i) => i.value);
    try {
      if (form.id.value) {
        const body = { roles };
        if (form.password.value) body.password = form.password.value;
        await api('api/users/' + form.id.value, body);
        formMsg('pn-user-msg', 'Saved.', true);
      } else {
        await api('api/users', { name: form.name.value.trim(), password: form.password.value, roles });
        formMsg('pn-user-msg', 'User created.', true);
      }
      loadUsers();
    } catch (err) {
      formMsg('pn-user-msg', err.message, false);
    }
  });

  function permLabel(id) {
    if (id === '*') return 'Everything';
    const p = accounts.permissions.find((x) => x.id === id);
    return p ? p.label : id;
  }

  function renderRoles() {
    $('pn-role-list').innerHTML = accounts.roles.map((r) => `<div class="pn-role" data-role="${r.id}">
      <b>${esc(r.name)}</b>
      <div class="np-chips">${r.permissions.map((p) => `<span class="np-chip">${esc(permLabel(p))}</span>`).join('') || '<span class="np-chip">nothing</span>'}</div>
      <small class="np-form-msg">${r.users} user${r.users === 1 ? '' : 's'}</small>
      <div class="pn-role-actions">
        ${r.permissions.includes('*') ? '' : '<button type="button" class="np-btn small" data-role-act="edit">Edit</button>'}
        ${r.builtin ? '' : '<button type="button" class="np-btn small danger" data-role-act="delete">Delete</button>'}
      </div></div>`).join('');
    resetRoleForm();
  }

  function resetRoleForm(role) {
    const form = $('pn-role-form');
    form.id.value = role ? role.id : '';
    form.name.value = role ? role.name : '';
    form.name.disabled = !!(role && role.builtin);
    $('pn-role-form-title').textContent = role ? 'Edit ' + role.name : 'New role';
    $('pn-role-submit').textContent = role ? 'Save' : 'Create role';
    $('pn-role-cancel').hidden = !role;
    const chosen = role ? role.permissions : [];
    $('pn-role-perms').innerHTML = accounts.permissions.map((p) => `<label><input type="checkbox" value="${esc(p.id)}" ${chosen.includes(p.id) ? 'checked' : ''}>
      <span><small>${esc(p.group)}</small>${esc(p.label)}</span></label>`).join('');
  }

  $('pn-role-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-role-act]');
    if (!b) return;
    const role = accounts.roles.find((r) => r.id === Number(b.closest('.pn-role').dataset.role));
    if (!role) return;
    if (b.dataset.roleAct === 'edit') {
      resetRoleForm(role);
      $('pn-role-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!confirm(`Delete the role ${role.name}? Users keep their other roles.`)) return;
    try {
      await api('api/roles/' + role.id + '/delete', {});
      loadUsers();
    } catch (err) {
      alert(err.message);
    }
  });

  $('pn-role-cancel').addEventListener('click', () => resetRoleForm());

  $('pn-role-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const permissions = [...$('pn-role-perms').querySelectorAll('input:checked')].map((i) => i.value);
    try {
      await api('api/roles', { id: form.id.value ? Number(form.id.value) : null, name: form.name.value.trim(), permissions });
      formMsg('pn-role-msg', form.id.value ? 'Saved.' : 'Role created.', true);
      loadUsers();
    } catch (err) {
      formMsg('pn-role-msg', err.message, false);
    }
  });

  // ── Audit log ──────────────────────────────────────────────────────────

  let auditOldest = 0;

  // Audit entries by area: the filter chips, and an icon and colour per row.
  const AUDIT_AREAS = [
    ['logins', 'Logins', 'bi-box-arrow-in-right', 'login,logout,account'],
    ['server', 'Server & console', 'bi-terminal', 'server,console,maintenance,schedule'],
    ['files', 'Files', 'bi-folder2', 'files,sftp'],
    ['backups', 'Backups', 'bi-archive', 'backup'],
    ['world', 'World', 'bi-globe-americas', 'world,map,performance,dashboard'],
    ['community', 'Players & community', 'bi-people', 'players,claims,hubs,market,pets,discord'],
    ['settings', 'Settings', 'bi-sliders', 'settings,serverlist,tweaks,rewards,info,branding,commands'],
    ['updates', 'Updates', 'bi-cloud-arrow-down', 'versions'],
    ['users', 'Users & roles', 'bi-person-gear', 'user,role'],
  ];
  const auditArea = (action) => {
    const prefix = String(action).split('.')[0];
    return AUDIT_AREAS.find((a) => a[3].split(',').includes(prefix));
  };
  const auditState = { area: '', user: '', lastDay: '' };

  async function loadAudit(fresh) {
    if (fresh) { auditOldest = 0; auditState.lastDay = ''; }
    const q = $('pn-audit-search').value.trim();
    const area = auditState.area ? AUDIT_AREAS.find((a) => a[0] === auditState.area)[3] : '';
    try {
      const data = await api(`api/audit?before=${auditOldest}&q=${encodeURIComponent(q)}&user=${encodeURIComponent(auditState.user)}&area=${encodeURIComponent(area)}`);
      if (data.users) {
        $('pn-audit-user').innerHTML = '<option value="">Everyone</option>' + data.users.map((u) => `<option value="${esc(u)}" ${u === auditState.user ? 'selected' : ''}>${esc(u)}</option>`).join('');
      }
      const today = new Date().toDateString();
      const yesterday = new Date(Date.now() - 86400000).toDateString();
      let rows = '';
      for (const e of data.entries) {
        const d = new Date(e.time);
        const day = d.toDateString();
        if (day !== auditState.lastDay) {
          auditState.lastDay = day;
          const label = day === today ? 'Today' : day === yesterday ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
          rows += `<tr class="pn-audit-day"><td colspan="4">${esc(label)}</td></tr>`;
        }
        const a = auditArea(e.action);
        const [prefix, ...rest] = String(e.action).split('.');
        const what = rest.length ? rest.join(' ') : prefix;
        const detail = e.detail || '';
        rows += `<tr>
          <td class="pn-audit-time" title="${esc(dateTime(e.time))}">${esc(d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</td>
          <td class="name">${esc(e.user || '–')}</td>
          <td><span class="pn-audit-act" data-area="${a ? a[0] : ''}"><i class="bi ${a ? a[2] : 'bi-dot'}"></i>${esc(prefix)}${rest.length ? ` <b>${esc(what)}</b>` : ''}</span></td>
          <td class="pn-audit-detail"><span title="${esc(detail)}">${esc(detail)}</span>${e.ip ? `<small>${esc(e.ip)}</small>` : ''}</td></tr>`;
      }
      if (fresh) $('pn-audit-rows').innerHTML = rows || '<tr><td colspan="4" class="np-empty">Nothing matches.</td></tr>';
      else $('pn-audit-rows').insertAdjacentHTML('beforeend', rows);
      if (data.entries.length) auditOldest = data.entries[data.entries.length - 1].id;
      $('pn-audit-more').hidden = data.entries.length < 100;
    } catch (err) {
      $('pn-audit-rows').innerHTML = `<tr><td colspan="4" class="np-empty">${esc(err.message)}</td></tr>`;
      $('pn-audit-more').hidden = true;
    }
  }

  $('pn-audit-areas').innerHTML = `<button type="button" class="np-filter active" data-area="">All</button>`
    + AUDIT_AREAS.map((a) => `<button type="button" class="np-filter" data-area="${a[0]}"><i class="bi ${a[2]}"></i> ${esc(a[1])}</button>`).join('');
  $('pn-audit-areas').addEventListener('click', (e) => {
    const b = e.target.closest('[data-area]');
    if (!b) return;
    auditState.area = b.dataset.area;
    $('pn-audit-areas').querySelectorAll('[data-area]').forEach((x) => x.classList.toggle('active', x === b));
    loadAudit(true);
  });
  $('pn-audit-user').addEventListener('change', (e) => { auditState.user = e.target.value; loadAudit(true); });
  let auditTimer = null;
  $('pn-audit-search').addEventListener('input', () => {
    clearTimeout(auditTimer);
    auditTimer = setTimeout(() => loadAudit(true), 300);
  });
  $('pn-audit-more').addEventListener('click', () => loadAudit(false));

  $('pn-dm-test').addEventListener('click', async () => {
    const player = $('pn-dm-test-name').value.trim();
    try {
      const r = await api('api/discord/testdm', { player });
      formMsg('pn-discord-msg', `Test DM sent to ${r.to}.`, true);
    } catch (err) {
      formMsg('pn-discord-msg', err.message, false);
    }
  });

  // ── Code of conduct ────────────────────────────────────────────────────

  const conduct = { texts: {}, lang: 'en_us' };

  async function loadConduct() {
    try {
      const d = await api('api/conduct');
      conduct.texts = d.texts;
      if (!conduct.texts.en_us) conduct.texts.en_us = '';
      conduct.lang = 'en_us';
      $('pn-coc-form').elements.enabled.checked = d.enabled;
      renderConduct();
      Dirty.reset('conduct');
    } catch (err) {
      formMsg('pn-coc-msg', err.message, false);
    }
    $('pn-coc-form').querySelectorAll('input, textarea, button').forEach((el) => { el.disabled = !can('settings.server'); });
  }

  function renderConduct() {
    $('pn-coc-langs').innerHTML = Object.keys(conduct.texts).sort((a, b) => (a === 'en_us' ? -1 : b === 'en_us' ? 1 : a.localeCompare(b)))
      .map((l) => `<button type="button" class="np-filter ${l === conduct.lang ? 'active' : ''}" data-lang="${esc(l)}">${esc(l)}${l === 'en_us' ? ' (fallback)' : ''}</button>`).join('');
    $('pn-coc-text').value = conduct.texts[conduct.lang] || '';
    $('pn-coc-remove').hidden = conduct.lang === 'en_us';
  }

  $('pn-coc-text').addEventListener('input', (e) => { conduct.texts[conduct.lang] = e.target.value; });
  $('pn-coc-langs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lang]');
    if (!b) return;
    conduct.lang = b.dataset.lang;
    renderConduct();
  });
  $('pn-coc-add').addEventListener('click', () => {
    const lang = (prompt('Language code, as in the game\'s language files (de_de, fr_fr, es_es…):') || '').trim().toLowerCase();
    if (!lang) return;
    if (!/^[a-z]{2,3}_[a-z]{2,4}$/.test(lang)) { formMsg('pn-coc-msg', `"${lang}" isn't a language code like de_de.`, false); return; }
    if (!(lang in conduct.texts)) conduct.texts[lang] = conduct.texts.en_us || '';
    conduct.lang = lang;
    renderConduct();
  });
  $('pn-coc-remove').addEventListener('click', () => {
    if (!confirm(`Remove the ${conduct.lang} text? Those players then see the English one.`)) return;
    delete conduct.texts[conduct.lang];
    conduct.lang = 'en_us';
    renderConduct();
  });
  $('pn-coc-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('api/conduct', { enabled: e.target.elements.enabled.checked, texts: conduct.texts });
      formMsg('pn-coc-msg', serverRunning ? 'Saved. The server shows it from the next restart.' : 'Saved.', true);
    } catch (err) {
      formMsg('pn-coc-msg', err.message, false);
    }
  });

  // ── Games ──────────────────────────────────────────────────────────────

  const gm = { settings: null, live: null, scores: null, headSkins: {}, dirty: false, removed: { arenas: [], points: [] } };
  /** Games and Arenas (wave arenas and their pools): one set of game settings, a save bar on each tab. */
  const GM_TABS = ['games', 'arenas'];
  const GM_SAVES = [['pn-gm-save', 'pn-gm-msg'], ['pn-ar-save', 'pn-ar-msg']];
  /** The lists that hold game cards (the same handlers on both). */
  const GM_LISTS = ['pn-gm-list', 'pn-ar-list'];
  const gmOn = (ev, fn) => GM_LISTS.forEach((id) => $(id).addEventListener(ev, fn));
  const gmNote = (text, ok) => ['pn-gm-note', 'pn-ar-note'].forEach((id) => formMsg(id, text, ok));
  /** A spot's key as the server makes it (Removed.spot): what the page deleted is sent by key, the rest stays. */
  const spotKey = (owner, field, p) => `${owner}|${field}|${p.dim}|${Math.round(p.x * 2)}|${Math.round(p.y * 2)}|${Math.round(p.z * 2)}`;
  /** Game cards start closed; the open ones are remembered (also across reloads). */
  const gmOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('pn-gm-open') || '[]'); } catch (e) { return []; } })());
  const gmKeepOpen = () => { try { localStorage.setItem('pn-gm-open', JSON.stringify([...gmOpen])); } catch (e) { /* private window */ } };
  const GAME_ICONS = { parkour: 'bi-bricks', race: 'bi-flag', maze: 'bi-grid-3x3', waves: 'bi-shield-shaded',
    ghasts: 'bi-fire', colorfloor: 'bi-grid-3x3-gap', anvils: 'bi-cloud-hail', treasure: 'bi-gem', fishing: 'bi-water', heads: 'bi-person-bounding-box',
    moles: 'bi-hammer', targets: 'bi-bullseye', gallery: 'bi-snow', chef: 'bi-cup-hot', lava: 'bi-thermometer-high', cubes: 'bi-box' };
  const GAME_LABELS = { waves: 'wave fight', ghasts: 'ghast deflect', colorfloor: 'colour floor', anvils: 'anvil rain', treasure: 'treasure grab', fishing: 'fishing frenzy', heads: 'head hunt',
    moles: 'whack-a-mole', targets: 'target practice', gallery: 'snowball gallery', chef: 'cauldron chef', lava: 'rising lava', cubes: 'sulfur billiards' };
  const GM_QUICK = ['ghasts', 'colorfloor', 'anvils', 'treasure', 'fishing', 'moles', 'targets', 'gallery', 'chef', 'lava', 'cubes'];
  const gmHigher = (type) => !['race', 'maze'].includes(type);
  const gmWord = { parkour: ['jump', 'jumps'], waves: ['wave', 'waves'], ghasts: ['ghast', 'ghasts'], colorfloor: ['colour', 'colours'], treasure: ['point', 'points'], fishing: ['point', 'points'], heads: ['head', 'heads'],
    moles: ['point', 'points'], targets: ['point', 'points'], gallery: ['point', 'points'], chef: ['point', 'points'], cubes: ['point', 'points'] };
  const gmScore = (type, v) => type === 'anvils' || type === 'lava' ? gmClock(v * 1000) : gmWord[type] ? `${v} ${gmWord[type][v === 1 ? 0 : 1]}` : gmClock(v);
  /** A game time like the mod shows it (Games.clock): MM:SS, or HH:MM:SS from an hour on. */
  const gmClock = (ms) => { const s = Math.floor(Math.max(0, ms) / 1000); const p = (n) => String(n).padStart(2, '0'); return s >= 3600 ? `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`; };

  async function loadGames() {
    if (gm.dirty && gm.settings) { renderArenas(); return; }
    try {
      const d = await api('api/games');
      gm.settings = d.settings;
      gm.live = d.live || null;
      gm.scores = d.scores || null;
      gm.headSkins = d.headSkins || {};
      gm.songs = d.songs || [];
      gm.weekly = d.weekly || null;
      try { gm.npcs = (await api('api/npcs')).settings.npcs; } catch (e) { gm.npcs = []; }
      await bossInfo();
      gm.dirty = false;
      gm.removed = { arenas: [], points: [] };
      renderArenas();
      GM_TABS.forEach((t) => Dirty.reset(t));
    } catch (err) {
      gmNote(err.message, false);
    }
  }

  /** The game templates: tiles on top of the Games tab; each opens its guide (guides/<type>.md). */
  const GM_TEMPLATES = [
    ['parkour', 'Infinite parkour', 'Jumps appear ahead, harder as you go; a lane per player.', 'solo'],
    ['race', 'Race course', 'Checkpoints in order, then the finish: running, boat or elytra.', 'solo'],
    ['maze', 'Maze', 'Generated; made new every day or after each finished run.', 'solo'],
    ['waves', 'Wave fight', 'A party of 1–4 fights waves of mobs and bosses (Arenas tab).', 'solo'],
    ['heads', 'Head hunt', 'Heads hidden in the world; a reward every few found.', 'solo'],
    ['ghasts', 'Ghast deflect', 'Hit the ghasts\' fireballs back with snowballs.', 'quick'],
    ['colorfloor', 'Colour floor', 'The called colour vanishes from a 3×3 grid, faster each refill.', 'quick'],
    ['anvils', 'Anvil rain', 'Dodge falling anvils; the last one standing wins.', 'quick'],
    ['treasure', 'Treasure grab', 'Grab the most glowing treasure before time\'s up.', 'quick'],
    ['fishing', 'Fishing frenzy', 'Every catch scores: fish, rare fish, treasure.', 'quick'],
    ['moles', 'Whack-a-mole', 'Hit the heads popping out of holes, not the bad ones.', 'quick'],
    ['targets', 'Target practice', 'Shoot targets; farther away and bullseyes score more.', 'quick'],
    ['gallery', 'Snowball gallery', 'Mobs walk past on lanes; hit them, spare the villagers.', 'quick'],
    ['chef', 'Cauldron chef', 'Cook what the cook NPC orders and serve it.', 'quick'],
    ['lava', 'Rising lava', 'Lava fills the tower from below; the last one standing wins.', 'quick'],
    ['cubes', 'Sulfur Billiards', 'Punch sulfur cubes into holes; the last hit scores (Minecraft 26.3 or newer).', 'quick'],
  ];
  /** Per card: the open tab (General, the game's own, Mobs, Bosses, Music, Rewards). */
  const gmTab = {};
  /** The list tools per tab (search, type, status, sort); kept across reloads, the search box not. */
  const gmView = (() => { try { return JSON.parse(localStorage.getItem('pn-gm-view')) || {}; } catch (e) { return {}; } })();
  const gmViewOf = (list) => (gmView[list] = { q: '', type: '', status: '', sort: 'name', ...(gmView[list] || {}) });
  const gmKeepView = () => {
    try { localStorage.setItem('pn-gm-view', JSON.stringify(Object.fromEntries(Object.entries(gmView).map(([k, v]) => [k, { ...v, q: '' }])))); } catch (e) { /* private window */ }
  };
  /** A setup step: done or still to do; "optional" ones don't count as to do. */
  const gmOk = (done, label, how, optional) => `<li class="${done ? 'done' : optional ? 'opt' : 'todo'}"><i class="bi ${done ? 'bi-check-circle-fill' : optional ? 'bi-dash-circle' : 'bi-circle'}"></i> <span>${label}${how ? ` <code>${how}</code>` : ''}</span></li>`;
  const gmBox = (min, max) => min && max ? `${Math.abs(max.x - min.x) + 1} × ${Math.abs(max.y - min.y) + 1} × ${Math.abs(max.z - min.z) + 1}` : '';
  const gmAt = (p) => p ? `${esc(dimShort(p.dim))} · ${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}` : '';

  /** The top of the Games tab: games on, the hub spawn, counts, and the template tiles. */
  function gmRenderTop(edit) {
    const s = gm.settings;
    $('pn-gm-enabled').checked = s.enabled;
    $('pn-gm-enabled').disabled = !edit;
    const games = s.arenas.filter((a) => a.type !== 'waves');
    const on = games.filter((a) => a.enabled).length;
    const playing = (gm.live || []).filter((x) => x.playing && games.some((a) => a.id === x.id)).reduce((n, x) => n + x.playing, 0);
    $('pn-gm-count').innerHTML = `<b>${games.length}</b> game${games.length === 1 ? '' : 's'} · <b>${on}</b> on${playing ? ` · <b class="pn-gm-live">${playing}</b> playing now` : ''}`;
    const hub = s.hub;
    $('pn-gm-hub').innerHTML = hub
      ? `<i class="bi bi-house-door"></i> Hub spawn <b>${gmAt(hub)}</b> <button type="button" class="np-btn small" id="pn-gm-hub-clear" title="Clear the hub spawn" ${edit ? '' : 'disabled'}><i class="bi bi-x-lg"></i></button>`
      : `<i class="bi bi-house-door"></i> Hub spawn <b class="pn-dg-warnchip">not set</b> <code>/game spawn set</code>`;
    const count = (t) => s.arenas.filter((a) => a.type === t).length;
    const tile = ([t, label, desc]) => `<button type="button" class="pn-gm-tile" data-guide="${t}" title="Open the ${esc(label)} guide">
        <i class="bi ${GAME_ICONS[t]}"></i><span><b>${esc(label)}</b><small>${esc(desc)}</small></span>${count(t) ? `<span class="np-chip">${count(t)}</span>` : ''}</button>`;
    const group = (g, title) => `<div class="pn-gm-tgroup"><h4>${title}</h4><div class="pn-gm-templates">${GM_TEMPLATES.filter((x) => x[3] === g).map(tile).join('')}</div></div>`;
    $('pn-gm-tiles').innerHTML = group('solo', 'Games') + group('quick', 'Quick rounds <small>everyone there during the join window plays the same round</small>');
    // The Arenas tab's top line.
    const arenas = s.arenas.filter((a) => a.type === 'waves');
    const fights = (gm.live || []).filter((x) => x.playing && arenas.some((a) => a.id === x.id)).length;
    $('pn-ar-count').innerHTML = `<b>${arenas.length}</b> arena${arenas.length === 1 ? '' : 's'} · <b>${arenas.filter((a) => a.enabled).length}</b> on${fights ? ` · <b class="pn-gm-live">${fights}</b> fight${fights === 1 ? '' : 's'} running` : ''}`;
  }

  /** The search, filter and sort bar above a list of game cards. */
  function gmRenderTools(list, types) {
    const v = gmViewOf(list);
    const opt = (val, label, cur) => `<option value="${val}" ${cur === val ? 'selected' : ''}>${label}</option>`;
    const box = $(list === 'pn-gm-list' ? 'pn-gm-tools' : 'pn-ar-tools');
    if (box.dataset.ready) return;
    box.dataset.ready = '1';
    box.innerHTML = `<div class="pn-search-input pn-gm-search"><i class="bi bi-search"></i><input type="search" data-gv="q" placeholder="Search by name…" value="${esc(v.q)}" spellcheck="false"></div>
      ${types ? `<select data-gv="type" aria-label="Type">${opt('', 'All types', v.type)}${GM_TEMPLATES.filter(([t]) => t !== 'waves').map(([t, l]) => opt(t, l, v.type)).join('')}</select>` : ''}
      <select data-gv="status" aria-label="Show">${opt('', 'All', v.status)}${opt('on', 'On', v.status)}${opt('off', 'Off', v.status)}${opt('todo', 'Setup to do', v.status)}${opt('live', 'Playing now', v.status)}</select>
      <select data-gv="sort" aria-label="Sort">${opt('name', 'Name A–Z', v.sort)}${types ? opt('type', 'Type', v.sort) : ''}${opt('on', 'On first', v.sort)}${opt('todo', 'Setup to do first', v.sort)}${opt('runs', 'Most played', v.sort)}</select>
      <span class="pn-gm-tools-end"><span class="pn-hint" data-gv-count></span>
      <button type="button" class="np-btn small" data-gv-all="open" title="Open every card"><i class="bi bi-arrows-expand"></i></button>
      <button type="button" class="np-btn small" data-gv-all="close" title="Close every card"><i class="bi bi-arrows-collapse"></i></button></span>`;
  }

  /** Shows the cards that match the search and filters (no re-render). */
  function gmFilter(list) {
    const v = gmViewOf(list);
    const q = v.q.trim().toLowerCase();
    let shown = 0, all = 0;
    $(list).querySelectorAll('[data-arena]').forEach((card) => {
      const a = gm.settings.arenas[+card.dataset.arena];
      all++;
      const ok = (!q || `${a.name} ${a.title || ''} ${GAME_LABELS[a.type] || a.type} ${a.arenaPool || ''}`.toLowerCase().includes(q))
        && (!v.type || a.type === v.type)
        && (!v.status || (v.status === 'on' ? a.enabled : v.status === 'off' ? !a.enabled : v.status === 'todo' ? +card.dataset.todo > 0 : +card.dataset.live > 0));
      card.hidden = !ok;
      if (ok) shown++;
    });
    const tools = $(list === 'pn-gm-list' ? 'pn-gm-tools' : 'pn-ar-tools');
    tools.querySelector('[data-gv-count]').textContent = all ? (shown === all ? `${all} shown` : `${shown} of ${all} shown`) : '';
    tools.hidden = !all;
  }

  function renderArenas() {
    const edit = can('settings.server');
    const s = gm.settings;
    gmRenderTop(edit);
    const qm = s.quickMenu || (s.quickMenu = { party: true, hide: [] });
    $('pn-gm-qparty').checked = qm.party !== false;
    $('pn-gm-qparty').disabled = !edit;
    const cards = s.arenas.map((a, i) => gmCard(a, i));
    // Wave arenas on the Arenas page, every other game here; sorted as picked above the list.
    const fill = (list, waves, empty) => {
      gmRenderTools(list, !waves);
      const v = gmViewOf(list);
      const name = (c) => (s.arenas[c.i].title || s.arenas[c.i].name).toLowerCase();
      const by = {
        name: (x, y) => name(x).localeCompare(name(y)),
        type: (x, y) => (GAME_LABELS[s.arenas[x.i].type] || s.arenas[x.i].type).localeCompare(GAME_LABELS[s.arenas[y.i].type] || s.arenas[y.i].type) || name(x).localeCompare(name(y)),
        on: (x, y) => (s.arenas[y.i].enabled - s.arenas[x.i].enabled) || name(x).localeCompare(name(y)),
        todo: (x, y) => (y.todo - x.todo) || name(x).localeCompare(name(y)),
        runs: (x, y) => (y.runs - x.runs) || name(x).localeCompare(name(y)),
      }[v.sort] || (() => 0);
      const mine = cards.filter((c) => (s.arenas[c.i].type === 'waves') === waves).sort(by);
      $(list).innerHTML = mine.map((c) => c.html).join('') || empty;
      gmFilter(list);
    };
    fill('pn-gm-list', false, '<p class="np-empty">No games yet. Stand where it should be in game and type <code>/game create parkour MyParkour</code> (or any type above; click a tile for its guide).</p>');
    fill('pn-ar-list', true, '<p class="np-empty">No wave arenas yet. Stand where players should appear in game and type <code>/game create waves MyArena</code>.</p>');
    GM_LISTS.forEach((id) => $(id).querySelectorAll('input, select, button:not([data-guide]):not([data-gtab])').forEach((el) => { el.disabled = !edit; }));
    GM_SAVES.forEach(([b]) => { $(b).disabled = !edit; });
    gmRenderPools(edit);
  }

  /** This week's top 3 of a board (games, dungeons, Rogue Runs) under a card's Best, with the week. */
  function gmWeekly(key, show, weekly) {
    const w = weekly || gm.weekly;
    const b = w && w.boards ? w.boards[key] : null;
    const top = b ? b.top.slice(0, 3) : [];
    return `<b class="pn-gm-week"><i class="bi bi-calendar-week"></i> This week</b>`
      + (top.length ? `<ol class="pn-gm-top">${top.map((t) => `<li><b>${esc(t.name)}</b><span>${esc(show(t.best, t))}</span></li>`).join('')}</ol>` : '<p class="pn-hint">Nobody yet this week.</p>')
      + (w && w.week ? `<small class="pn-hint">${esc(w.week)}; ends Monday 00:00. Top 10 get the Rewards trigger "Places in a weekly leaderboard".</small>` : '');
  }

  /** One game's card: { i, html, todo (setup steps left), runs, live }. */
  function gmCard(a, i) {
    const live = gm.live ? gm.live.find((x) => x.id === a.id) : null;
    const scores = Object.values((gm.scores || {})[a.id] || {});
    const top = live ? live.top : scores.sort((x, y) => gmHigher(a.type) ? y.best - x.best : x.best - y.best).slice(0, 10);
    const runs = scores.reduce((n, x) => n + (x.runs || 0), 0);
    const field = (k, label, html, cls) => `<label class="pn-field${cls ? ' ' + cls : ''}"><span>${label}</span>${html}</label>`;
    const num = (k, min, max, step) => `<input type="number" data-g="${k}" value="${a[k]}" min="${min}" max="${max}"${step ? ` step="${step}"` : ''}>`;
    const text = (k, label, hint) => field(k, label, `<input type="text" data-g="${k}" value="${esc(a[k] || '')}" placeholder="${esc(hint)}">`);
    const lines = (k, label) => `<label class="pn-field pn-field-half"><span>${label}</span><textarea data-g="${k}" data-lines="1" rows="3" spellcheck="false" placeholder="one per line, without /">${esc((a[k] || []).join('\n'))}</textarea></label>`;
    const waves = a.type === 'waves';
    const quick = GM_QUICK.includes(a.type);
    const heads = a.type === 'heads';
    const n = esc(a.name);
    const box = gmBox(a.areaMin, a.areaMax);
    const fields = {
      parkour: {
        setup: [gmOk(!!box, box ? `Box ${box}: lanes share it (9 blocks wide each), the jumps turn at its walls` : 'Box (optional; without one the lanes go off along +X from the start, jumps along +Z without end):', box ? '' : `/game edit ${n} corner1` + ' + corner2', true)],
        play: field('palette', 'Blocks (ids or #tags, comma-separated)', `<input type="text" data-g="palette" value="${esc((a.palette || []).join(', '))}">`, 'pn-field-half')
          + field('difficulty', 'Gets harder <span class="pn-comment">Levels add up and down, diagonal jumps, longer gaps, slabs, then glass panes and iron bars; only jumps a sprinting player can make, never longer than the longest gap.</span>', `<select data-g="difficulty">${[['easy', 'easy (a level every 25 jumps, up to 3)'], ['normal', 'normal (every 15, up to 5)'], ['hard', 'hard (every 10, from 2 up to 6)'], ['extreme', 'extreme (every 8, from 3 up to 7)']].map(([v, l]) => `<option value="${v}" ${a.difficulty === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`, 'pn-field-half')
          + field('lanes', 'Players at once (lanes)', num('lanes', 1, 32)) + field('laneSpacing', 'Blocks between lanes <span class="pn-comment">Only without a box.</span>', num('laneSpacing', 16, 256))
          + field('ahead', 'Jumps shown ahead', num('ahead', 1, 8)) + field('maxGap', 'Longest gap (blocks)', num('maxGap', 2, 5)),
        rewards: field('everyJumps', 'A reward every … jumps (0 = none)', num('everyJumps', 0, 10000))
          + lines('everyCommands', 'Commands every … jumps ({jumps}, {player}, {game}); also the Rewards trigger "Makes jumps in parkour"') },
      race: {
        setup: [gmOk(a.checkpoints.length > 0, a.checkpoints.length ? `${a.checkpoints.length} checkpoint${a.checkpoints.length === 1 ? '' : 's'}; more, in order:` : 'Checkpoints, in order:', `/game edit ${n} checkpoint add <radius>`),
          gmOk(!!a.finish, a.finish ? 'Finish set' : 'Finish:', a.finish ? '' : `/game edit ${n} finish <radius>`)],
        play: field('mode', 'Race by', `<select data-g="mode">${[['run', 'running'], ['boat', 'boat'], ['elytra', 'elytra']].map(([v, l]) => `<option value="${v}" ${a.mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)
          + field('timeLimit', 'Time limit (s, 0 = none)', num('timeLimit', 0, 3600))
          + lines('checkpointCommands', 'Commands at each checkpoint ({checkpoint}, {player}, {game})') },
      maze: {
        setup: [gmOk(true, `${a.size} × ${a.size} cells (${a.size * ((a.mazePath || 1) + 1) + 1} × ${a.size * ((a.mazePath || 1) + 1) + 1} blocks); after changing the layout, build it again:`, `/game edit ${n} build`)],
        play: field('size', 'Cells per side', num('size', 4, 256)) + field('mazePath', 'Path width (1–5)', num('mazePath', 1, 5))
          + field('wallHeight', 'Wall height', num('wallHeight', 1, 8)) + field('mazeLight', 'Light of the paths (0–15)', num('mazeLight', 0, 15))
          + field('wall', 'Wall blocks (mixed at random)', `<input type="text" data-g="wall" value="${esc(a.wall)}" placeholder="minecraft:stone_bricks, minecraft:mossy_stone_bricks">`, 'pn-field-half')
          + field('floor', 'Floor blocks', `<input type="text" data-g="floor" value="${esc(a.floor)}" placeholder="minecraft:smooth_stone">`, 'pn-field-half')
          + field('mazeCeiling', 'Ceiling blocks (empty = open sky)', `<input type="text" data-g="mazeCeiling" value="${esc(a.mazeCeiling || '')}" placeholder="minecraft:deepslate_tiles">`, 'pn-field-half')
          + field('mazeGoal', 'Blocks under the goal', `<input type="text" data-g="mazeGoal" value="${esc(a.mazeGoal || 'minecraft:sea_lantern')}" placeholder="minecraft:sea_lantern">`, 'pn-field-half')
          + field('mazeCrossings', 'Crossroads (%, 0–50) <span class="pn-comment">Extra openings, mostly T-junctions, so ways meet and loop.</span>', num('mazeCrossings', 0, 50))
          + field('mazeChests', 'Dead ends with a chest (%)', num('mazeChests', 0, 100))
          + field('regenerate', 'Made new', `<select data-g="regenerate"><option value="daily" ${a.regenerate === 'daily' ? 'selected' : ''}>every day</option><option value="run" ${a.regenerate === 'run' ? 'selected' : ''}>after each finished run</option></select>`)
          + field('mazeLoot', 'Chest loot table', `<input type="text" data-g="mazeLoot" value="${esc(a.mazeLoot || 'minecraft:chests/simple_dungeon')}" placeholder="minecraft:chests/simple_dungeon">`)
          + '<p class="pn-hint pn-field-wide">Blocks: ids or #tags, comma-separated; one named twice comes twice as often. After changing the size, path width, crossroads, blocks, light or chests, build it again in game. The goal has an exit ring in the game\'s colour.</p>' },
      waves: gmWaveFields(a, field, num, text, lines),
      heads: gmHeadFields(a, field, num, lines),
    }[a.type] || (quick ? gmQuickFields(a, field, num, lines) : {});
    // Getting in: an entrance (pooled wave arenas use their pool's; head hunts need none).
    const pooled = waves && String(a.arenaPool || '').trim();
    const steps = [...(fields.setup || []),
      heads ? '' : gmOk(a.entrances.length > 0 || pooled, pooled ? `Players get in through the pool "${esc(pooled)}" (Arena pools above)` : a.entrances.length ? `${a.entrances.length} entrance${a.entrances.length === 1 ? '' : 's'}` : 'An entrance where players step in (or they use /game join):', a.entrances.length || pooled ? '' : `/game edit ${n} entrance add`)].filter(Boolean);
    const setupHtml = `<ul class="pn-gm-setup">${steps.join('')}</ul>${waves || quick ? `<p class="pn-hint">Test it with <code>/game try ${n}</code>: a round with only you.</p>` : ''}`;
    const todo = (setupHtml.match(/<li class="todo">/g) || []).length;
    const mobs = a.type === 'maze' ? gmMobs(a, field, num, { label: 'Mobs roaming it while someone runs it', count: 'Mobs at once', hint: 'They come out 12–32 blocks from a runner and go when nobody runs it. Empty = none.' }) : fields.mobs || '';
    // Messages and commands.
    const msgs = heads
      ? text('finishMessage', 'Message when all heads are found', 'default line')
      : text('startMessage', 'Start message', 'default line')
        + text('finishMessage', waves ? 'Message when cleared ({score} = waves)' : quick ? 'Message when their score counts ({score})' : 'Finish message ({score})', 'default line')
        + (waves ? text('loseMessage', 'Message when the party loses ({score} = waves)', 'default line') : '');
    const cmds = heads
      ? lines('finishCommands', 'Commands when all heads are found ({player}, {found}, {total})')
      : lines('startCommands', 'Commands on start ({player}, {game})')
        + lines('finishCommands', waves ? 'Commands when cleared, or when an endless game ends ({score} = waves)'
          : quick ? 'Commands for each player whose score counts ({score})'
          : a.type === 'parkour' ? 'Commands when a run ends (they fell; {score} = jumps made, at least one)' : 'Commands when they finish ({score} = their time)')
        + (quick ? lines('winnerCommands', 'Commands for the winner, with 2 or more players ({player}, {score}); also the trigger "Wins a round"') : '');
    // Entrances, watch points and back points: placed in game, listed (and removable) here.
    const pts = (list, k) => (list || []).map((x, xi) => `<li><span>${gmAt(x)}</span><button type="button" class="np-btn small danger" data-gact="ptrm" data-pk="${k}" data-pi="${xi}" title="Take it away"><i class="bi bi-x-lg"></i></button></li>`).join('');
    const way = (k, icon, label, how, list, note) => `<div class="pn-gm-way"><b><i class="bi ${icon}"></i> ${label} <span class="np-chip">${(list || []).length}</span></b>
        <small>${note}</small><code>/game edit ${n} ${how} add</code>${(list || []).length ? `<ul class="pn-gm-heads">${pts(list, k)}</ul>` : ''}</div>`;
    const ways = `<div class="pn-gm-ways">
        ${way('entrances', 'bi-door-open', 'Entrances', 'entrance', a.entrances, 'Where players step in, e.g. in the hub; the name and top 3 float above it.')}
        ${heads ? '' : way('watchEntrances', 'bi-eye', 'Watch points', 'watch', a.watchEntrances, `Take visitors to the spectator area${a.spectate ? '.' : ' (needs one first).'}`)}
        ${heads ? '' : way('exitPads', 'bi-box-arrow-left', 'Back points', 'back', a.exitPads, 'The way out of the spectator area' + (waves || quick ? '; inside the game, 5 s on one leaves it.' : '.'))}
      </div>`;
    const where = heads ? `<i class="bi bi-person-bounding-box"></i> ${a.heads.length} head${a.heads.length === 1 ? '' : 's'} hidden${live && live.finished ? ` · ${live.finished} found them all` : ''}`
      : waves || quick ? `<i class="bi bi-geo-alt"></i> Spawn ${a.spawn ? gmAt(a.spawn) : '<span class="pn-dg-warnchip">not set</span>'} <code>/game edit ${n} spawn</code>`
      : `<i class="bi bi-geo-alt"></i> Start ${a.start ? gmAt(a.start) : '<span class="pn-dg-warnchip">not set</span>'} <code>/game edit ${n} start</code>`;
    const general = `<h4 class="pn-ps-sub pn-field-wide"><i class="bi bi-tools"></i> Set up in game ${todo ? `<span class="np-chip pn-dg-warnchip">${todo} to do</span>` : '<span class="np-chip pn-gm-ready"><i class="bi bi-check2"></i> ready</span>'}</h4>
      <p class="pn-gm-where">${where}</p>${setupHtml}${ways}
      <h4 class="pn-ps-sub"><i class="bi bi-tag"></i> Name and look</h4>
      <div class="pn-rw-grid">${field('name', 'Name <span class="pn-comment">One word, used in commands. Players see the display name.</span>', `<input type="text" data-g="name" value="${esc(a.name)}" maxlength="32" pattern="[A-Za-z0-9_-]+">`)
        + field('title', 'Display name', `<input type="text" data-g="title" value="${esc(a.title || '')}" maxlength="48" placeholder="${esc(a.name)}">`)
        + field('subtitle', 'Line under it on entrances', `<input type="text" data-g="subtitle" value="${esc(a.subtitle || '')}" maxlength="80" placeholder="e.g. Beat the record!">`)
        + field('color', 'Colour <span class="pn-comment">Titles and particles.</span>', `<input type="color" data-g="color" value="${esc(a.color || '#ffc83d')}">`, 'pn-field-color')}</div>`;
    // A section's long hints go under its heading, so its fields can sit side by side.
    const grid = (html) => {
      const hints = [];
      html = html.replace(/<p class="pn-hint pn-field-wide">([\s\S]*?)<\/p>/g, (m, t) => { hints.push(t); return ''; });
      return (hints.length ? `<div class="pn-gm-hints">${hints.map((h) => `<p>${h}</p>`).join('')}</div>` : '') + `<div class="pn-rw-grid">${html}</div>`;
    };
    const sub = (icon, title, html) => html ? `<h4 class="pn-ps-sub"><i class="bi ${icon}"></i> ${title}</h4>${grid(html)}` : '';
    const music = heads ? '' : grid(field('loopSong', 'For everyone playing (looped)', gmSongSelect(a, 'loopSong'), 'pn-field-half')
      + field('loopVolume', 'Volume (0.05–1)', `<input type="number" data-g="loopVolume" value="${a.loopVolume || 0.5}" min="0.05" max="1" step="0.05">`)
      + '<span class="pn-break"></span>'
      + field('spectateSong', `In the spectator area${a.spectate ? '' : ' (none set yet)'}`, gmSongSelect(a, 'spectateSong'), 'pn-field-half')
      + field('spectateVolume', 'Volume (0.05–1)', `<input type="number" data-g="spectateVolume" value="${a.spectateVolume || 0.5}" min="0.05" max="1" step="0.05">`)
      + '<p class="pn-hint pn-field-wide">A jukebox song, heard on the Music/Jukebox slider; it starts again when it ends. Spectator music plays to everyone standing in the area: the queue, players who are out, visitors from a watch point.</p>');
    const label = (GAME_LABELS[a.type] || a.type).replace(/^./, (c) => c.toUpperCase());
    const panes = [
      ['general', 'bi-sliders', 'General', general],
      ['play', GAME_ICONS[a.type] || 'bi-controller', waves ? 'Fight' : label, fields.play ? grid(fields.play) : ''],
      ['mobs', 'bi-bug', 'Mobs', mobs ? grid(mobs) : ''],
      ['bosses', 'bi-emoji-angry', 'Bosses', fields.bosses ? grid(fields.bosses) : ''],
      ['music', 'bi-music-note-beamed', 'Music', music],
      ['rewards', 'bi-gift', 'Rewards', sub('bi-coin', 'Points and when commands run', gmPoints(a, field)) + sub('bi-terminal', 'Commands', (fields.rewards || '') + cmds) + sub('bi-chat-left-text', 'Messages', msgs)],
    ].filter((p) => p[3]);
    const key = a.id || a.name;
    const cur = panes.some((p) => p[0] === gmTab[key]) ? gmTab[key] : 'general';
    const board = top.length ? `<ol class="pn-gm-top">${top.map((t) => `<li><b>${esc(t.name)}</b><span>${heads ? `${t.best} / ${a.heads.length}` : gmScore(a.type, t.best)}</span><small>${heads ? '' : `${t.runs}×`}</small></li>`).join('')}</ol>` : `<p class="pn-hint">${heads ? 'Nobody found one yet.' : 'No runs yet.'}</p>`;
    const best = top.length && !heads ? `<span class="np-chip" title="Best: ${esc(top[0].name)}"><i class="bi bi-trophy"></i> ${esc(gmScore(a.type, top[0].best))}</span>` : '';
    const html = `<section class="pn-gm-card ${a.enabled ? '' : 'off'}${gmOpen.has(key) ? '' : ' collapsed'}" data-arena="${i}" data-todo="${todo}" data-live="${live && live.playing ? 1 : 0}">
        <div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <label class="np-switch" title="On or off"><input type="checkbox" data-g="enabled" ${a.enabled ? 'checked' : ''}><span></span></label>
          <span class="pn-rw-give-icon" style="color:${esc(a.color || '#ffc83d')}"><i class="bi ${GAME_ICONS[a.type] || 'bi-controller'}"></i></span>
          <span class="pn-gm-title"><b class="pn-gm-name">${esc(a.title || a.name)}</b><small>${a.title && a.title !== a.name ? `${n} · ` : ''}${esc(GAME_LABELS[a.type] || a.type)}${pooled ? ` · pool ${esc(pooled)}` : ''}</small></span>
          ${todo ? `<span class="np-chip pn-dg-warnchip" title="Steps left on the General tab"><i class="bi bi-exclamation-circle"></i> ${todo} to do</span>` : ''}${best}${live && live.playing ? `<span class="np-chip gold">${live.playing} ${live.waiting ? 'waiting' : 'playing'}${live.wave ? ` · wave ${live.wave}` : ''}</span>` : ''}${live && live.queued ? `<span class="np-chip">${live.queued} queued</span>` : ''}
          <span class="pn-rw-actions">
            <button type="button" class="np-btn small" data-guide="${a.type}" title="How this game works"><i class="bi bi-book"></i> Guide</button>
            <button type="button" class="np-btn small" data-gact="reset" title="Clear the best scores"><i class="bi bi-trophy"></i> Reset scores</button>
            <button type="button" class="np-btn small danger" data-gact="delete" title="Remove the game (what it built stays)"><i class="bi bi-trash"></i></button>
          </span>
        </div>
        <div class="pn-subtabs pn-gm-tabs">${panes.map(([k, icon, l]) => `<button type="button" class="pn-subtab${k === cur ? ' active' : ''}" data-gtab="${k}"><i class="bi ${icon}"></i> ${l}</button>`).join('')}</div>
        <div class="pn-gm-body"><div>${panes.map(([k, , , h]) => `<div class="pn-gm-pane" data-pane="${k}"${k === cur ? '' : ' hidden'}>${h}</div>`).join('')}</div>
          <aside class="pn-gm-board"><b><i class="bi bi-trophy"></i> Best</b>${board}${runs ? `<small class="pn-hint">${runs} run${runs === 1 ? '' : 's'} in all</small>` : ''}
            ${gmWeekly('game:' + a.id, (v) => (heads ? `${v} / ${a.heads.length}` : gmScore(a.type, v)))}</aside></div>
      </section>`;
    return { i, html, todo, runs, live: live && live.playing ? 1 : 0 };
  }

  /** Arena pools: their wave arenas, entrances (placed in game, removable here) and who's waiting. */
  function gmRenderPools(edit) {
    const s = gm.settings;
    const pool = (x) => String(x || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
    const names = [...new Set([...s.arenas.filter((a) => a.type === 'waves' && pool(a.arenaPool)).map((a) => pool(a.arenaPool)), ...(s.poolPads || []).map((p) => p.pool)])].sort();
    $('pn-gm-pool-names').innerHTML = names.map((n) => `<option value="${esc(n)}">`).join('');
    $('pn-gm-pools').innerHTML = names.map((n) => {
      const arenas = s.arenas.filter((a) => a.type === 'waves' && pool(a.arenaPool) === n);
      const pads = (s.poolPads || []).map((p, i) => ({ p, i })).filter((x) => x.p.pool === n);
      const live = (gm.live || []).filter((x) => arenas.some((a) => a.id === x.id));
      const running = live.filter((x) => x.playing).length;
      const queued = live.reduce((m, x) => Math.max(m, x.poolQueued || 0), 0);
      const warn = !arenas.some((a) => a.enabled) ? '<span class="pn-dg-warn">no arena on in this pool</span>' : !pads.length ? '<span class="pn-dg-warn">no entrance yet</span>' : '';
      return `<div class="pn-gm-way"><b><i class="bi bi-collection"></i> ${esc(n)} <span class="np-chip">${arenas.length} arena${arenas.length === 1 ? '' : 's'}</span>${running ? `<span class="np-chip gold">${running} running</span>` : ''}${queued ? `<span class="np-chip">${queued} part${queued === 1 ? 'y' : 'ies'} queued</span>` : ''} ${warn}</b>
        <small>${arenas.map((a) => `${esc(a.title || a.name)}${a.enabled ? '' : ' (off)'}`).join(', ') || 'No arena in it yet.'}</small>
        ${pads.length ? `<ul class="pn-gm-heads">${pads.map(({ p, i }) => `<li><span>${esc(dimShort(p.pos.dim))} · ${Math.round(p.pos.x)}, ${Math.round(p.pos.y)}, ${Math.round(p.pos.z)}</span><button type="button" class="np-btn small danger" data-poolrm="${i}" title="Take it away" ${edit ? '' : 'disabled'}><i class="bi bi-x-lg"></i></button></li>`).join('')}</ul>` : `<small>Entrance: <code>/game pool ${esc(n)} entrance add</code></small>`}
      </div>`;
    }).join('') || '<p class="pn-hint">No pools yet: give wave arenas the same "Arena pool" (on their cards below), then place an entrance with <code>/game pool &lt;pool&gt; entrance add</code>.</p>';
  }
  $('pn-gm-pools').addEventListener('click', (e) => {
    const b = e.target.closest('[data-poolrm]');
    if (!b) return;
    const pad = gm.settings.poolPads[+b.dataset.poolrm];
    gm.removed.points.push(spotKey('pool:' + pad.pool, 'poolPads', pad.pos));
    gm.settings.poolPads.splice(+b.dataset.poolrm, 1);
    gmChanged(true);
  });

  /** The wave arena's own fields, and what's still to be set up in game. */
  function gmWaveFields(a, field, num, text, lines) {
    const p = (pos) => pos ? `${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}` : '';
    const box = gmBox(a.areaMin, a.areaMax);
    const n = esc(a.name);
    const setup = [
      gmOk(!!a.spawn, a.spawn ? `Player spawn ${p(a.spawn)}` : 'Player spawn:', a.spawn ? '' : `/game edit ${n} spawn`),
      gmOk(!!box, box ? `Fight box ${box} (${p(a.areaMin)} → ${p(a.areaMax)})` : 'Fight box (two corners, height included):', box ? '' : `/game edit ${n} corner1 [x y z]` + ' + corner2'),
      gmOk(a.mobSpawns.length > 0, a.mobSpawns.length ? `${a.mobSpawns.length} mob spawn${a.mobSpawns.length === 1 ? '' : 's'} (${['melee', 'ranged', 'boss', ''].map((k) => [k || 'any', a.mobSpawns.filter((m) => (m.kind || '') === k).length]).filter(([, c]) => c).map(([k, c]) => `${k} ${c}`).join(', ')}); more:` : 'Mob spawns:',
        `/game edit ${n} mobspawn add [melee|ranged|boss]`),
      gmOk(a.gear === 'own' || a.kit.length > 0, a.gear === 'own' ? 'Players fight with their own gear' : a.kit.length ? `Kit: ${a.kit.length} stacks${(a.moreKits || []).length ? ` (+${a.moreKits.length} more kit${a.moreKits.length === 1 ? '' : 's'}: a random one each)` : ''}; another:` : 'Kit (what you carry becomes it):', a.gear === 'own' ? '' : a.kit.length ? `/game edit ${n} kit add` : `/game edit ${n} kit`),
      gmOk(!!a.spectate, a.spectate ? `Spectator area ${p(a.spectate)}, ${gmSpecBox(a)}${gmSpecSpawns(a)}` : 'Spectator area (optional; without it the dead watch a teammate), a box or a radius around you:', a.spectate ? '' : `/game edit ${n} spectate corner1` + ' + corner2 · ' + `/game edit ${n} spectate [radius]`, true),
      gmOk(a.exitPads.length > 0, a.exitPads.length ? `${a.exitPads.length} exit pad${a.exitPads.length === 1 ? '' : 's'}` : 'Exit pads (optional):', a.exitPads.length ? '' : `/game edit ${n} back add`, true),
    ];
    const sel = (k, opts) => `<select data-g="${k}"${typeof a[k] === 'boolean' ? ' data-bool="1"' : ''}>${opts.map(([v, l]) => `<option value="${v}" ${String(a[k]) === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    const overrides = Object.entries(a.waveLines || {}).sort((x, y) => x[0] - y[0]).map(([w, l]) => `${w}: ${l}`).join('\n');
    return {
      setup,
      play: field('arenaPool', 'Arena pool (empty = none)', `<input type="text" data-g="arenaPool" list="pn-gm-pool-names" value="${esc(a.arenaPool || '')}" placeholder="none" maxlength="32">`)
        + field('rounds', 'Waves to clear (0 = endless)', num('rounds', 0, 1000))
        + field('minParty', 'Players, at least', num('minParty', 1, 4)) + field('maxParty', 'Players, at most', num('maxParty', 1, 4))
        + field('teamLives', 'Team lives (0 = only all down loses)', num('teamLives', 0, 1000))
        + field('breakSeconds', 'Break between waves (s)', num('breakSeconds', 3, 300))
        + field('gear', 'Gear', sel('gear', [['kit', 'kit (their things are kept safe)'], ['own', 'their own']]))
        + (a.gear === 'kit' ? field('removePickups', 'Items found inside', sel('removePickups', [[true, 'vanish afterwards'], [false, 'go to their inbox']])) : ''),
      mobs: gmMobs(a, field, num, { label: 'Mob pool (generated waves pick from it)', count: 'Mobs alive at once <span class="pn-comment">The rest of the wave comes as these fall.</span>' })
        + field('firstWave', 'Mobs in wave 1', num('firstWave', 1, 200)) + field('perWave', 'More each wave', num('perWave', 0, 100))
        + field('perPlayer', '% more per extra player', num('perPlayer', 0, 500))
        + field('toughness', '% more health and damage per wave', num('toughness', 0, 500))
        + `<label class="pn-field pn-field-wide"><span>Hand-written waves (replace the generated ones), one per line: <code>5: husk x6, skeleton x2</code></span><textarea data-g="waveLines" rows="3" spellcheck="false" placeholder="10: wither_skeleton x4, blaze x2">${esc(overrides)}</textarea></label>`,
      bosses: field('bossEvery', 'Boss wave every … waves <span class="pn-comment">The boss comes alone. 0 = never.</span>', num('bossEvery', 0, 1000))
        + field('bossOrder', 'Which boss', sel('bossOrder', [['random', 'at random (by weight)'], ['order', 'in order, then again']]))
        + `<label class="pn-field pn-field-wide"><span>Bosses: one line each, <code>mob {data}</code>; <code>w5</code> = five times as likely</span><textarea data-g="bosses" data-lines="1" rows="3" spellcheck="false" placeholder="ravager&#10;wither_skeleton {CustomName:'Bone King'}">${esc((a.bosses || []).join('\n'))}</textarea></label>`
        + `<div class="pn-field pn-field-wide"><span>In the list <button type="button" class="np-btn small" data-guide="bosses" title="Every built-in boss and what it does"><i class="bi bi-book"></i> All bosses</button></span><ul class="pn-gm-bosslist">${gmBossList(a)}</ul></div>`
        + field('katters', 'Add a built-in boss', `<select data-katters="1"><option value="">(pick one to add it)</option>`
          + `<optgroup label="NCC">${[['frost_warden', 'The Frost Warden'], ['hive_queen', 'The Hive Queen'], ['ember_colossus', 'The Ember Colossus'], ['tempest', 'The Tempest'], ['drowned_admiral', 'The Drowned Admiral'], ['bone_architect', 'The Bone Architect'], ['creeper_king', 'The Creeper King'], ['echo_shepherd', 'The Echo Shepherd'], ['coven_matron', 'The Coven Matron'], ['phantom_monarch', 'The Phantom Monarch'], ['piglin_warlord', 'The Piglin Warlord'], ['ender_stalker', 'The Ender Stalker'], ['iron_tyrant', 'The Iron Tyrant'], ['purpur_sentinel', 'The Purpur Sentinel'], ['cinder_lord', 'The Cinder Lord'], ['weeping_ghast', 'The Weeping Ghast'], ['dire_alpha', 'The Dire Alpha'], ['heartwood_creaking', 'The Heartwood Creaking'], ['abyssal_eye', 'The Abyssal Eye'], ['rotting_giant', 'The Rotting Giant'], ['arch_evoker', 'The Arch-Evoker'], ['oxidized_engine', 'The Oxidized Engine'], ['ramlord', 'The Ramlord'], ['llama_matriarch', 'The Llama Matriarch'], ['panda_grandmaster', 'The Panda Grandmaster'], ['trickster_fox', 'The Trickster Fox'], ['glacier_bear', 'The Glacier Bear'], ['elder_sniffer', 'The Elder Sniffer'], ['shellguard', 'The Shellguard'], ['village_elder', 'The Village Elder'], ['master_smith', 'The Master Smith'], ['grand_librarian', 'The Grand Librarian'], ['harvest_keeper', 'The Harvest Keeper'], ['raid_captain', 'The Raid Captain'], ['headsman', 'The Headsman'], ['siege_engineer', 'The Siege Engineer'], ['beastmaster', 'The Beastmaster'], ['axolotl_sovereign', 'The Axolotl Sovereign'], ['caravan_camel', 'The Caravan Camel'], ['bog_frog_king', 'The Bog Frog King'], ['tusk_matriarch', 'The Tusk Matriarch'], ['spectral_stallion', 'The Spectral Stallion'], ['mimic_macaw', 'The Mimic Macaw'], ['cluckening', 'The Cluckening']].map(([k, l]) => `<option value="ncc:${k}">${l}</option>`).join('')}</optgroup>`
          + `<optgroup label="Katters Structures">${[['arachne', 'Arachne, Mother of Spiders'], ['raj', 'Raj Raksha'], ['rusta', 'Rústa, Chieftain of the Ravaged Lands'], ['tenku', 'Tenkū Mizu Gami (hovers on land)'], ['theron', 'Magus Theron the Betrayer']].map(([k, l]) => `<option value="katters:${k}">${l}</option>`).join('')}</optgroup></select>`)
        + '<p class="pn-hint pn-field-wide">Built-in bosses (NCC\'s own, and Katters Structures\' by Katter) fight with their own attacks, get the "% more health per wave" on their health, stay inside the fight box and drop nothing. Try one where you stand: <code>/game boss &lt;name&gt;</code>, gone again with <code>/game boss clear</code>. What each one does: <a href="#" data-guide="bosses">the boss guide</a>.</p>',
      rewards: lines('waveCommands', 'Commands after each cleared wave ({wave}, {player}, {game}): wave rewards')
        + '<p class="pn-hint pn-field-wide">Clearing the game runs the finish message and commands (and the Rewards triggers "Finishes a game" / "Clears a wave in a wave arena").</p>',
    };
  }

  /** The bosses on a wave arena's list: the built-in ones with what they do, a link to their part of the guide. */
  function gmBossList(a) {
    const info = gm.bossInfo || {};
    const all = (a.bosses || []).filter((x) => x.trim());
    const weights = all.map((x) => { const m = x.match(/\s[wW](\d{1,4})(\s|$|\{)/); return m ? +m[1] : 1; });
    const total = weights.reduce((n, w) => n + w, 0);
    if (!all.length) return '<li class="pn-hint">No bosses yet: pick one below or write a line.</li>';
    return all.map((line, i) => {
      const key = line.trim().split(/[\s{]/)[0].toLowerCase();
      const full = key.includes(':') ? key : 'minecraft:' + key;
      const b = info[full];
      const chance = a.bossOrder === 'order' ? `#${i + 1}` : total ? `${Math.round(weights[i] / total * 100)} %` : '0 %';
      return `<li><span class="np-chip" title="${a.bossOrder === 'order' ? 'Its turn in the order' : 'Chance to be picked'}">${chance}</span>
        <span><b>${esc(b ? b.name : full)}</b><small>${b ? esc(b.line) : full.startsWith('minecraft:') ? 'A vanilla mob, with the data on its line.' : 'Not a built-in boss (a mob from a mod or pack?).'}</small></span>
        ${b ? `<button type="button" class="np-btn small" data-guide="bosses" data-anchor="${esc(full)}">Read more</button>` : ''}</li>`;
    }).join('');
  }

  /**
   * The mob pool every game uses (waves, ghasts, colour floor, maze): one line per mob like /summon (id, xN, {NBT})
   * or an NPC (npc:name); how many at once, and whether peaceful mobs fight.
   */
  function gmMobs(a, field, num, o) {
    const npcs = (gm.npcs || []).map((n) => `<code>npc:${esc(n.name)}</code>`).join(' ');
    return `<label class="pn-field pn-field-wide"><span>${o.label}</span><textarea data-g="pool" data-lines="1" rows="3" spellcheck="false" placeholder="zombie&#10;skeleton x2&#10;husk {equipment:{mainhand:{id:&quot;minecraft:iron_sword&quot;,count:1}}}">${esc((a.pool || []).join('\n'))}</textarea>
      <small class="pn-hint">One per line, like <code>/summon</code>: the mob, <code>x3</code> for several, <code>w5</code> to come five times as often as the others (<code>w0</code> never), its NBT in <code>{…}</code>${o.nbt ? ` (${o.nbt})` : ''}; or an NPC from the NPCs page${npcs ? `: ${npcs}` : ' (<code>npc:name</code>)'}.${o.hint ? ' ' + o.hint : ''}</small></label>`
      + (o.count ? field('maxAlive', o.count, num('maxAlive', 1, 200)) : '')
      + (o.peaceful === false ? '' : field('peacefulFight', 'Peaceful and neutral mobs', `<select data-g="peacefulFight" data-bool="1"><option value="true" ${a.peacefulFight !== false ? 'selected' : ''}>attack players too</option><option value="false" ${a.peacefulFight === false ? 'selected' : ''}>stay as they are</option></select>`));
  }

  /** Its spectator spawns (players appear on a random one), or how to add them. */
  function gmSpecSpawns(a) {
    const n = (a.spectateSpawns || []).length;
    return n ? ` · ${n} spectator spawn${n === 1 ? '' : 's'} (players appear on a random one)` : ` · spawn points inside it optional: <code>/game edit ${esc(a.name)} spectate spawn add</code>`;
  }

  /** The spectator area's size: its box (spectate corner1 / corner2) or its radius. */
  function gmSpecBox(a) {
    const n = esc(a.name);
    return a.spectateMin && a.spectateMax
      ? `box ${Math.abs(a.spectateMax.x - a.spectateMin.x) + 1} × ${Math.abs(a.spectateMax.y - a.spectateMin.y) + 1} × ${Math.abs(a.spectateMax.z - a.spectateMin.z) + 1}`
      : `radius ${a.spectateRadius} (or a box: <code>/game edit ${n} spectate corner1</code> + <code>corner2</code>)`;
  }

  /** Jukebox songs (vanilla and datapacks) as the mod listed them, "Name · 3:08"; a sound set before stays as an option. */
  function gmSongSelect(a, k) {
    const songs = gm.songs || [];
    const cur = a[k] || '';
    const len = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    const opts = songs.map((s) => `<option value="${esc(s.id)}" ${s.id === cur ? 'selected' : ''}>${esc(s.name || s.id)} · ${len(s.seconds || 0)}</option>`).join('');
    const unknown = cur && !songs.some((s) => s.id === cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : '';
    const old = k === 'loopSong' && !cur && a.loopSound ? `<option value="__old__" selected>${esc(a.loopSound)} (set before, ${a.loopSeconds || 0} s)</option>` : '';
    return `<select data-g="${k}"><option value="" ${cur || old ? '' : 'selected'}>(none)</option>${old}${unknown}${opts}</select>`
      + (songs.length ? '' : '<small class="pn-hint">The list fills once the server has started with this version.</small>');
  }

  /** When the finish commands run (the score they need), and the sums commands can do: reward points are paid by commands. */
  function gmPoints(a, field) {
    const timed = ['race', 'maze'].includes(a.type);
    const heads = a.type === 'heads';
    const word = ['anvils', 'lava'].includes(a.type) ? 'seconds survived' : gmWord[a.type] ? gmWord[a.type][1] : 'points';
    const from = heads ? ''
      : field('finishFrom', timed ? 'Finish commands only within (seconds) <span class="pn-comment">0 = every finish.</span>'
        : `Finish commands only from (${esc(word)}) <span class="pn-comment">Their score must reach this; 0 = always.</span>`,
        `<input type="number" data-g="finishFrom" value="${a.finishFrom || 0}" min="0" step="1">`);
    return from
      + '<p class="pn-hint pn-field-wide">The game pays no points itself: give them in the commands below, e.g. <code>points give {player} 10</code> or <code>points give {player} {score*2}</code>. Sums: <code>{score*2}</code>, <code>{score/10}</code>, <code>{score+5}</code>, <code>{score*1.5}</code> (one step, rounded to whole numbers). Checks: <code>points check {player} &gt;= 100</code> (also <code>&gt;</code> <code>=</code> <code>!=</code> <code>&lt;</code> <code>&lt;=</code>) succeeds or fails, for <code>execute store success</code>.</p>';
  }

  /** A quick round's own fields (ghasts, colour floor, anvils, treasure, fishing, moles, targets, gallery, chef, lava), and what's still to set up in game. */
  function gmQuickFields(a, field, num, lines) {
    const p = (pos) => pos ? `${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)}` : '';
    const n = esc(a.name);
    const floor = a.type === 'colorfloor';
    const box = gmBox(a.areaMin, a.areaMax);
    const ok = gmOk;
    const span = a.platformSize * 3 + a.platformGap * 2;
    const moles = a.type === 'moles';
    const lanes = (a.galleryLanes || []).filter((l) => l.from && l.to).length;
    const cook = (gm.npcs || []).some((x) => x.name.toLowerCase() === (a.chefNpc || '').toLowerCase());
    const boxHow = { targets: ' (targets appear in it)', gallery: ' (where players stay)', chef: ' (the kitchen)', lava: ' (the lava fills it from its floor up)' }[a.type] || '';
    const steps = [
      floor ? ok(!!a.corner, a.corner ? `Grid ${span} × ${span} from ${p(a.corner)}` : 'Grid (stand where its corner goes):', a.corner ? '' : `/game edit ${n} grid`) : '',
      moles ? ok(!!a.corner, a.corner ? `Grid of ${a.moleSize} × ${a.moleSize} holes from ${p(a.corner)} (grid again after changing the size)` : 'Grid (stand where its corner goes):', `/game edit ${n} grid`) : '',
      floor ? '' : ok(!!a.spawn, a.spawn ? `Player spawn ${p(a.spawn)}` : 'Player spawn:', a.spawn ? '' : `/game edit ${n} spawn`),
      ok(!!box || floor || moles, box ? `Play box ${box}${boxHow}` : floor ? 'Play box: around the grid (optional: corner1 / corner2)' : moles ? 'Play box: around the grid (optional: corner1 / corner2)' : `Play box (two corners, height included)${boxHow}:`, box || floor || moles ? '' : `/game edit ${n} corner1 [x y z]` + ' + corner2'),
      a.type === 'gallery' ? ok(lanes > 0, lanes ? `${lanes} lane${lanes === 1 ? '' : 's'}; more:` : 'Lanes (mobs walk them from start to end):', `/game edit ${n} lane add` + ' (at its start), then lane end (at its end)') : '',
      a.type === 'chef' ? ok(cook, cook ? `The cook: ${esc(a.chefNpc)}` : 'The cook: an NPC (Community → NPCs) standing in the kitchen, picked below', '') : '',
      a.type === 'chef' ? ok((a.chefStations || []).length > 0, (a.chefStations || []).length ? `${a.chefStations.length} supply chest${a.chefStations.length === 1 ? '' : 's'} (filled with what they held when set; again: station add)` : 'Supply chests (fill a chest with ingredients, look at it):', `/game edit ${n} station add`) : '',
      a.type === 'cubes' ? ok((a.cubeHoles || []).length > 0, (a.cubeHoles || []).length ? `${a.cubeHoles.length} hole${a.cubeHoles.length === 1 ? '' : 's'}: ${a.cubeHoles.map((h) => `${p(h.pos)} (${h.points} pt${Math.abs(h.points) === 1 ? '' : 's'}${h.radius ? `, ${2 * h.radius + 1}×${2 * h.radius + 1}` : ''})`).join(' · ')}; more, or remove the nearest:` : 'Holes (dig the pit, stand in it):', `/game edit ${n} hole add <points> [radius]` + ' · hole remove') : '',
      a.type === 'cubes' ? ok(a.mobSpawns.length > 0, a.mobSpawns.length ? `${a.mobSpawns.length} cube spawn${a.mobSpawns.length === 1 ? '' : 's'}` : 'Cube spawns (optional; else at the player spawn):', a.mobSpawns.length ? '' : `/game edit ${n} mobspawn add`, true) : '',
      a.type === 'ghasts' ? ok(a.mobSpawns.length > 0, a.mobSpawns.length ? `${a.mobSpawns.length} ghast spawn${a.mobSpawns.length === 1 ? '' : 's'}` : 'Ghast spawns (up high):', `/game edit ${n} mobspawn add`) : '',
      ok(!!a.spectate, a.spectate ? `Spectator area ${p(a.spectate)}, ${gmSpecBox(a)}: the queue for the next round waits here, players who are out watch from here${gmSpecSpawns(a)}`
        : 'Spectator area (optional; where the queue for the next round waits and players who are out watch), a box or a radius around you:', a.spectate ? '' : `/game edit ${n} spectate corner1` + ' + corner2 · ' + `/game edit ${n} spectate [radius]`, true),
      ok(a.exitPads.length > 0, a.exitPads.length ? `${a.exitPads.length} exit pad${a.exitPads.length === 1 ? '' : 's'}` : 'Exit pads (optional):', a.exitPads.length ? '' : `/game edit ${n} back add`, true),
    ].filter(Boolean);
    const starter = { ghasts: ' (snowballs are handed out and refilled anyway)', fishing: ' (a fishing rod is handed out anyway)',
      targets: ' (a bow and two stacks of arrows are handed out, topped up to a stack below 32)', gallery: ' (snowballs are handed out and refilled anyway)' }[a.type] || '';
    if (floor) steps.push(ok(true, 'After changing the platform size or gap, build the grid again:', `/game edit ${n} build`));
    const survival = floor || a.type === 'anvils' || a.type === 'lava';
    const mobs = {
      gallery: gmMobs(a, field, num, { label: 'Mobs walking the lanes', count: 'Mobs walking at once', peaceful: false, hint: 'They walk without fighting and can only be hit by shots. NPCs can\'t walk lanes.' }),
      ghasts: gmMobs(a, field, num, { label: 'Ghasts', nbt: '<code>{ExplosionPower:0}</code> keeps the arena whole', count: 'Ghasts at once', peaceful: false }),
      colorfloor: field('mobsEvery', 'A mob every … colours (0 = none)', num('mobsEvery', 0, 100))
        + gmMobs(a, field, num, { label: 'Mobs on the platforms', count: 'Mobs at most' }),
    }[a.type] || '';
    const own = {
      ghasts: '',
      colorfloor: field('colorMaterial', 'Platforms (nine of the 16 colours, picked anew each time)', `<select data-g="colorMaterial"><option value="wool" ${a.colorMaterial !== 'concrete' ? 'selected' : ''}>wool</option><option value="concrete" ${a.colorMaterial === 'concrete' ? 'selected' : ''}>concrete</option></select>`)
        + field('platformSize', 'Platform size (blocks)', num('platformSize', 1, 16)) + field('platformGap', 'Gap between platforms', num('platformGap', 0, 16))
        + field('roundSeconds', 'Seconds before a colour vanishes', num('roundSeconds', 1, 60, 0.1)) + field('speedUp', 'Faster after each refill (s)', num('speedUp', 0, 30, 0.1))
        + field('minRoundSeconds', 'Fastest (s)', num('minRoundSeconds', 1, 60, 0.1)) + field('refillEvery', 'Colours before the grid refills', num('refillEvery', 1, 8))
        ,
      anvils: field('anvilRate', 'Anvils a second at the start', num('anvilRate', 0.1, 50, 0.1)) + field('anvilGrowth', '% more every 10 seconds', num('anvilGrowth', 0, 500))
        + field('anvilAim', 'Right above a player (%; the rest anywhere)', num('anvilAim', 0, 100)),
      treasure: `<label class="pn-field pn-field-wide"><span>Treasure (one per line: <code>item=points</code>; the more it's worth, the rarer)</span><textarea data-g="treasureItems" data-lines="1" rows="3" spellcheck="false" placeholder="minecraft:diamond=5">${esc((a.treasureItems || []).join('\n'))}</textarea></label>`
        + field('maxAlive', 'Treasure lying around at once', num('maxAlive', 1, 200)),
      fishing: field('fishPoints', 'Points: cod, salmon', num('fishPoints', 0, 1000)) + field('rareFishPoints', 'Points: pufferfish, tropical fish', num('rareFishPoints', 0, 1000))
        + field('treasurePoints', 'Points: treasure', num('treasurePoints', 0, 1000)) + field('junkPoints', 'Points: junk', num('junkPoints', 0, 1000)),
      moles: field('moleSize', 'Holes per side', num('moleSize', 2, 9)) + field('moleGap', 'Blocks between holes', num('moleGap', 0, 4))
        + field('moleHole', 'Hole block (lights up while its head is up)', `<select data-g="moleHole">${[['minecraft:redstone_lamp', 'Redstone lamp'], ['minecraft:waxed_copper_bulb', 'Copper bulb'], ['minecraft:waxed_exposed_copper_bulb', 'Exposed copper bulb'],
          ['minecraft:waxed_weathered_copper_bulb', 'Weathered copper bulb'], ['minecraft:waxed_oxidized_copper_bulb', 'Oxidized copper bulb']]
          .map(([v, l]) => `<option value="${v}" ${(a.moleHole || 'minecraft:redstone_lamp') === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`)
        + field('moleMace', 'Mace in the kit (no damage, swings like a fist)', `<select data-g="moleMace" data-bool="1"><option value="true" ${a.moleMace !== false ? 'selected' : ''}>yes</option><option value="false" ${a.moleMace === false ? 'selected' : ''}>no</option></select>`)
        + field('moleSeconds', 'Seconds a head stays up (a third at the end)', num('moleSeconds', 0.3, 10, 0.1)) + field('maxAlive', 'Heads up at once', num('maxAlive', 1, 200))
        + `<label class="pn-field pn-field-wide"><span>Heads (one per line: <code>head=points</code>; a mob head block, or a player head's skin as a textures.minecraft.net URL, hash or base64 value; below 0 costs points)</span><textarea data-g="moleHeads" data-lines="1" rows="4" spellcheck="false" placeholder="minecraft:zombie_head=1&#10;minecraft:wither_skeleton_skull=-3">${esc((a.moleHeads || []).join('\n'))}</textarea></label>`,
      targets: field('targetMode', 'Targets appear', `<select data-g="targetMode"><option value="walls" ${a.targetMode !== 'anywhere' ? 'selected' : ''}>on the box's walls and floor</option><option value="anywhere" ${a.targetMode === 'anywhere' ? 'selected' : ''}>anywhere in it (floating)</option></select>`)
        + field('targetSeconds', 'Seconds a target stays', num('targetSeconds', 1, 60, 0.5)) + field('maxAlive', 'Targets at once', num('maxAlive', 1, 200))
        + '<p class="pn-hint pn-field-wide">A hit scores 1 + a point per 10 blocks from the spawn, a bullseye (the middle of the face) twice that. Targets only go where there is air and are taken away again.</p>',
      gallery: field('gallerySpeed', 'Walking speed at the start (blocks a second; 15 % faster every 15 s)', num('gallerySpeed', 0.2, 20, 0.1))
        + `<label class="pn-field pn-field-wide"><span>Points per mob (one per line: <code>mob=points</code>; mobs not listed give 1, below 0 costs)</span><textarea data-g="galleryScores" data-lines="1" rows="3" spellcheck="false" placeholder="minecraft:villager=-5">${esc((a.galleryScores || []).join('\n'))}</textarea></label>`,
      chef: field('chefNpc', 'The cook (an NPC)', `<select data-g="chefNpc"><option value="">(pick one)</option>${(gm.npcs || []).map((x) => `<option value="${esc(x.name)}" ${x.name.toLowerCase() === (a.chefNpc || '').toLowerCase() ? 'selected' : ''}>${esc(x.title || x.name)}</option>`).join('')}${a.chefNpc && !cook ? `<option value="${esc(a.chefNpc)}" selected>${esc(a.chefNpc)} (no such NPC)</option>` : ''}</select>`)
        + field('chefPause', 'Seconds before the next order', num('chefPause', 0, 60))
        + `<label class="pn-field pn-field-wide"><span>Orders (one per line: <code>items = points</code>, items as <code>bread x2, cake</code>; picked at random; served within 20 seconds: +1)</span><textarea data-g="chefOrders" data-lines="1" rows="5" spellcheck="false" placeholder="bread x2, cookie x4 = 5">${esc((a.chefOrders || []).join('\n'))}</textarea></label>`
        + '<p class="pn-hint pn-field-wide">Their own things are always put aside. Players take ingredients from the supply chests, craft or cook them in the kitchen and right-click the cook to serve. The chests are filled again at each round and every 30 seconds.</p>',
      cubes: field('cubeSize', 'Cube size', `<select data-g="cubeSize" data-num="1"><option value="1" ${(a.cubeSize || 1) === 1 ? 'selected' : ''}>small (about half a block)</option><option value="2" ${a.cubeSize === 2 ? 'selected' : ''}>full size (about a block)</option></select>`)
        + field('maxAlive', 'Cubes rolling at once', num('maxAlive', 1, 30))
        + field('cubePower', 'Punch strength (% of vanilla; at 100 a bouncy cube flies about 40 blocks)', num('cubePower', 10, 300))
        + field('cubeShove', 'Punching another player shoves them (no damage)', `<select data-g="cubeShove" data-bool="1"><option value="true" ${a.cubeShove !== false ? 'selected' : ''}>yes</option><option value="false" ${a.cubeShove === false ? 'selected' : ''}>no</option></select>`)
        + `<label class="pn-field pn-field-wide"><span>Cubes (one per line: <code>block=points wN</code>; the block the cube holds picks how it rolls, <code>wN</code> how often it comes; below 0 costs points)</span><textarea data-g="cubeBlocks" data-lines="1" rows="6" spellcheck="false" placeholder="minecraft:dirt=1 w4&#10;minecraft:soul_sand=-2">${esc((a.cubeBlocks || []).join('\n'))}</textarea></label>`
        + '<p class="pn-hint pn-field-wide">Blocks: dirt, clay, mud rolls normally · planks and logs bounce · blue ice, packed ice, snow slide far (from 26.4 on, blue ice also freezes water it rolls over) · wool floats · soul sand is heavy · honeycomb block sticks · TNT is lit by the first punch and goes off (breaks nothing in the arena, hurts nobody). A cube scores the hole\'s points times its own for whoever punched it last; one that rolls in by itself scores nothing. Every cube shows its points: white 1, green 2, gold 3+, red costs. Needs Minecraft 26.3 or newer.</p>',
      lava: field('lavaSeconds', 'Seconds before the next layer at the start', num('lavaSeconds', 0.5, 120, 0.5)) + field('lavaSpeedUp', 'Faster each layer (s)', num('lavaSpeedUp', 0, 30, 0.05))
        + field('lavaFastest', 'Fastest (s)', num('lavaFastest', 0.5, 120, 0.5))
        + '<p class="pn-hint pn-field-wide">The lava fills the play box from its floor up, a layer at a time, only where there is air, and doesn\'t flow. Touching it is out. When it reaches the top, everyone still up made it. Afterwards all lava and fire in and near the box go, so build it of blocks that don\'t burn and don\'t put your own lava near it.</p>',
    }[a.type] || '';
    const gear = `<select data-g="gear"><option value="kit" ${a.gear === 'kit' ? 'selected' : ''}>kit (their things are kept safe)</option><option value="own" ${a.gear === 'own' ? 'selected' : ''}>their own</option></select>`;
    return {
      setup: steps,
      play: field('joinSeconds', 'Join window (seconds)', num('joinSeconds', 0, 120)) + field('maxPlayers', 'Players at most', num('maxPlayers', 1, 32))
        + field('timeLimit', survival ? 'Longest round (seconds, 0 = until the last one is out)' : 'Round length (seconds)', num('timeLimit', 0, 3600))
        + field('gear', `Gear${starter}`, gear) + own
        + `<p class="pn-hint pn-field-wide">${survival ? 'Score: how long they lasted; with two or more players the last one standing wins.' : 'Score: the most when the time is up.'} Nobody dies in a round: a deadly hit knocks them out (their score still counts). Rewards: the commands below, or the Rewards triggers "Finishes a game" / "Sets a personal best".</p>`,
      mobs,
    };
  }

  /** A head hunt's fields: the skin, the reward every few heads, and where the heads are. */
  function gmHeadFields(a, field, num, lines) {
    const n = esc(a.name);
    const skin = gm.headSkins[a.id];
    const setup = [
      gmOk(!!skin, skin ? 'Head skin set' : 'Head skin (on the Head hunt tab, or in game):', skin ? '' : `/game edit ${n} texture <url>`),
      gmOk(a.heads.length > 0, a.heads.length ? `${a.heads.length} head${a.heads.length === 1 ? '' : 's'} hidden; more (placing one adds it):` : 'Hide heads: take some and place them', `/game edit ${n} headitem`),
      gmOk(true, 'A player head you look at joins with', `/game edit ${n} head add`),
    ];
    const face = skin ? `<img class="pn-gm-headface" src="info/heads/${esc(skin)}" alt="" width="32" height="32">` : '';
    const list = a.heads.length
      ? `<ul class="pn-gm-heads">${a.heads.map((h, hi) => `<li><span>${esc(dimShort(h.dim))} · ${Math.round(h.x)}, ${Math.round(h.y)}, ${Math.round(h.z)}</span><button type="button" class="np-btn small danger" data-gact="headrm" data-h="${hi}" title="Take this head out of the hunt (the block stays)"><i class="bi bi-x-lg"></i></button></li>`).join('')}</ul>`
      : '<p class="pn-hint">No heads hidden yet.</p>';
    return {
      setup,
      play: '<p class="pn-hint pn-field-wide">Break a head in creative (as an admin) to take it out; players can\'t break them.</p>'
        + `<label class="pn-field pn-field-wide"><span>Head skin (textures.minecraft.net URL, its hash, or the base64 value)</span><span class="pn-gm-skin">${face}<input type="text" data-g="headTexture" value="${esc(a.headTexture || '')}" placeholder="http://textures.minecraft.net/texture/…"></span></label>`
      + `<div class="pn-field pn-field-wide"><span>Where the heads are</span>${list}</div>`,
      rewards: field('rewardEvery', 'A reward every … heads (0 = none)', num('rewardEvery', 0, 10000))
        + lines('everyCommands', 'Commands every few heads ({player}, {found}, {total})')
        + '<p class="pn-hint pn-field-wide">Also the Rewards trigger "Finds hidden heads" (every … heads). Finding them all runs the commands below and "Finishes a game".</p>',
    };
  }

  function gmChanged(rerender) {
    gm.dirty = true;
    GM_SAVES.forEach(([b, m]) => { $(b).disabled = false; formMsg(m, 'Not saved yet.', true); });
    if (rerender) renderArenas();
  }

  // Katters boss picker: adds its line to the bosses list (and that counts as a change).
  gmOn('change', (e) => {
    // A pool typed in: the pools card shows it (once the field is left, not on every key).
    if (e.target.dataset.g === 'arenaPool') { gmRenderPools(can('settings.server')); return; }
    if (!e.target.dataset.katters || !e.target.value) return;
    const box = e.target.closest('[data-arena]')?.querySelector('textarea[data-g="bosses"]');
    if (!box) return;
    box.value = (box.value.trim() ? box.value.trimEnd() + '\n' : '') + e.target.value;
    e.target.value = '';
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });

  gmOn('input', (e) => {
    const card = e.target.closest('[data-arena]');
    const k = e.target.dataset.g;
    if (!card || !k) return;
    const a = gm.settings.arenas[+card.dataset.arena];
    if (e.target.type === 'checkbox') a[k] = e.target.checked;
    else if (e.target.type === 'number') a[k] = Number(e.target.value) || 0;
    else if (e.target.dataset.bool) a[k] = e.target.value === 'true';
    else if (e.target.dataset.num) a[k] = Number(e.target.value) || 0;
    else if (k === 'waveLines') {
      // "5: husk x6, skeleton x2" per line → { "5": "husk x6, skeleton x2" }
      a[k] = {};
      e.target.value.split('\n').forEach((line) => {
        const m = line.match(/^\s*(\d{1,4})\s*[:=]\s*(.+?)\s*$/);
        if (m) a[k][String(Number(m[1]))] = m[2];
      });
    }
    else if (k === 'loopSong') {
      // Picking a song (or none) replaces a sound set before; "__old__" keeps that one.
      if (e.target.value !== '__old__') { a.loopSong = e.target.value; a.loopSound = ''; a.loopSeconds = 0; }
    }
    else if (k === 'palette' || k === 'colors') a[k] = e.target.value.split(',').map((x) => x.trim()).filter(Boolean);
    else if (e.target.dataset.lines) a[k] = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean);
    else a[k] = e.target.value;
    if (k === 'enabled') card.classList.toggle('off', !a.enabled);
    if (k === 'bosses' || k === 'bossOrder') { const ul = card.querySelector('.pn-gm-bosslist'); if (ul) ul.innerHTML = gmBossList(a); }
    gmChanged(k === 'gear');
  });
  gmOn('click', async (e) => {
    // A card's own tabs.
    const tb = e.target.closest('[data-gtab]');
    if (tb) {
      const card = tb.closest('[data-arena]');
      const a = gm.settings.arenas[+card.dataset.arena];
      gmTab[a.id || a.name] = tb.dataset.gtab;
      card.querySelectorAll('[data-gtab]').forEach((x) => x.classList.toggle('active', x === tb));
      card.querySelectorAll('[data-pane]').forEach((x) => { x.hidden = x.dataset.pane !== tb.dataset.gtab; });
      return;
    }
    // The card's header opens and closes it (not its switch or buttons).
    const head = e.target.closest('.pn-gm-toggle');
    if (head && !e.target.closest('input, button, label, select, a')) {
      const card = head.closest('[data-arena]');
      const a = gm.settings.arenas[+card.dataset.arena];
      const key = a.id || a.name;
      if (card.classList.toggle('collapsed')) gmOpen.delete(key); else gmOpen.add(key);
      gmKeepOpen();
      return;
    }
    const b = e.target.closest('[data-gact]');
    if (!b) return;
    const a = gm.settings.arenas[+b.closest('[data-arena]').dataset.arena];
    if (b.dataset.gact === 'ptrm') {
      gm.removed.points.push(spotKey(a.id, b.dataset.pk, a[b.dataset.pk][+b.dataset.pi]));
      a[b.dataset.pk].splice(+b.dataset.pi, 1);
      gmChanged(true);
    } else if (b.dataset.gact === 'headrm') {
      gm.removed.points.push(spotKey(a.id, 'heads', a.heads[+b.dataset.h]));
      a.heads.splice(+b.dataset.h, 1);
      gmChanged(true);
    } else if (b.dataset.gact === 'delete') {
      if (!confirm(`Remove ${a.name}? Its scores stay in the world file; what it built stays in the world.`)) return;
      if (a.id) gm.removed.arenas.push(a.id);
      gm.settings.arenas = gm.settings.arenas.filter((x) => x !== a);
      gmChanged(true);
    } else if (b.dataset.gact === 'reset') {
      if (!confirm(`Clear all best scores of ${a.name}?`)) return;
      try {
        await api('api/games/reset', { id: a.id });
        gmNote('Scores cleared.', true);
        gm.dirty = false;
        loadGames();
      } catch (err) {
        gmNote(err.message, false);
      }
    }
  });
  // Search, filters and sorting above the game lists (not settings: never counted as a change).
  [['pn-gm-tools', 'pn-gm-list'], ['pn-ar-tools', 'pn-ar-list']].forEach(([tools, list]) => {
    const set = (e) => {
      const k = e.target.dataset.gv;
      if (!k) return;
      gmViewOf(list)[k] = e.target.value;
      gmKeepView();
      if (k === 'sort') renderArenas(); else gmFilter(list);
    };
    $(tools).addEventListener('input', set);
    $(tools).addEventListener('click', (e) => {
      const b = e.target.closest('[data-gv-all]');
      if (!b) return;
      const open = b.dataset.gvAll === 'open';
      $(list).querySelectorAll('[data-arena]:not([hidden])').forEach((card) => {
        const a = gm.settings.arenas[+card.dataset.arena];
        card.classList.toggle('collapsed', !open);
        if (open) gmOpen.add(a.id || a.name); else gmOpen.delete(a.id || a.name);
      });
      gmKeepOpen();
    });
  });
  $('pn-gm-enabled').addEventListener('change', (e) => { gm.settings.enabled = e.target.checked; gmChanged(false); });
  $('pn-gm-qparty').addEventListener('change', (e) => { gm.settings.quickMenu.party = e.target.checked; gmChanged(false); });
  $('pn-gm-hub').addEventListener('click', (e) => {
    if (!e.target.closest('#pn-gm-hub-clear')) return;
    gm.settings.hub = null;
    gmChanged(true);
  });
  GM_SAVES.forEach(([b, msg]) => $(b).addEventListener('click', async () => {
    try {
      await api('api/games', { ...gm.settings, removed: gm.removed });
      gm.dirty = false;
      formMsg(msg, serverRunning ? 'Saved. The server picks it up within a few seconds.' : 'Saved.', true);
      loadGames();
    } catch (err) {
      formMsg(msg, err.message, false);
    }
  }));

  // ── Guides (Markdown, shown in a dialog) ──

  /** A small Markdown subset: headings, paragraphs, lists, tables, code, quotes as tips, bold, italics, links. */
  function mdToHtml(md) {
    const inline = (t) => esc(t)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
      // Links to the other docs (ROGUE.md, BOSSES.md…) open their guide here; anything else that isn't http(s) stays text.
      .replace(/\[([^\]]+)\]\(([A-Z]+)\.md(?:#[^)]*)?\)/g, (m, t, f) => ({ BOSSES: 1, DUNGEONS: 1, ROGUE: 1 }[f] ? `<a href="guide:${f.toLowerCase()}">${t}</a>` : f === 'GAMES' ? `<a href="guide:basics">${t}</a>` : t))
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+|guide:[a-z]+)\)/g, (m, t, u) => u.startsWith('guide:') ? `<a href="${u}">${t}</a>` : `<a href="${u}" target="_blank" rel="noopener">${t} <i class="bi bi-box-arrow-up-right"></i></a>`)
      // In-page links ([Random rooms](#5-random-rooms)) stay text.
      .replace(/\[([^\]]+)\]\(#[^)]*\)/g, '$1');
    const out = [];
    const lines = md.replace(/\r/g, '').split('\n');
    for (let i = 0; i < lines.length;) {
      const l = lines[i];
      if (!l.trim()) { i++; continue; }
      if (l.startsWith('```')) {
        const body = [];
        for (i++; i < lines.length && !lines[i].startsWith('```'); i++) body.push(lines[i]);
        i++;
        out.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
        continue;
      }
      const h = l.match(/^(#{1,4})\s+(.*)$/);
      if (h) {
        // A heading naming a boss or the like (`ncc:frost_warden`) can be jumped to: id g-ncc-frost_warden.
        const key = h[2].match(/`([a-z0-9_]+:[a-z0-9_]+)`/);
        out.push(`<h${h[1].length + 1}${key ? ` id="g-${key[1].replace(':', '-')}"` : ''}>${inline(h[2])}</h${h[1].length + 1}>`);
        i++;
        continue;
      }
      if (/^\s*\|/.test(l)) {
        const rows = [];
        for (; i < lines.length && /^\s*\|/.test(lines[i]); i++) rows.push(lines[i].trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
        const head = rows.shift();
        const body = rows.filter((r) => !r.every((c) => /^:?-+:?$/.test(c)));
        out.push(`<div class="pn-md-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      if (/^>\s?/.test(l)) {
        const body = [];
        for (; i < lines.length && /^>\s?/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ''));
        out.push(`<div class="pn-md-tip"><i class="bi bi-lightbulb"></i><div>${inline(body.join(' '))}</div></div>`);
        continue;
      }
      const li = /^(\s*)([-*]|\d+\.)\s+/;
      if (li.test(l)) {
        const ordered = /^\s*\d+\./.test(l);
        const items = [];
        for (; i < lines.length && (li.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length)); i++) {
          if (li.test(lines[i])) items.push(lines[i].replace(li, '')); else items[items.length - 1] += ' ' + lines[i].trim();
        }
        out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((x) => `<li>${inline(x)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
        continue;
      }
      const para = [];
      for (; i < lines.length && lines[i].trim() && !/^(#{1,4}\s|```|\s*\||>|\s*([-*]|\d+\.)\s)/.test(lines[i]); i++) para.push(lines[i].trim());
      out.push(`<p>${inline(para.join(' '))}</p>`);
    }
    return out.join('');
  }

  const guideCache = {};
  /** A guide's Markdown (fetched once). */
  async function guideText(name) {
    if (!guideCache[name]) {
      const res = await fetch(`guides/${encodeURIComponent(name)}.md?v=${encodeURIComponent((me && me.version) || '')}`);
      if (!res.ok) throw new Error('No guide for this yet.');
      guideCache[name] = await res.text();
    }
    return guideCache[name];
  }
  /** The built-in bosses from the boss guide: key → { name, line } (its first line under the heading). */
  async function bossInfo() {
    if (gm.bossInfo) return gm.bossInfo;
    const out = {};
    try {
      const lines = (await guideText('bosses')).split('\n');
      lines.forEach((l, i) => {
        const m = l.match(/^###\s+(.+?)\s+—\s+`([a-z0-9_]+:[a-z0-9_]+)`/);
        if (m) out[m[2]] = { name: m[1], line: (lines.slice(i + 1).find((x) => x.trim()) || '').replace(/[*`]/g, '').trim() };
      });
    } catch (e) { /* the list just shows the keys */ }
    return (gm.bossInfo = out);
  }
  /** Opens guides/<name>.md in the guide dialog. */
  async function openGuide(name, anchor) {
    const dlg = $('pn-guide');
    const tpl = GM_TEMPLATES.find((t) => t[0] === name);
    $('pn-guide-icon').className = `bi ${GAME_ICONS[name] || 'bi-book'}`;
    $('pn-guide-title').textContent = tpl ? tpl[1] : { basics: 'How games work', bosses: 'Bosses', dungeons: 'Dungeons', rogue: 'Rogue Runs', slots: 'Slot Machines' }[name] || name;
    const icon = { bosses: 'bi-emoji-angry', dungeons: 'bi-door-closed', rogue: 'bi-shuffle', slots: 'bi-dice-5' }[name];
    if (icon) $('pn-guide-icon').className = 'bi ' + icon;
    $('pn-guide-body').innerHTML = '<p class="pn-hint">Loading…</p>';
    if (!dlg.open) dlg.showModal();
    try {
      await guideText(name);
      // The first heading is the dialog's title already.
      $('pn-guide-body').innerHTML = mdToHtml(guideCache[name].replace(/^#\s+.*\n/, ''));
      $('pn-guide-body').scrollTop = 0;
      const to = anchor && document.getElementById('g-' + anchor.replace(':', '-'));
      if (to) { to.scrollIntoView({ block: 'start' }); to.classList.add('pn-md-hit'); }
    } catch (err) {
      $('pn-guide-body').innerHTML = `<p class="pn-hint">${esc(err.message)}</p>`;
    }
  }
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-guide]');
    if (g) { e.preventDefault(); openGuide(g.dataset.guide, g.dataset.anchor); return; }
    // Links between guides: guide:<name>.
    const link = e.target.closest('#pn-guide-body a[href^="guide:"]');
    if (link) { e.preventDefault(); openGuide(link.getAttribute('href').slice(6)); }
  });
  $('pn-guide-close').addEventListener('click', () => $('pn-guide').close());
  $('pn-guide').addEventListener('click', (e) => { if (e.target === $('pn-guide')) $('pn-guide').close(); });

  // ── NPCs ────────────────────────────────────────────────────────────────

  const nc = { settings: null, skins: {}, equipment: {}, shops: [], poses: [], dirty: false, removed: { npcs: [], path: [] } };
  const ncOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('pn-nc-open') || '[]'); } catch (e) { return []; } })());
  const ncKeepOpen = () => { try { localStorage.setItem('pn-nc-open', JSON.stringify([...ncOpen])); } catch (e) { /* private window */ } };

  /** Open sections of an NPC ("<npc>|<section>"), remembered in the browser; the rest show only their heading. */
  const ncSecs = new Set((() => { try { return JSON.parse(localStorage.getItem('pn-nc-secs') || '[]'); } catch (e) { return []; } })());
  const ncKey = (card) => nc.settings.npcs[+card.dataset.npc].id || 'new' + card.dataset.npc;
  /** Opens or closes a section: its heading and everything up to the next one. */
  function ncFold(h, open) {
    const k = ncKey(h.closest('[data-npc]')) + '|' + h.dataset.ncsec;
    if (open) ncSecs.add(k); else ncSecs.delete(k);
    try { localStorage.setItem('pn-nc-secs', JSON.stringify([...ncSecs])); } catch (e) { /* private window */ }
    ncShowSec(h, open);
  }
  function ncShowSec(h, open) {
    h.classList.toggle('open', open);
    for (let el = h.nextElementSibling; el && !el.dataset.ncsec; el = el.nextElementSibling) el.classList.toggle('pn-nc-shut', !open);
  }
  /** What a section holds, in a few words beside its heading. */
  function ncSecNote(n, k) {
    const count = (c, word) => (c ? `${c} ${word}${c === 1 ? '' : 's'}` : '');
    if (k === 'walk') return count((n.path || []).length, 'checkpoint');
    if (k === 'click') return count((n.onClick || []).length + (n.onHit || []).length, 'action');
    if (k === 'talk') return count((n.lines || []).length, 'line');
    if (k === 'sound') return (n.voice || '').replace(/^minecraft:/, '').replace(/_/g, ' ');
    if (k === 'hostile') return `${(n.hostile || {}).health || 0} health · ${(n.hostile || {}).damage || 0} damage`;
    return '';
  }

  async function loadNpcs(force) {
    if (nc.dirty && nc.settings && !force) { renderNpcs(); return; }
    try {
      const d = await api('api/npcs');
      nc.settings = d.settings;
      nc.skins = d.skins || {};
      nc.equipment = d.equipment || {};
      nc.shops = d.shops || [];
      nc.poses = d.poses || [];
      nc.keySet = !!d.mineskinKeySet;
      nc.dirty = false;
      nc.removed = { npcs: [], path: [] };
      renderNpcs();
      Dirty.reset('npcs');
    } catch (err) {
      formMsg('pn-nc-note', err.message, false);
    }
  }

  /** Actions as lines: "say: …" (a message to the player), "player: …" (a command as them), anything else a command as the server. */
  const ncActionsText = (list) => (list || []).map((a) => (a.type === 'message' ? 'say: ' : a.as === 'player' ? 'player: ' : '') + a.text).join('\n');
  const ncActionsRead = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(say|player|server)\s*:\s*(.*)$/i);
    if (!m) return { type: 'command', as: 'server', text: l };
    const k = m[1].toLowerCase();
    return k === 'say' ? { type: 'message', as: 'server', text: m[2] } : { type: 'command', as: k, text: m[2] };
  }).filter((a) => a.text);

  /** Worn and held items, like the game shows them (head to feet, then main and off hand). */
  function ncGear(items) {
    const at = new Map((items || []).map((it) => [it.slot, it]));
    const cell = (s, hint) => {
      const it = at.get(s);
      if (!it) return `<span class="pn-kit-slot pn-kit-${hint}"></span>`;
      const tip = JSON.stringify({ n: it.name + (it.count > 1 ? ` ×${it.count}` : ''), e: it.enchantments || [], id: it.id });
      const pic = it.icon ? `<img src="info/items/${esc(it.icon)}" alt="" width="32" height="32">` : `<b>${esc(it.name.slice(0, 3))}</b>`;
      return `<span class="pn-kit-slot filled${(it.enchantments || []).length ? ' ench' : ''}" data-itemtip="${esc(tip)}">${pic}</span>`;
    };
    return `<div class="pn-kit-inv"><div class="pn-kit-row">${cell(39, 'head')}${cell(38, 'chest')}${cell(37, 'legs')}${cell(36, 'feet')}<span class="pn-kit-gap"></span>${cell(0, 'mainhand')}${cell(40, 'offhand')}</div></div>`;
  }

  /** Mobs to pick a voice from (any other mob id works too). */
  const NC_VOICES = [
    'allay', 'bee', 'blaze', 'bogged', 'camel', 'cat', 'chicken', 'cow', 'creeper', 'drowned', 'enderman', 'evoker', 'fox', 'frog', 'frostbite', 'ghast', 'goat',
    'husk', 'iron_golem', 'llama', 'panda', 'parched', 'parrot', 'pig', 'piglin', 'piglin_brute', 'pillager', 'ravager', 'sheep', 'skeleton',
    'sniffer', 'snow_golem', 'spider', 'stray', 'villager', 'vindicator', 'wandering_trader', 'warden', 'witch', 'wither_skeleton', 'zombie',
    'zombie_villager', 'zombified_piglin'];

  function renderNpcs() {
    const edit = can('settings.server');
    const s = nc.settings;
    $('pn-nc-enabled').checked = s.enabled;
    $('pn-nc-enabled').disabled = !edit;
    $('pn-nc-add').disabled = !edit;
    $('pn-nc-key').value = s.mineskinKey || '';
    $('pn-nc-key').placeholder = nc.keySet && !nc.removed.mineskinKey ? 'saved (type a new one to replace it)' : 'optional, for picture links';
    $('pn-nc-key').disabled = !edit;
    $('pn-nc-key-clear').hidden = !nc.keySet || !!nc.removed.mineskinKey;
    const opt = (v, cur, label) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
    $('pn-nc-list').innerHTML = s.npcs.map((n, i) => {
      const key = n.id || 'new' + i;
      const face = nc.skins[n.id] ? `<img class="pn-gm-headface" src="info/heads/${esc(nc.skins[n.id])}" alt="" width="32" height="32">` : '<i class="bi bi-person-badge"></i>';
      const field = (label, html, wide) => `<label class="pn-field${wide ? ' pn-field-wide' : ''}"><span>${label}</span>${html}</label>`;
      const sec = (k, icon, label) => `<h4 class="pn-ps-sub pn-field-wide pn-nc-sec" data-ncsec="${k}" title="Open or close"><i class="bi bi-chevron-right pn-nc-chevron"></i><i class="bi bi-${icon}"></i> <span>${label}</span><small class="pn-hint">${esc(ncSecNote(n, k))}</small></h4>`;
      const num = (k, min, max, step, v) => `<input type="number" data-n="${k}" value="${v}" min="${min}" max="${max}" step="${step || 1}">`;
      const h = n.hostile || {};
      const hnum = (k, min, max, step) => `<input type="number" data-h="${k}" value="${h[k]}" min="${min}" max="${max}" step="${step || 1}">`;
      const where = n.spot ? `${esc(dimShort(n.spot.dim))} · ${Math.round(n.spot.x)}, ${Math.round(n.spot.y)}, ${Math.round(n.spot.z)}` : '';
      const shop = nc.shops.find((x) => x.id === n.shop);
      const path = (n.path || []).map((c, ci) => `<li><span>${ci + 1}. ${esc(dimShort(c.pos.dim))} · ${Math.round(c.pos.x)}, ${Math.round(c.pos.y)}, ${Math.round(c.pos.z)}</span>
        <label class="pn-nc-wait">wait <input type="number" data-pw="${ci}" value="${c.waitSeconds || 0}" min="0" max="600"> s</label>
        <button type="button" class="np-btn small danger" data-nact="pathrm" data-pi="${ci}" title="Take this checkpoint away"><i class="bi bi-x-lg"></i></button></li>`).join('');
      return `<section class="pn-gm-card${ncOpen.has(key) ? '' : ' collapsed'}" data-npc="${i}">
        <div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <span class="pn-rw-give-icon">${face}</span>
          <b class="pn-gm-name">${esc(n.title || n.name || 'New NPC')}</b>${n.title && n.title !== n.name ? `<span class="pn-hint">${esc(n.name)}</span>` : ''}
          <span class="np-chip">${n.spot ? ((n.path || []).length ? `walks ${n.path.length} checkpoint${n.path.length === 1 ? '' : 's'}` : esc((n.pose || 'standing').replace('_', ' '))) : 'not placed'}</span>
          ${shop ? `<span class="np-chip gold"><i class="bi bi-shop"></i> ${esc(shop.title || shop.name)}</span>` : ''}
          <span class="pn-rw-actions"><span class="pn-sp-tools" data-dirty-ignore><button type="button" class="np-btn small" data-nc-all="open" title="Open every section"><i class="bi bi-arrows-expand"></i></button><button type="button" class="np-btn small" data-nc-all="close" title="Close every section"><i class="bi bi-arrows-collapse"></i></button></span><button type="button" class="np-btn small danger" data-nact="delete" title="Remove the NPC"><i class="bi bi-trash"></i></button></span>
        </div>
        <p class="pn-hint">${n.spot ? `<i class="bi bi-geo-alt"></i> Stands at ${where}. Move it with <code>/npc place ${esc(n.name)}</code>.` : `<i class="bi bi-geo-alt"></i> Not placed: stand where it should be and type <code>/npc place ${esc(n.name)}</code>. (<code>/npc summon</code> only makes a fighting copy that roams, as in mob pools.)`} In mob pools: <code>npc:${esc(n.name)}</code></p>
        <div class="pn-rw-grid">
          ${sec('look', 'tag', `Name and look`)}
          ${field('Name (one word, for commands and mob pools)', `<input type="text" data-n="name" value="${esc(n.name)}" maxlength="32">`)}
          ${field(/^\s*random\s*$/i.test(n.skin || '') ? 'Shown name (empty = the name of the player the random skin is from)' : 'Shown name (empty = no name tag)', `<input type="text" data-n="title" value="${esc(n.title)}" maxlength="64">`)}
          ${field('Name colour (name tag and chat)', `<span class="pn-nc-color"><input type="color" data-n="nameColor" value="${esc(n.nameColor || '#ffffff')}">${n.nameColor ? '<button type="button" class="np-btn small" data-nact="nocolor" title="Back to the default (white)"><i class="bi bi-x-lg"></i></button>' : '<small class="pn-hint">default</small>'}</span>`)}
          ${field('Line under the name (optional)', `<input type="text" data-n="description" value="${esc(n.description)}" maxlength="100" placeholder="e.g. Right-click me!">`)}
          ${field('Skin: a player name, a link to a skin picture (any site; uploaded through MineSkin), a textures.minecraft.net link or hash, the base64 value, or <code>random</code>', `<span class="pn-gm-skin">${nc.skins[n.id] ? face : ''}<input type="text" data-n="skin" value="${esc(n.skin)}" placeholder="Notch"><button type="button" class="np-btn small" data-nact="randomskin" title="A random player's skin, another one with every server start"><i class="bi bi-shuffle"></i> Random player</button></span>${/^\s*random\s*$/i.test(n.skin || '') ? '<small class="pn-hint">A player from the heads Nice Mob Manager stored (banned players left out), another one with every server start; with no shown name it takes their name too. As a hostile, someone else each time one spawns (no name).</small>' : n.skinError ? `<small class="pn-hint pn-warn"><i class="bi bi-exclamation-triangle"></i> ${esc(n.skinError)}</small>` : /^https?:\/\//i.test(n.skin || '') && !/textures\.minecraft\.net/i.test(n.skin) && n.skin !== n.skinSource ? '<small class="pn-hint">Uploading through MineSkin after saving (a few seconds, server running).</small>' : ''}`, true)}
          ${field('Pose', `<select data-n="pose">${nc.poses.map((p) => opt(p, n.pose, p.replace('_', ' '))).join('')}</select>`)}
          ${field('Main hand', `<select data-n="mainHand">${opt('right', n.mainHand, 'right')}${opt('left', n.mainHand, 'left')}</select>`)}
          ${field('Size: smallest (1 = a player)', num('scaleMin', 0.1, 5, 0.05, n.scaleMin || 1))}
          ${field('Size: largest (random in between)', num('scaleMax', 0.1, 5, 0.05, n.scaleMax || 1))}
          ${field('Looks at players close by', `<select data-n="lookAtPlayers" data-bool="1">${opt(true, n.lookAtPlayers, 'yes')}${opt(false, n.lookAtPlayers, 'no')}</select>`)}
          <div class="pn-field pn-field-wide"><span>Wears and holds <small class="pn-hint">(<code>/npc equip ${esc(n.name)}</code>: what you wear and hold)</small></span>${ncGear(nc.equipment[n.id])}</div>
          ${sec('walk', 'signpost-split', `Walking`)}
          <div class="pn-field pn-field-wide"><span>Walking path <small class="pn-hint">(<code>/npc path ${esc(n.name)} add [wait]</code> at each checkpoint)</small></span>${path ? `<ul class="pn-gm-heads">${path}</ul>` : '<p class="pn-hint">No path: it stands on its spot.</p>'}</div>
          ${field('Path', `<select data-n="pathMode">${opt('loop', n.pathMode, 'round and round')}${opt('back', n.pathMode, 'back and forth')}${opt('random', n.pathMode, 'to random checkpoints')}</select>`)}
          ${field('Walking speed (0.1–1)', num('walkSpeed', 0.1, 1, 0.05, n.walkSpeed))}
          ${sec('click', 'hand-index', `Right-click and hit`)}
          ${field('Reward shop on a right-click', `<select data-n="shop">${opt('', n.shop, '(none)')}${opt('rogue_unlocks', n.shop, 'Rogue unlocks (Games → Rogue Runs)')}${nc.shops.map((x) => opt(x.id, n.shop, x.title || x.name)).join('')}</select>`)}
          ${field('Wait between two (s, per player)', num('cooldownSeconds', 0, 86400, 1, n.cooldownSeconds))}
          ${field('On a right-click (one per line: <code>say: Hello {player}!</code>, <code>player: spawn</code>, or a command as the server)', `<textarea data-n="onClick" rows="3" placeholder="say: Welcome, {player}!&#10;give {player} minecraft:cookie">${esc(ncActionsText(n.onClick))}</textarea>`, true)}
          ${field('On a hit (same as above)', `<textarea data-n="onHit" rows="2" placeholder="say: Ouch!">${esc(ncActionsText(n.onHit))}</textarea>`, true)}
          ${sec('talk', 'chat-dots', `Talking`)}
          ${field('Talking lines (one per line; for players close by)', `<textarea data-n="lines" rows="3" placeholder="Nice weather today.&#10;Have you seen the fair?">${esc((n.lines || []).join('\n'))}</textarea>`, true)}
          <div class="pn-field pn-field-wide"><span>Shown in</span><div class="pn-nc-where">${[['linesChat', 'Chat'], ['linesActionBar', 'Action bar'], ['linesTag', 'Line under the name']].map(([k, label]) => `<label class="np-check"><input type="checkbox" data-n="${k}" ${n[k] ? 'checked' : ''}> ${label}</label>`).join('')}</div>
            <small class="pn-hint pn-warn" data-nc-nowhere ${n.linesChat || n.linesActionBar || n.linesTag ? 'hidden' : ''}><i class="bi bi-exclamation-triangle"></i> Nothing ticked: its lines don't show anywhere.</small></div>
          ${field('Lines', `<select data-n="clickLines" data-bool="1">${opt(false, n.clickLines, 'now and then to players close by')}${opt(true, n.clickLines, 'the next one on each right-click')}</select>`)}
          ${field('Close by (blocks)', num('lineRadius', 2, 32, 1, n.lineRadius))}
          ${field('About every (seconds)', num('lineEverySeconds', 5, 3600, 1, n.lineEverySeconds))}
          ${sec('sound', 'volume-up', `Sounds`)}
          ${field('Sounds like (a mob: its idle, hurt, death and step sounds; empty = silent)', `<input type="text" data-n="voice" value="${esc((n.voice || '').replace(/^minecraft:/, ''))}" list="pn-nc-voices" placeholder="husk">`)}
          ${field('Pitch (0.5–2; 1 = the mob\'s own)', num('voicePitch', 0.5, 2, 0.05, n.voicePitch || 1))}
          ${field('Volume (0.1–3)', num('voiceVolume', 0.1, 3, 0.1, n.voiceVolume || 1))}
          ${sec('hostile', 'lightning', `As a hostile (<code>npc:${esc(n.name)}</code> in mob pools)`)}
          ${field('Health', hnum('health', 1, 2048))}
          ${field('Damage', hnum('damage', 0, 200, 0.5))}
          ${field('Speed (0.25 is a player walking)', hnum('speed', 0.05, 1, 0.01))}
          ${field('Armor', hnum('armor', 0, 30))}
          ${field('Notices players within (blocks)', hnum('followRange', 8, 64))}
          ${field('Drops when killed (loot table; empty = nothing)', `<input type="text" data-n="lootTable" value="${esc(n.lootTable || '')}" placeholder="minecraft:entities/zombie">`)}
        </div>
      </section>`;
    }).join('') || '<p class="np-empty">No NPCs yet. Stand where one should be in game and type <code>/npc create Guide</code>, or <code>/npc adopt Guide</code> next to a mannequin you made before.</p>';
    $('pn-nc-list').insertAdjacentHTML('beforeend', `<datalist id="pn-nc-voices">${NC_VOICES.map((v) => `<option value="${v}">`).join('')}</datalist>`);
    $('pn-nc-list').querySelectorAll('input, select, textarea, button:not([data-nc-all])').forEach((el) => { el.disabled = !edit; });
    $('pn-nc-list').querySelectorAll('[data-ncsec]').forEach((h) => ncShowSec(h, ncSecs.has(ncKey(h.closest('[data-npc]')) + '|' + h.dataset.ncsec)));
    $('pn-nc-save').disabled = !edit;
  }

  function ncChanged(rerender) {
    nc.dirty = true;
    $('pn-nc-save').disabled = false;
    formMsg('pn-nc-msg', 'Not saved yet.', true);
    if (rerender) renderNpcs();
  }

  $('pn-nc-list').addEventListener('input', (e) => {
    const card = e.target.closest('[data-npc]');
    if (!card) return;
    const n = nc.settings.npcs[+card.dataset.npc];
    const t = e.target;
    if (t.dataset.h) n.hostile[t.dataset.h] = Number(t.value) || 0;
    else if (t.dataset.pw !== undefined) n.path[+t.dataset.pw].waitSeconds = Number(t.value) || 0;
    else if (t.dataset.n) {
      const k = t.dataset.n;
      if (t.type === 'number') n[k] = Number(t.value) || 0;
      else if (t.type === 'checkbox') {
        n[k] = t.checked;
        card.querySelector('[data-nc-nowhere]').hidden = n.linesChat || n.linesActionBar || n.linesTag;
      } else if (t.dataset.bool) n[k] = t.value === 'true';
      else if (k === 'onClick' || k === 'onHit') n[k] = ncActionsRead(t.value);
      else if (k === 'lines') n[k] = t.value.split('\n').map((x) => x.trim()).filter(Boolean);
      else n[k] = t.value;
    } else return;
    card.querySelectorAll('[data-ncsec]').forEach((h) => { h.querySelector('small').textContent = ncSecNote(n, h.dataset.ncsec); });
    ncChanged(false);
  });
  $('pn-nc-list').addEventListener('click', (e) => {
    const head = e.target.closest('.pn-gm-toggle');
    if (head && !e.target.closest('input, button, label, select, a')) {
      const card = head.closest('[data-npc]');
      const n = nc.settings.npcs[+card.dataset.npc];
      const key = n.id || 'new' + card.dataset.npc;
      if (card.classList.toggle('collapsed')) ncOpen.delete(key); else ncOpen.add(key);
      ncKeepOpen();
      return;
    }
    const h = e.target.closest('[data-ncsec]');
    if (h) { ncFold(h, !h.classList.contains('open')); return; }
    const all = e.target.closest('[data-nc-all]');
    if (all) { all.closest('[data-npc]').querySelectorAll('[data-ncsec]').forEach((x) => ncFold(x, all.dataset.ncAll === 'open')); return; }
    const b = e.target.closest('[data-nact]');
    if (!b) return;
    const n = nc.settings.npcs[+b.closest('[data-npc]').dataset.npc];
    if (b.dataset.nact === 'pathrm') {
      const c = n.path[+b.dataset.pi];
      if (n.id) nc.removed.path.push(spotKey(n.id, 'path', c.pos));
      n.path.splice(+b.dataset.pi, 1);
      ncChanged(true);
    } else if (b.dataset.nact === 'randomskin') {
      n.skin = 'random';
      n.skinError = '';
      delete nc.skins[n.id];
      ncChanged(true);
    } else if (b.dataset.nact === 'nocolor') {
      n.nameColor = '';
      ncChanged(true);
    } else if (b.dataset.nact === 'delete') {
      if (!confirm(`Remove the NPC ${n.name}?`)) return;
      if (n.id) nc.removed.npcs.push(n.id);
      nc.settings.npcs = nc.settings.npcs.filter((x) => x !== n);
      ncChanged(true);
    }
  });
  $('pn-nc-enabled').addEventListener('change', (e) => { nc.settings.enabled = e.target.checked; ncChanged(false); });
  $('pn-nc-key').addEventListener('input', (e) => { nc.settings.mineskinKey = e.target.value.trim(); delete nc.removed.mineskinKey; ncChanged(false); });
  $('pn-nc-key-clear').addEventListener('click', () => { nc.removed.mineskinKey = ['1']; nc.settings.mineskinKey = ''; ncChanged(true); });
  $('pn-nc-add').addEventListener('click', () => {
    let name = 'npc';
    for (let k = 2; nc.settings.npcs.some((x) => x.name.toLowerCase() === name.toLowerCase()); k++) name = 'npc' + k;
    nc.settings.npcs.push({ id: '', name, title: name, description: '', skin: '', pose: 'standing', mainHand: 'right', equipment: [], spot: null, lookAtPlayers: true,
      nameColor: '', path: [], pathMode: 'loop', walkSpeed: 0.25, scaleMin: 1, scaleMax: 1, lootTable: '', onClick: [], onHit: [], cooldownSeconds: 1, shop: '', lines: [], lineRadius: 8, lineEverySeconds: 20, clickLines: false, linesChat: true, linesActionBar: false, linesTag: true, voice: '', voicePitch: 1, voiceVolume: 1,
      hostile: { health: 20, damage: 3, speed: 0.25, armor: 0, followRange: 32 } });
    const key = 'new' + (nc.settings.npcs.length - 1);
    ncOpen.add(key);
    [...ncSecs].filter((k) => k.startsWith(key + '|')).forEach((k) => ncSecs.delete(k));
    ncSecs.add(key + '|look');
    ncChanged(true);
  });
  $('pn-nc-save').addEventListener('click', async () => {
    // New NPCs get their id on saving: what was open on them stays open.
    const fresh = nc.settings.npcs.map((n, i) => (n.id ? null : { i, name: n.name.trim() })).filter(Boolean);
    try {
      await api('api/npcs', { ...nc.settings, removed: nc.removed });
      nc.dirty = false;
      formMsg('pn-nc-msg', serverRunning ? 'Saved. The server picks it up within a few seconds.' : 'Saved.', true);
      await loadNpcs(true);
      let moved = false;
      fresh.forEach(({ i, name }) => {
        const n = nc.settings.npcs[i];
        const secs = [...ncSecs].filter((k) => k.startsWith(`new${i}|`));
        secs.forEach((k) => ncSecs.delete(k));
        const open = ncOpen.delete('new' + i);
        if (!n || !n.id || n.name !== name) return;
        if (open) ncOpen.add(n.id);
        secs.forEach((k) => ncSecs.add(n.id + k.slice(k.indexOf('|'))));
        moved = true;
      });
      if (moved) {
        ncKeepOpen();
        try { localStorage.setItem('pn-nc-secs', JSON.stringify([...ncSecs])); } catch (e) { /* private window */ }
        if (!nc.dirty) renderNpcs();
      }
    } catch (err) {
      formMsg('pn-nc-msg', err.message, false);
    }
  });

  // ── Slot Machines ───────────────────────────────────────────────────────

  const sm = { settings: null, looks: [], icons: {}, points: { name: 'Points', enabled: true }, dirty: false, removed: { types: [], machines: [] } };
  const smOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('pn-sm-open') || '[]'); } catch (e) { return []; } })());
  const smKeepOpen = () => { try { localStorage.setItem('pn-sm-open', JSON.stringify([...smOpen])); } catch (e) { /* private window */ } };
  const smId = (s) => { const t = String(s || '').trim().toLowerCase(); return t && !t.includes(':') ? 'minecraft:' + t : t; };
  const smName = (id) => String(id || '').replace(/^minecraft:/, '').replace(/_/g, ' ');

  async function loadSlots(force) {
    if (sm.dirty && sm.settings && !force) { renderSlots(); return; }
    try {
      const d = await api('api/slots');
      sm.settings = d.settings;
      sm.looks = d.looks || [];
      sm.icons = d.icons || {};
      sm.points = d.points || sm.points;
      sm.dirty = false;
      sm.removed = { types: [], machines: [] };
      renderSlots();
      Dirty.reset('slots');
    } catch (err) {
      formMsg('pn-sm-note', err.message, false);
    }
  }

  /** A symbol: its picture when the panel has one, else its name. */
  function smPic(id) {
    const h = sm.icons[smId(id)];
    return h ? `<img class="pn-sm-pic" src="info/items/${esc(h)}" alt="" width="24" height="24" title="${esc(smName(id))}">` : `<span class="pn-sm-pic pn-sm-noimg" title="${esc(smName(id))}">${esc(smName(id).slice(0, 3))}</span>`;
  }

  function renderSlots() {
    const edit = can('settings.server');
    const s = sm.settings;
    const pts = sm.points.name || 'Points';
    $('pn-sm-enabled').checked = s.enabled;
    $('pn-sm-list').innerHTML = s.types.map((t, i) => {
      const key = t.id || 'new' + i;
      const field = (label, html, wide) => `<label class="pn-field${wide ? ' pn-field-wide' : ''}"><span>${label}</span>${html}</label>`;
      const H = (icon, title) => `<h4 class="pn-ps-sub pn-field-wide"><i class="bi ${icon}"></i> ${title}</h4>`;
      const chance = (t.wins || []).reduce((a, w) => a + (Number(w.chance) || 0), 0);
      const back = t.cost > 0 ? (t.wins || []).reduce((a, w) => a + (Number(w.chance) || 0) / 100 * (Number(w.payout) || 0), 0) / t.cost : 0;
      const used = s.machines.filter((m) => m.type === t.id).length;
      const wins = (t.wins || []).map((w, wi) => `<div class="pn-sm-win" data-w="${wi}">
          <div class="pn-sm-row">${[0, 1, 2].map((k) => `<span class="pn-sm-sym">${smPic((w.symbols || [])[k] || '')}<input type="text" data-ws="${k}" value="${esc((w.symbols || [])[k] || '')}" placeholder="minecraft:diamond"></span>`).join('')}</div>
          <label class="pn-field"><span>Chance per pull (%)</span><input type="number" data-wk="chance" value="${w.chance}" min="0" max="100" step="0.01"></label>
          <label class="pn-field"><span>Pays (${esc(pts)})</span><input type="number" data-wk="payout" value="${w.payout}" min="0" step="1"></label>
          <label class="pn-field"><span>Tell everyone</span><select data-wk="announce" data-bool="1"><option value="false" ${w.announce ? '' : 'selected'}>no</option><option value="true" ${w.announce ? 'selected' : ''}>yes (big wins)</option></select></label>
          <label class="pn-field pn-sm-msg"><span>Message (empty = the row and the payout)</span><input type="text" data-wk="message" value="${esc(w.message || '')}" maxlength="200" placeholder="Jackpot, {player}! +{payout}"></label>
          <label class="pn-field pn-field-wide"><span>Commands too (one per line, without /; {player}, {uuid}, {payout})</span><textarea data-wk="commands" rows="1" spellcheck="false" placeholder="give {player} minecraft:diamond 3">${esc((w.commands || []).join('\n'))}</textarea></label>
          <button type="button" class="np-btn small danger pn-sm-winrm" data-smact="winrm" title="Remove this win"><i class="bi bi-trash"></i></button>
        </div>`).join('') || '<p class="pn-hint pn-field-wide">No wins yet: every pull loses.</p>';
      return `<section class="pn-gm-card${smOpen.has(key) ? '' : ' collapsed'}" data-type="${i}">
        <div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <span class="pn-rw-give-icon"><i class="bi bi-dice-5"></i></span>
          <b class="pn-gm-name">${esc(t.title || t.name || 'New type')}</b>${t.title && t.title !== t.name ? `<span class="pn-hint">${esc(t.name)}</span>` : ''}
          <span class="np-chip">${Number(t.cost).toLocaleString()} ${esc(pts)} a pull</span>
          <span class="np-chip ${chance > 100 ? 'danger' : ''}">wins ${+chance.toFixed(2)} %</span>
          <span class="np-chip ${back > 1 ? 'danger' : 'gold'}" title="On average, of every ${esc(pts)} put in">returns ${+(back * 100).toFixed(1)} %</span>
          <span class="np-chip">${used} machine${used === 1 ? '' : 's'}</span>
          <span class="pn-rw-actions"><button type="button" class="np-btn small danger" data-smact="delete" title="Remove the type"><i class="bi bi-trash"></i></button></span>
        </div>
        <div class="pn-rw-grid">
          ${H('bi-tag', 'Name')}
          ${field('Name (one word, for /slots place)', `<input type="text" data-s="name" value="${esc(t.name)}" maxlength="32">`)}
          ${field('Shown name (spaces allowed)', `<input type="text" data-s="title" value="${esc(t.title || '')}" maxlength="48" placeholder="${esc(t.name)}">`)}
          ${H('bi-coin', 'A pull')}
          ${field(`Costs (${esc(pts)})`, `<input type="number" data-s="cost" value="${t.cost}" min="0" step="1">`)}
          ${field('Reels spin (seconds)', `<input type="number" data-s="spinSeconds" value="${t.spinSeconds}" min="1" max="10" step="0.5">`)}
          ${H('bi-trophy', 'Wins')}
          <p class="pn-hint pn-field-wide">Three symbols (item ids) left to right; one filled in means three of it. Any win: ${+chance.toFixed(2)} % of pulls${chance > 100 ? ' <b class="pn-warn">(more than 100 %)</b>' : ''}. On average ${+(back * 100).toFixed(1)} % of what's put in comes back${back > 1 ? ' <b class="pn-warn">(players win points in the long run)</b>' : ''}.</p>
          <div class="pn-field-wide pn-sm-wins">${wins}</div>
          <div class="pn-field-wide"><button type="button" class="np-btn small" data-smact="winadd"><i class="bi bi-plus-lg"></i> Add a win</button></div>
          ${H('bi-x-circle', 'Losing rows')}
          ${field('Extra symbols on losing rows (item ids, comma-separated; the wins\' symbols show up too)', `<input type="text" data-s="fillers" value="${esc((t.fillers || []).join(', '))}" placeholder="minecraft:coal, minecraft:bone">`, true)}
          <div class="pn-field-wide pn-sm-fillers">${(t.fillers || []).map(smPic).join('')}</div>
        </div>
      </section>`;
    }).join('') || '<p class="np-empty">No types yet. Add one, give it wins, save, then place machines in game with <code>/slots place &lt;type&gt;</code>.</p>';
    const typeOpts = (cur) => `<option value="" ${cur ? '' : 'selected'}>(none)</option>` + s.types.map((t) => `<option value="${esc(t.id)}" ${t.id === cur ? 'selected' : ''}>${esc(t.title || t.name)}</option>`).join('');
    $('pn-sm-machines').innerHTML = s.machines.length
      ? `<ul class="pn-gm-heads pn-sm-machines">${s.machines.map((m, mi) => `<li data-machine="${mi}"><span class="np-chip">${esc(m.look)}</span>
          <span>${esc(dimShort(m.base.dim))} · ${Math.round(m.base.x)}, ${Math.round(m.base.y)}, ${Math.round(m.base.z)}</span>
          <select data-mk="type">${typeOpts(m.type)}</select>
          <button type="button" class="np-btn small danger" data-smact="mrm" title="Remove it (its blocks are taken away in game once saved)"><i class="bi bi-x-lg"></i></button></li>`).join('')}</ul>`
      : '<p class="pn-hint">None placed yet: <code>/slots place &lt;type&gt;</code> in game.</p>';
    if (!sm.points.enabled) $('pn-sm-machines').innerHTML += `<p class="pn-hint pn-warn"><i class="bi bi-exclamation-triangle"></i> ${esc(pts)} are off (Rewards → Points): pulls that cost something don't work.</p>`;
    tabPanel('slots').querySelectorAll('#pn-sm-list input, #pn-sm-list select, #pn-sm-list textarea, #pn-sm-list button, #pn-sm-machines select, #pn-sm-machines button, #pn-sm-add, #pn-sm-enabled').forEach((el) => { el.disabled = !edit; });
    $('pn-sm-save').disabled = !edit;
  }

  function smChanged(rerender) {
    sm.dirty = true;
    $('pn-sm-save').disabled = false;
    formMsg('pn-sm-msg', 'Not saved yet.', true);
    if (rerender) renderSlots();
  }

  $('pn-sm-list').addEventListener('input', (e) => {
    const card = e.target.closest('[data-type]');
    if (!card) return;
    const t = sm.settings.types[+card.dataset.type];
    const el = e.target;
    const winEl = el.closest('[data-w]');
    if (winEl) {
      const w = t.wins[+winEl.dataset.w];
      if (el.dataset.ws !== undefined) {
        w.symbols = w.symbols || [];
        w.symbols[+el.dataset.ws] = smId(el.value);
        w.symbols = w.symbols.map((x) => x || '');
      } else if (el.dataset.wk === 'commands') w.commands = el.value.split('\n').map((x) => x.trim()).filter(Boolean);
      else if (el.dataset.bool) w[el.dataset.wk] = el.value === 'true';
      else if (el.type === 'number') w[el.dataset.wk] = Number(el.value) || 0;
      else w[el.dataset.wk] = el.value;
    } else if (el.dataset.s) {
      const k = el.dataset.s;
      if (el.type === 'number') t[k] = Number(el.value) || 0;
      else if (k === 'fillers') t[k] = el.value.split(',').map(smId).filter(Boolean);
      else t[k] = el.value;
    } else return;
    smChanged(false);
  });
  // Odds and chips follow when a field is left.
  $('pn-sm-list').addEventListener('change', (e) => { if (e.target.closest('[data-type]')) renderSlots(); });
  $('pn-sm-list').addEventListener('click', (e) => {
    const head = e.target.closest('.pn-gm-toggle');
    if (head && !e.target.closest('input, button, label, select, a')) {
      const card = head.closest('[data-type]');
      const t = sm.settings.types[+card.dataset.type];
      const key = t.id || 'new' + card.dataset.type;
      if (card.classList.toggle('collapsed')) smOpen.delete(key); else smOpen.add(key);
      smKeepOpen();
      return;
    }
    const b = e.target.closest('[data-smact]');
    if (!b) return;
    const t = sm.settings.types[+b.closest('[data-type]').dataset.type];
    if (b.dataset.smact === 'winadd') {
      t.wins.push({ symbols: ['minecraft:diamond', 'minecraft:diamond', 'minecraft:diamond'], chance: 1, payout: t.cost * 10, commands: [], message: '', announce: false });
      smChanged(true);
    } else if (b.dataset.smact === 'winrm') {
      t.wins.splice(+b.closest('[data-w]').dataset.w, 1);
      smChanged(true);
    } else if (b.dataset.smact === 'delete') {
      const used = sm.settings.machines.filter((m) => m.type === t.id).length;
      if (!confirm(`Remove the type ${t.name}?${used ? ` Its ${used} machine${used === 1 ? '' : 's'} stop working until they get another type.` : ''}`)) return;
      if (t.id) sm.removed.types.push(t.id);
      sm.settings.types = sm.settings.types.filter((x) => x !== t);
      smChanged(true);
    }
  });
  $('pn-sm-machines').addEventListener('input', (e) => {
    const li = e.target.closest('[data-machine]');
    if (!li || e.target.dataset.mk !== 'type') return;
    sm.settings.machines[+li.dataset.machine].type = e.target.value;
    smChanged(false);
  });
  $('pn-sm-machines').addEventListener('click', (e) => {
    const b = e.target.closest('[data-smact="mrm"]');
    if (!b) return;
    const m = sm.settings.machines[+b.closest('[data-machine]').dataset.machine];
    if (!confirm('Remove this machine? Once saved, its blocks are taken away in game.')) return;
    sm.removed.machines.push(m.id);
    sm.settings.machines = sm.settings.machines.filter((x) => x !== m);
    smChanged(true);
  });
  $('pn-sm-enabled').addEventListener('change', (e) => { sm.settings.enabled = e.target.checked; smChanged(false); });
  $('pn-sm-add').addEventListener('click', () => {
    let name = 'slots';
    for (let k = 2; sm.settings.types.some((x) => x.name.toLowerCase() === name); k++) name = 'slots' + k;
    sm.settings.types.push({ id: '', name, title: '', cost: 10, spinSeconds: 2.5, fillers: ['minecraft:coal', 'minecraft:rotten_flesh', 'minecraft:bone'],
      wins: [{ symbols: ['minecraft:diamond', 'minecraft:diamond', 'minecraft:diamond'], chance: 1, payout: 300, commands: [], message: '', announce: true },
        { symbols: ['minecraft:emerald', 'minecraft:emerald', 'minecraft:emerald'], chance: 5, payout: 50, commands: [], message: '', announce: false },
        { symbols: ['minecraft:gold_ingot', 'minecraft:gold_ingot', 'minecraft:gold_ingot'], chance: 15, payout: 15, commands: [], message: '', announce: false }] });
    smOpen.add('new' + (sm.settings.types.length - 1));
    smChanged(true);
  });
  $('pn-sm-save').addEventListener('click', async () => {
    try {
      await api('api/slots', { ...sm.settings, removed: sm.removed });
      sm.dirty = false;
      formMsg('pn-sm-msg', serverRunning ? 'Saved. The server picks it up within a few seconds.' : 'Saved.', true);
      loadSlots(true);
    } catch (err) {
      formMsg('pn-sm-msg', err.message, false);
    }
  });

  // ── Points and reward shops ─────────────────────────────────────────────

  const po = { settings: null, balances: { accounts: [], sold: {} }, live: false, skins: {}, actions: [], pets: [], saved: null, icons: {}, itemIcons: {}, edit: null, dirty: false };
  const poNum = (n) => Number(n || 0).toLocaleString();
  /** Open shops ('s' + id), remembered in the browser; the rest show only their header. */
  const poOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('pn-ps-open') || '[]'); } catch (e) { return []; } })());
  function poSetOpen(shop, open) {
    if (open) poOpen.add('s' + shop.id); else poOpen.delete('s' + shop.id);
    try { localStorage.setItem('pn-ps-open', JSON.stringify([...poOpen])); } catch (e) { /* private window */ }
  }
  /** Opens or closes a shop. */
  function poFold(el, open) {
    poSetOpen(po.settings.shops[+el.dataset.shop], open);
    el.classList.toggle('ps-closed', !open);
  }

  async function loadPoints(force) {
    if (po.dirty && po.settings && !force) { renderPoints(); return; }
    try {
      const d = await api('api/points');
      po.settings = d.settings;
      po.saved = JSON.parse(JSON.stringify(d.settings));
      po.icons = d.icons || {};
      po.itemIcons = d.itemIcons || {};
      po.balances = d.balances || { accounts: [], sold: {} };
      po.live = !!d.live;
      po.skins = d.skins || {};
      po.pointsName = d.settings.name;
      po.actions = rwNamed(d.actions, d.settings.name);
      po.effects = d.effects || [];
      po.pets = d.pets || [];
      try { po.npcs = (await api('api/npcs')).settings.npcs; } catch (e) { po.npcs = []; }
      po.dirty = false;
      renderPoints();
      Dirty.reset('points');
      Dirty.reset('rewardshops');
    } catch (err) {
      formMsg('pn-po-note', err.message, false);
    }
  }

  /** New balances after giving or taking, without touching unsaved settings. */
  async function refreshBalances() {
    try {
      const d = await api('api/points');
      po.balances = d.balances || po.balances;
      po.live = !!d.live;
      renderPointsTab();
    } catch (err) {
      formMsg('pn-po-adjust-msg', err.message, false);
    }
  }

  function renderPoints() {
    renderPointsTab();
    renderShops();
  }

  function renderPointsTab() {
    const s = po.settings;
    const edit = can('settings.server');
    $('pn-po-name').value = s.name;
    $('pn-po-singular').value = s.singular || '';
    $('pn-po-short').value = s.abbreviation || '';
    poExample();
    $('pn-po-enabled').checked = s.enabled;
    ['pn-po-name', 'pn-po-singular', 'pn-po-short', 'pn-po-enabled', 'pn-po-give', 'pn-po-take', 'pn-po-player', 'pn-po-amount', 'pn-po-reason', 'pn-po-save'].forEach((id) => { $(id).disabled = !edit; });
    $('pn-po-live').textContent = po.live ? '' : 'Server off: balances from the world file.';
    const q = $('pn-po-search').value.trim().toLowerCase();
    const rows = (po.balances.accounts || []).filter((a) => !q || (a.name || '').toLowerCase().includes(q));
    $('pn-po-table').innerHTML = `<thead><tr><th>Player</th><th>${esc(s.name)}</th><th>Earned in all</th><th>Last change</th></tr></thead><tbody>${rows.map((a) => {
      const h = (a.history || [])[0];
      const last = h ? `<span class="${h.amount > 0 ? 'pn-po-plus' : 'pn-po-minus'}">${h.amount > 0 ? '+' : ''}${poNum(h.amount)}</span> ${esc(h.why || '')} <small class="pn-hint">${esc(new Date(h.time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))}</small>` : '';
      return `<tr><td>${esc(a.name || a.uuid)}</td><td><b>${poNum(a.balance)}</b></td><td>${poNum(a.earned)}</td><td>${last}</td></tr>`;
    }).join('') || `<tr><td colspan="4" class="np-empty">${q ? 'Nobody matches.' : 'Nobody has any yet.'}</td></tr>`}</tbody>`;
  }

  function renderShops() {
    const edit = can('settings.server');
    const s = po.settings;
    $('pn-ps-list').innerHTML = s.shops.map((shop, si) => {
      const npcs = (po.npcs || []).filter((n) => n.shop === shop.id);
      const row = (label, tip, html) => `<label class="np-form-row"><span>${label}<small class="pn-comment">${tip}</small></span>${html}</label>`;
      const rows = shop.entries.map((e, ei) => poRow(e, ei, edit, shop.entries.length > 1)).join('');
      return `<section class="np-card pn-ps-shop pn-ps-fold${poOpen.has('s' + shop.id) ? '' : ' ps-closed'}" data-shop="${si}">
        <div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <span class="pn-rw-give-icon"><i class="bi bi-shop-window"></i></span>
          <b class="pn-gm-name">${esc(shop.title || shop.name)}</b><span class="np-chip">${shop.entries.length} reward${shop.entries.length === 1 ? '' : 's'}</span><span class="np-chip" title="${esc(npcs.map((n) => n.title || n.name).join(', ') || 'Pick this shop on an NPC (Community → NPCs)')}">${npcs.length ? `${npcs.length} NPC${npcs.length === 1 ? '' : 's'}` : 'no NPC yet'}</span>
          <span class="pn-rw-actions">${edit ? '<button type="button" class="np-btn small" data-sact="delete" title="Delete this shop"><i class="bi bi-trash"></i></button>' : ''}</span>
        </div>
        <div class="np-form-grid">
          ${row('Shop name', 'On top of its menu', `<input type="text" data-s="title" value="${esc(shop.title)}" maxlength="64" placeholder="${esc(shop.name)}" ${edit ? '' : 'disabled'}>`)}
          ${row('Command name', 'One word, for the /points shop commands', `<input type="text" data-s="name" value="${esc(shop.name)}" maxlength="32" ${edit ? '' : 'disabled'}>`)}
          ${row('Greeting', 'A line on top of the menu', `<input type="text" data-s="greeting" value="${esc(shop.greeting)}" maxlength="300" placeholder="Spend your points on something nice!" ${edit ? '' : 'disabled'}>`)}
        </div>
        <div class="np-table-wrap"><table class="np-table pn-cl-table pn-order">${rows ? `<thead><tr><th>Reward</th><th>Gives</th><th>Price</th><th>Per player</th><th>In all</th><th>Bought</th><th></th></tr></thead><tbody>${rows}</tbody>`
          : '<tbody><tr><td class="pn-hint">No rewards yet. Add one below.</td></tr></tbody>'}</table></div>
        <div class="np-form-actions">${edit ? '<button type="button" class="np-btn small" data-sact="addentry"><i class="bi bi-plus-lg"></i> Add reward</button>' : ''}<span class="np-form-msg ok">${po.note && po.note.shop === shop.id ? esc(po.note.text) : ''}</span></div>
        ${edit && po.edit && po.edit.shop === shop.id ? poEditor(shop, po.edit.draft) : ''}
      </section>`;
    }).join('') || '<p class="np-empty">No reward shops yet.</p>';
    $('pn-ps-all').hidden = s.shops.length < 2;
    $('pn-ps-add').disabled = !edit;
    $('pn-ps-save').disabled = !edit;
  }

  const poPic = (src) => (src ? `<img src="${esc(src)}" alt="" width="24" height="24">` : '<span class="pn-ss-noicon"></span>');
  /** A reward in its shop's table. */
  function poRow(e, ei, edit, order) {
    const icon = po.skins[e.id] ? 'info/heads/' + po.skins[e.id] : po.icons[e.id] ? 'info/items/' + po.icons[e.id] : '';
    const gives = [...e.items.map((st) => `${poNum(st.count)} × ${mcHtml(st.item.name)}`),
      ...(e.actions || []).map((a) => esc((po.actions.find((t) => t.id === a.type) || { label: a.type }).label)),
      ...((e.commands || []).length ? [`${e.commands.length} command${e.commands.length === 1 ? '' : 's'}`] : [])];
    return `<tr><td><div class="pn-mk-item">${dragGrip(e.name, edit && order)}${poPic(icon)}<span>${esc(e.name)}<small class="pn-hint">${esc(e.description || '')}</small></span></div></td>
      <td>${gives.join('<br>')}</td><td>${e.price ? esc(poShort(e.price)) : 'free'}</td><td>${e.perPlayer ? poNum(e.perPlayer) : 'no limit'}</td><td>${e.stock ? poNum(e.stock) : 'no limit'}</td><td>${poNum((po.balances.sold || {})[e.id])}</td>
      <td>${edit ? `<button type="button" class="np-btn small" data-sact="entryedit" data-i="${ei}"><i class="bi bi-pencil"></i> Edit</button>
        <button type="button" class="np-btn small" data-sact="entryrm" data-i="${ei}" title="Delete this reward"><i class="bi bi-trash"></i></button>` : ''}</td></tr>`;
  }

  /** The form under the table for a new reward or the one being edited (kept in po.edit.draft while typing). */
  function poEditor(shop, e) {
    const isHead = poIsHead(e.icon);
    const head = isHead && po.edit.head;
    const pic = head ? head : `info/itemicon/${encodeURIComponent(e.icon.trim().toLowerCase() || 'minecraft:chest')}`;
    const row = (label, tip, html) => `<label class="np-form-row"><span>${label}${tip ? `<small class="pn-comment">${tip}</small>` : ''}</span>${html}</label>`;
    const limit = (k, label, tip) => `<div class="np-form-row"><span>${label}<small class="pn-comment">${tip}</small></span><span class="pn-pt-pair"><input type="number" name="${k}" min="1" max="1000000" placeholder="amount" value="${e[k] || 1}" ${e[k] ? '' : 'disabled'}><label class="np-switch"><input type="checkbox" name="${k}Free" ${e[k] ? '' : 'checked'}><span></span></label></span></div>`;
    const items = e.items.length
      ? `<ul class="pn-gm-heads">${e.items.map((st, ii) => `<li><span class="pn-ps-item">${poPic(st.icon ? 'info/items/' + st.icon : '')}<input type="number" class="pn-ps-count" data-ik="${ii}" value="${st.count}" min="1" max="6400"> × ${mcHtml(st.item.name)}</span><button type="button" class="np-btn small" data-sact="itemrm" data-i="${ii}" title="Remove this item"><i class="bi bi-x-lg"></i></button></li>`).join('')}</ul>`
      : `<p class="pn-hint">None. Hold the item in game: <code>/points shop item ${esc(shop.name)} &lt;price&gt; &lt;name&gt;</code> makes a reward with it.</p>`;
    return `<form class="pn-pt-edit" data-ps-edit data-dirty-ignore autocomplete="off" novalidate>
      <h4>${e.id ? 'Edit ' + esc(po.edit.was) : 'Add a reward'}</h4>
      <label class="pn-field"><span>Name</span><input type="text" name="name" maxlength="64" value="${esc(e.name)}" placeholder="Starter kit"></label>
      <label class="pn-field"><span>Description (optional; players see it in the shop)</span><input type="text" name="description" maxlength="300" value="${esc(e.description)}" placeholder="What the player gets"></label>
      <div class="pn-field"><span>Items</span>${items}</div>
      <label class="pn-field"><span>Commands (one per line, without the slash; {player} and {uuid} are the buyer)</span><textarea name="commands" rows="3" spellcheck="false" placeholder="give {player} minecraft:bread 16">${esc((e.commands || []).join('\n'))}</textarea></label>
      <div class="pn-field"><span>Other rewards</span>${(e.actions || []).map((a, ai) => rwActionRow(a, 0, ai, po, 'data-entry-action="1"')).join('')}
        <select data-addentryaction="1"><option value="">+ Also give…</option>${po.actions.map((t) => `<option value="${esc(t.id)}">${esc(t.label)}</option>`).join('')}</select></div>
      <div class="np-form-grid">
        ${row('Price', `In ${esc(po.settings.name.trim())}; 0 makes it free`, `<input type="number" name="price" min="0" max="1000000000" value="${e.price}">`)}
        ${row(`<img class="pn-ss-icon" src="${esc(pic)}" alt="" width="24" height="24">Icon (item id)`, '', `<input type="text" name="icon" value="${esc(e.icon)}" placeholder="minecraft:chest" spellcheck="false">`)}
        <label class="np-form-row pn-ss-head" ${isHead ? '' : 'hidden'}><span>Head texture<small class="pn-comment">Optional: "Value" from minecraft-heads.com or a textures.minecraft.net link</small></span><input type="text" name="iconTexture" value="${esc(e.iconTexture)}" placeholder="eyJ0ZXh0dXJlcyI6…" spellcheck="false"></label>
        ${limit('perPlayer', 'No limit per player', 'Off: each player can buy only this many')}
        ${limit('stock', 'No limit on how many', 'Off: only this many can be bought in all')}
      </div>
      <div class="np-form-actions">
        <button type="submit" class="np-btn primary">${e.id ? '<i class="bi bi-check2"></i> Save reward' : '<i class="bi bi-plus-lg"></i> Add reward'}</button>
        <button type="button" class="np-btn" data-sact="editcancel">Cancel</button>
        <span class="np-form-msg" id="pn-ps-edit-msg"></span>
      </div>
    </form>`;
  }

  const poIsHead = (icon) => /^(minecraft:)?player_head$/.test(icon.trim().toLowerCase());
  /** Opens the form for a reward (null = a new one). */
  function poEditOpen(shop, entry) {
    const draft = entry ? JSON.parse(JSON.stringify(entry))
      : { id: '', name: '', description: '', icon: 'minecraft:chest', iconTexture: '', price: 10, perPlayer: 0, stock: 0, items: [], commands: [], actions: [] };
    draft.items.forEach((st, i) => { st.icon = ((po.itemIcons || {})[draft.id] || [])[i] || ''; });
    // A head texture wins over the item in game, so its icon is a head.
    if (draft.iconTexture && !poIsHead(draft.icon)) draft.icon = 'minecraft:player_head';
    po.edit = { shop: shop.id, draft, was: draft.name, head: po.skins[draft.id] ? 'info/heads/' + po.skins[draft.id] : '' };
    po.note = null;
    renderShops();
    const f = $('pn-ps-list').querySelector('[data-ps-edit]');
    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (!entry) f.elements.name.focus({ preventScroll: true });
  }

  /**
   * Saves one change to the shops right away, like the server shop's listings. It's made to what was last loaded, so
   * unsaved shop names or points settings aren't saved along with it; they stay on the page.
   */
  async function poSaveNow(change, removed) {
    const next = JSON.parse(JSON.stringify(po.saved));
    change(next);
    await api('api/points', { ...next, removed: { shops: [], entries: [], npcs: [], items: [], ...removed } });
    const mine = po.dirty ? po.settings : null;
    await loadPoints(true);
    if (!mine) return;
    for (const k of ['name', 'singular', 'abbreviation', 'enabled']) po.settings[k] = mine[k];
    for (const shop of po.settings.shops) {
      const old = mine.shops.find((x) => x.id === shop.id);
      if (old) for (const k of ['name', 'title', 'greeting']) shop[k] = old[k];
    }
    po.dirty = true;
    renderPoints();
  }

  function poChanged(rerender) {
    po.dirty = true;
    formMsg('pn-po-msg', 'Not saved yet.', true);
    formMsg('pn-ps-msg', 'Not saved yet.', true);
    if (rerender) renderPoints();
  }

  /** "1 ticket · 5 tickets · 5 T" as players will see it. */
  const poOne = (s) => (s.singular || '').trim() || (/s$/i.test(s.name.trim()) && s.name.trim().length > 1 ? s.name.trim().slice(0, -1) : s.name.trim());
  const poShort = (n) => { const s = po.settings; return (s.abbreviation || '').trim() ? `${poNum(n)} ${s.abbreviation.trim()}` : `${poNum(n)} ${n === 1 ? poOne(s) : s.name.trim()}`; };
  function poExample() {
    const s = po.settings;
    $('pn-po-example').textContent = `Players see: 1 ${poOne(s)} · 5 ${s.name.trim()} · prices and the action bar: ${poShort(5)}`;
  }
  $('pn-po-name').addEventListener('input', (e) => { po.settings.name = e.target.value; poExample(); poChanged(false); });
  $('pn-po-singular').addEventListener('input', (e) => { po.settings.singular = e.target.value; poExample(); poChanged(false); });
  $('pn-po-short').addEventListener('input', (e) => { po.settings.abbreviation = e.target.value; poExample(); poChanged(false); });
  $('pn-po-enabled').addEventListener('change', (e) => { po.settings.enabled = e.target.checked; poChanged(false); });
  $('pn-po-search').addEventListener('input', renderPointsTab);

  async function poAdjust(sign) {
    const player = $('pn-po-player').value.trim();
    const amount = Math.floor(Number($('pn-po-amount').value) || 0);
    if (!player || amount <= 0) { formMsg('pn-po-adjust-msg', 'Who, and how many?', false); return; }
    try {
      const res = await api('api/points/adjust', { player, amount: sign * amount, reason: $('pn-po-reason').value.trim() });
      formMsg('pn-po-adjust-msg', `${res.name}: now ${poNum(res.balance)}.`, true);
      refreshBalances();
    } catch (err) {
      formMsg('pn-po-adjust-msg', err.message, false);
    }
  }
  $('pn-po-give').addEventListener('click', () => poAdjust(1));
  $('pn-po-take').addEventListener('click', () => poAdjust(-1));

  $('pn-ps-add').addEventListener('click', async () => {
    const name = (prompt('One-word name for the new shop (used in /points shop … commands):') || '').trim();
    if (!name) return;
    try {
      const before = new Set(po.saved.shops.map((x) => x.id));
      await poSaveNow((s) => s.shops.push({ id: '', name, title: '', texture: '', greeting: '', lookAtPlayers: true, npcs: [], entries: [] }));
      const made = po.settings.shops.find((x) => !before.has(x.id) && x.name === name);
      if (made) { poSetOpen(made, true); renderShops(); }
      formMsg('pn-ps-note', 'Added. Pick it on an NPC so players can open it.', true);
    } catch (err) {
      formMsg('pn-ps-note', err.message, false);
    }
  });

  /** An entry's "other rewards" rows: same fields as in Rewards rules. */
  function poEntryAction(e, entry) {
    const el = e.target.closest('[data-ak]');
    if (!el || !el.closest('[data-entry-action]')) return false;
    const a = entry.actions[+el.dataset.a];
    const k = el.dataset.ak;
    if (e.type === 'click') {
      if (k === 'remove') {
        entry.actions.splice(+el.dataset.a, 1);
        renderShops();
      }
      return true;
    }
    if (k === 'time' || k === 'unit') {
      const row = el.closest('.pn-rw-time');
      const n = Number(row.querySelector('[data-ak="time"]').value) || 0;
      a.seconds = Math.round(n * RW_UNITS.find(([u]) => u === row.querySelector('[data-ak="unit"]').value)[1]);
    } else if (k === 'target') a.target = el.value;
    else a[k] = Number(el.value) || 0;
    return true;
  }

  function poInput(e) {
    const t = e.target;
    const f = t.closest('[data-ps-edit]');
    if (!f) {
      const card = t.closest('[data-shop]');
      if (!card || !t.dataset.s) return;
      const shop = po.settings.shops[+card.dataset.shop];
      shop[t.dataset.s] = t.value;
      card.querySelector('.pn-gm-name').textContent = shop.title || shop.name;
      poChanged(false);
      return;
    }
    const d = po.edit.draft;
    if (t.dataset.addentryaction !== undefined) {
      if (e.type !== 'change' || !t.value) return;
      d.actions.push({ type: t.value, amount: 0, level: 0, seconds: 0, target: t.value === 'pet' ? (po.pets[0] || '') : '', ...(RW_DEFAULT[t.value] || {}) });
      renderShops();
      return;
    }
    if (poEntryAction(e, d)) return;
    if (t.dataset.ik !== undefined) {
      d.items[+t.dataset.ik].count = Math.max(1, Math.floor(Number(t.value) || 1));
      return;
    }
    const k = t.name;
    if (k === 'perPlayerFree' || k === 'stockFree') {
      const n = f.elements[k.slice(0, -4)];
      n.disabled = t.checked;
      d[n.name] = t.checked ? 0 : Math.max(1, Math.floor(Number(n.value) || 1));
    } else if (k === 'commands') d.commands = t.value.split('\n').map((x) => x.trim()).filter(Boolean);
    else if (k === 'price') d.price = Math.floor(Number(t.value) || 0);
    else if (t.type === 'number') d[k] = Math.max(1, Math.floor(Number(t.value) || 1));
    else if (k) d[k] = t.value;
    if (k === 'icon') f.querySelector('.pn-ss-head').hidden = !poIsHead(d.icon);
    if (e.type === 'change' && (k === 'icon' || k === 'iconTexture')) poIconCheck(f);
  }

  /** Shows the picture of the icon just typed; a head texture is checked first. */
  async function poIconCheck(f) {
    const edit = po.edit;
    const d = edit.draft;
    const img = f.querySelector('.pn-ss-icon');
    const show = (src) => { img.style.visibility = ''; img.src = src; };
    if (!poIsHead(d.icon) || !d.iconTexture.trim()) {
      edit.head = '';
      show('info/itemicon/' + encodeURIComponent(d.icon.trim().toLowerCase() || 'minecraft:chest'));
      return;
    }
    try {
      const res = await api('api/pets/texture', { texture: d.iconTexture.trim() });
      d.iconTexture = res.texture;
      edit.head = 'api/pets/head/' + res.head;
      if (po.edit !== edit || !f.isConnected) return;
      f.elements.iconTexture.value = res.texture;
      show(edit.head);
      formMsg('pn-ps-edit-msg', '', true);
    } catch (err) {
      if (po.edit === edit && f.isConnected) formMsg('pn-ps-edit-msg', err.message, false);
    }
  }

  $('pn-ps-list').addEventListener('input', (e) => { if (e.target.dataset.addentryaction === undefined) poInput(e); });
  $('pn-ps-list').addEventListener('change', (e) => { if (e.target.closest('[data-ps-edit]')) poInput(e); });
  // An item without a picture (or a typo) leaves no broken image.
  $('pn-ps-list').addEventListener('error', (e) => { if (e.target.tagName === 'IMG') e.target.style.visibility = 'hidden'; }, true);
  $('pn-ps-list').addEventListener('submit', async (e) => {
    e.preventDefault();
    const { shop: shopId, draft } = po.edit;
    const button = e.target.querySelector('[type="submit"]');
    const d = { ...draft, name: draft.name.trim(), description: draft.description.trim(), icon: draft.icon.trim() || 'minecraft:chest',
      iconTexture: poIsHead(draft.icon) ? draft.iconTexture.trim() : '', items: draft.items.map(({ icon, ...st }) => st) };
    if (!d.name) return formMsg('pn-ps-edit-msg', 'Give it a name.', false);
    const before = po.saved.shops.find((x) => x.id === shopId)?.entries.find((x) => x.id === d.id);
    const gone = (before ? before.items : []).filter((st) => !d.items.some((x) => x.item.stack === st.item.stack)).map((st) => `${shopId}|${d.id}|${st.item.stack}`);
    button.disabled = true;
    try {
      await poSaveNow((s) => {
        const shop = s.shops.find((x) => x.id === shopId);
        if (!shop) throw new Error('This shop is gone.');
        const i = d.id ? shop.entries.findIndex((x) => x.id === d.id) : -1;
        if (i < 0) shop.entries.push(d); else shop.entries[i] = d;
      }, { items: gone });
      po.edit = null;
      po.note = { shop: shopId, text: d.id ? 'Saved.' : 'Added.' };
      renderShops();
    } catch (err) {
      button.disabled = false;
      formMsg('pn-ps-edit-msg', err.message, false);
    }
  });
  $('pn-ps-list').addEventListener('click', async (e) => {
    const card = e.target.closest('[data-shop]');
    if (!card) return;
    const shop = po.settings.shops[+card.dataset.shop];
    const head = e.target.closest('.pn-gm-toggle');
    if (head && !e.target.closest('button')) { poFold(card, card.classList.contains('ps-closed')); return; }
    if (e.target.closest('[data-ak]') && po.edit && poEntryAction(e, po.edit.draft)) return;
    const b = e.target.closest('[data-sact]');
    if (!b) return;
    const act = b.dataset.sact;
    const entry = shop.entries[+b.dataset.i];
    if (act === 'addentry') return poEditOpen(shop, null);
    if (act === 'entryedit') return poEditOpen(shop, entry);
    if (act === 'editcancel') { po.edit = null; renderShops(); return; }
    if (act === 'itemrm') { po.edit.draft.items.splice(+b.dataset.i, 1); renderShops(); return; }
    try {
      if (act === 'delete') {
        if (!confirm(`Delete the shop ${shop.title || shop.name} with its rewards? NPCs that open it stay, without a shop. What players bought stays theirs.`)) return;
        await poSaveNow((s) => { s.shops = s.shops.filter((x) => x.id !== shop.id); }, { shops: [shop.id] });
        if (po.edit && po.edit.shop === shop.id) po.edit = null;
        formMsg('pn-ps-note', 'Deleted.', true);
      } else if (act === 'entryrm') {
        if (!confirm(`Delete ${entry.name} from ${shop.title || shop.name}? Players who bought it keep what they got.`)) return;
        await poSaveNow((s) => { const x = s.shops.find((y) => y.id === shop.id); x.entries = x.entries.filter((y) => y.id !== entry.id); }, { entries: [`${shop.id}|${entry.id}`] });
        if (po.edit && po.edit.draft.id === entry.id) po.edit = null;
        po.note = { shop: shop.id, text: 'Deleted.' };
        renderShops();
      }
    } catch (err) {
      formMsg('pn-ps-note', err.message, false);
    }
  });

  orderRows($('pn-ps-list'), async (order, table) => {
    const shop = po.settings.shops[+table.closest('[data-shop]').dataset.shop];
    const ids = reordered(shop.entries, order).map((x) => x.id);
    try {
      await poSaveNow((s) => { s.shops.find((x) => x.id === shop.id).entries.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)); });
      po.note = { shop: shop.id, text: 'Order saved.' };
    } catch (err) {
      formMsg('pn-ps-note', err.message, false);
    }
    renderShops();
  });

  $('pn-ps-all').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ps-all]');
    if (b) $('pn-ps-list').querySelectorAll('[data-shop]').forEach((el) => poFold(el, b.dataset.psAll === 'open'));
  });

  async function poSave(msgId) {
    if (!po.settings) return;
    try {
      await api('api/points', { ...po.settings, removed: { shops: [], entries: [], npcs: [], items: [] } });
      po.dirty = false;
      formMsg(msgId, serverRunning ? 'Saved. The server picks it up within a few seconds.' : 'Saved.', true);
      await loadPoints(true);
    } catch (err) {
      formMsg(msgId, err.message, false);
    }
  }
  $('pn-po-save').addEventListener('click', () => poSave('pn-po-msg'));
  $('pn-ps-save').addEventListener('click', () => poSave('pn-ps-msg'));

  // ── Dungeons ───────────────────────────────────────────────────────────

  /** Dungeon and rogue run cards that are open (by id); closed ones show only their header. */
  const dgOpen = new Set();
  /** Room cards that are open (by id). */
  const rmOpen = new Set();
  const dg = { settings: null, runs: [], scores: {}, dirty: false, removed: { dungeons: [], rooms: [], pads: [], waiting: [], rogueWaiting: [] } };
  /** Dungeons and rogue runs each have their own rooms, groups, pads and waiting areas, listed on their own tab. */
  const DG_KINDS = [{ rogue: false, groups: 'pn-dg-groups', rooms: 'pn-dg-rooms', pads: 'pn-dg-pads', runs: 'pn-dg-runs', cmd: '/dungeon', what: 'dungeon' },
    { rogue: true, groups: 'pn-rg-groups', rooms: 'pn-rg-rooms', pads: 'pn-rg-pads', runs: 'pn-rg-runs', cmd: '/rogue', what: 'rogue run' }];
  const dgIsRogue = (d) => d && d.mode === 'rogue';
  const DG_TABS = ['dungeons', 'rogue'];
  const DG_SAVES = [['pn-dg-save', 'pn-dg-msg'], ['pn-rg-save', 'pn-rg-msg']];
  const dgNote = (text, ok) => formMsg('pn-dg-note', text, ok);

  async function loadDungeons() {
    try {
      const d = await api('api/dungeons');
      dg.runs = d.runs || [];
      dg.scores = d.scores || {};
      dg.weekly = d.weekly || null;
      const fresh = !dg.dirty || !dg.settings;
      if (fresh) {
        dg.settings = d.settings;
        dg.removed = { dungeons: [], rooms: [], pads: [], waiting: [], rogueWaiting: [] };
        dg.dirty = false;
      }
      renderDungeons();
      if (fresh) DG_TABS.forEach((t) => Dirty.reset(t));
    } catch (err) {
      dgNote(err.message, false);
    }
  }

  function renderDungeons() {
    const edit = can('settings.server');
    const s = dg.settings;
    $('pn-dg-enabled').checked = s.enabled;
    $('pn-rg-enabled').checked = s.rogueEnabled !== false;
    $('pn-dg-slots').value = s.maxSlots;
    $('pn-dg-party').value = s.maxParty;
    $('pn-dg-pieces').value = s.piecesPerTick;
    ['pn-dg-enabled', 'pn-rg-enabled', 'pn-dg-slots', 'pn-dg-party', 'pn-dg-pieces', 'pn-dg-rogue-name', 'pn-dg-rogue-add'].forEach((id) => { $(id).disabled = !edit; });
    DG_SAVES.forEach(([b]) => { $(b).disabled = !edit; });

    DG_KINDS.forEach((k) => {
      const runs = dg.runs.filter((r) => dgIsRogue(s.dungeons.find((d) => d.name === r.dungeon)) === k.rogue);
      $(k.runs).innerHTML = runs.length ? `<ul class="pn-dg-runs">${runs.map((r) => `<li>
        <b>${esc(r.dungeon)}</b><span class="np-chip">${esc(r.state)}</span><span class="np-chip">slot ${r.slot}</span>${r.depth != null ? `<span class="np-chip">room ${r.depth}</span>` : ''}
        <span class="pn-dg-who">${r.players.map((p) => `<span class="${p.out ? 'out' : ''}">${esc(p.name)}${p.out ? ' (out)' : p.lives ? ` ❤${p.lives}` : ''}</span>`).join('') || '<em>nobody (tried from the console)</em>'}</span>
        <span class="pn-dg-time">${gmClock(r.millis)}</span>
        <button type="button" class="np-btn small danger" data-dgclose="${r.slot}" ${edit ? '' : 'disabled'}><i class="bi bi-x-lg"></i> Close</button></li>`).join('')}</ul>`
        : `<p class="pn-hint">No ${k.what}s going right now.</p>`;
    });

    const opt = (v, cur, label) => `<option value="${v}" ${String(cur) === String(v) ? 'selected' : ''}>${label}</option>`;
    const dgCard = (d, i) => {
      const field = (label, html, wide) => `<label class="pn-field${wide ? ' pn-field-wide' : ''}"><span>${label}</span>${html}</label>`;
      const num = (k, min, max) => `<input type="number" data-d="${k}" value="${d[k]}" min="${min}" max="${max}">`;
      const text = (k, hint) => `<input type="text" data-d="${k}" value="${esc(d[k] || '')}" placeholder="${esc(hint)}">`;
      const lines = (k) => `<textarea data-d="${k}" data-lines="1" rows="2" spellcheck="false" placeholder="one per line, without /">${esc((d[k] || []).join('\n'))}</textarea>`;
      const counts = {};
      (d.markers || []).forEach((m) => { counts[m.type] = (counts[m.type] || 0) + 1; });
      const markers = Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ') || 'no markers';
      const rogue = d.mode === 'rogue';
      const warn = rogue ? dgRogueWarn(d)
        : !d.pieces ? 'Not saved yet: <code>/dungeon save ' + esc(d.name) + '</code>'
        : !counts.start ? 'Needs a <code>start</code> marker before players can get it.'
        : d.clearOn === 'exit' && !counts.exit ? 'No <code>exit</code> marker: it can\'t be cleared.'
        : d.clearOn === 'boss' && !counts.boss ? 'No <code>boss</code> marker: it can\'t be cleared.' : '';
      const best = dg.scores[d.id] || {};
      const board = [1, 2, 3, 4].filter((n) => best[n]).map((n) => `<li><b>${n === 1 ? 'Solo' : n + ' players'}</b><span>${rogue ? `${best[n].depth} rooms · ` : ''}${gmClock(best[n].millis)}</span><small>${esc((best[n].names || []).join(', '))} · ${best[n].clears} clear${best[n].clears === 1 ? '' : 's'}</small></li>`).join('');
      const H = (icon, title) => `<h4 class="pn-ps-sub pn-field-wide"><i class="bi ${icon}"></i> ${title}</h4>`;
      const top = Math.max(0, ...Object.values(best).map((b) => (rogue ? b.depth : 0) || 0));
      return `<section class="pn-gm-card ${d.enabled ? '' : 'off'}${dgOpen.has(d.id) || dgOpen.has(d.name) ? '' : ' collapsed'}" data-dungeon="${i}">
        <div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <label class="np-switch" title="In its pool or not"><input type="checkbox" data-d="enabled" ${d.enabled ? 'checked' : ''}><span></span></label>
          <span class="pn-rw-give-icon"><i class="bi ${rogue ? 'bi-shuffle' : 'bi-door-closed'}"></i></span>
          <b class="pn-gm-name">${esc(d.name)}</b><span class="np-chip">${esc(d.pool)}</span>${rogue ? '<span class="np-chip">rogue run</span>' : ''}
          ${d.pieces ? `<span class="np-chip">${d.sizeX} × ${d.sizeY} × ${d.sizeZ}</span>` : ''}<span class="np-chip">${d.minParty === d.maxParty ? d.minParty : d.minParty + '–' + d.maxParty} player${d.maxParty === 1 ? '' : 's'}</span>${rogue && top ? `<span class="np-chip gold">best: ${top} rooms</span>` : ''}${warn ? '<span class="np-chip pn-dg-warnchip" title="See the note in the card"><i class="bi bi-exclamation-triangle"></i></span>' : ''}
          <span class="pn-rw-actions">${d.from ? `<button type="button" class="np-btn small" data-dgresave="dungeon" data-name="${esc(d.name)}" title="Copy the build in the world again (after changes to it)"><i class="bi bi-arrow-repeat"></i> Save again from the build</button>` : ''}<button type="button" class="np-btn small danger" data-dgdel="${i}" title="Remove the dungeon and its saved blocks"><i class="bi bi-trash"></i></button></span>
        </div>
        <p class="pn-hint">${rogue ? '<i class="bi bi-shuffle"></i> Room after room from the groups below; one life each.' : `<i class="bi bi-pin-map"></i> ${esc(markers)}`}${d.savedAt ? ` · saved ${esc(new Date(d.savedAt).toLocaleString())}${d.savedBy ? ' by ' + esc(d.savedBy) : ''}` : ''}${warn ? ` · <span class="pn-dg-warn">${warn}</span>` : ''}</p>
        <div class="pn-gm-body"><div class="pn-rw-grid">
          ${H('bi-people', 'Players')}
          ${field('Pool (pads of this pool start it)', text('pool', 'default'))}
          ${field('Players, at least', num('minParty', 1, 4))}
          ${field('Players, at most', num('maxParty', 1, 4))}
          ${field('Time limit (minutes, 0 = none)', num('timeLimit', 0, 600))}
          ${rogue ? '' : field('Lives (deaths before out)', num('lives', 0, 99))}
          ${rogue ? '' : field('Out players', `<select data-d="outSpectate">${opt(true, d.outSpectate, 'watch their party')}${opt(false, d.outSpectate, 'go back at once')}</select>`)}
          ${rogue ? '' : field('Cleared by', `<select data-d="clearOn">${opt('exit', d.clearOn, 'reaching an exit')}${opt('boss', d.clearOn, 'beating every boss')}</select>`)}
          ${field('Peaceful and neutral mobs', `<select data-d="peacefulFight">${opt(true, d.peacefulFight !== false, 'attack players too')}${opt(false, d.peacefulFight !== false, 'stay as they are')}</select>`)}
          ${rogue ? dgRogueFields(d, field, num, lines, H) : `${H('bi-bounding-box', 'Random rooms')}
          ${field('Rooms inside rooms, levels', num('roomDepth', 1, 8))}
          ${field('Rooms per copy, at most', num('maxRooms', 1, 200))}
          ${dgSpots(d, i)}`}
          ${H('bi-backpack', 'Gear')}
          ${field('Gear', `<select data-d="gear">${opt('kit', d.gear, 'their things put aside, kit given')}${opt('own', d.gear, 'they bring their own')}</select>`)}
          ${d.gear === 'kit' ? field('Items found inside', `<select data-d="removePickups">${opt(true, d.removePickups, 'vanish afterwards')}${opt(false, d.removePickups, 'go to their inbox')}</select>`) : ''}
          ${d.gear === 'kit' ? field('Kit', `<span class="pn-dg-kit">${(d.kit || []).length ? `${d.kit.length} stack${d.kit.length === 1 ? '' : 's'}${(d.moreKits || []).length ? ` +${d.moreKits.length} more kit${d.moreKits.length === 1 ? '' : 's'} (a random one each)` : ''} <button type="button" class="np-btn small" data-dgkit="${i}">Clear</button>` : 'none'} <small>in game: <code>/dungeon kit ${esc(d.name)}</code>, more: <code>… add</code></small></span>`, true) : ''}
          <p class="pn-hint pn-field-wide">Items that must stay inside (a key, a pickaxe from a chest): give them <code>custom_data={ncc_game_only:1b}</code>; they vanish when the player leaves.</p>
          ${H('bi-chat-dots', 'Messages and commands')}
          ${field('On entering', text('enterMessage', rogue ? '▶ {dungeon}: clear room after room…' : '▶ {dungeon}: find the way out!'), true)}
          ${field('Boss bar while it\'s prepared', text('prepareMessage', 'Preparing your dungeon…'), true)}
          ${field(rogue ? 'When won' : 'When cleared', text('clearedMessage', rogue ? '■ {dungeon} won: {depth} rooms cleared in {time}!' : '■ {dungeon} cleared in {time}!'), true)}
          ${field(rogue ? 'When the run is over' : 'When failed', text('failedMessage', rogue ? '■ {dungeon}: the run is over after {depth} rooms ({time}).' : '■ {dungeon}: the run is over.'), true)}
          ${field('Commands on entering ({player}, {party}, {dungeon})', lines('enterCommands'), true)}
          ${field('Commands at the end or on leaving ({time}, {deaths}' + (rogue ? ', {depth}' : '') + ')', lines('exitCommands'), true)}
        </div><div class="pn-gm-board"><b><i class="bi bi-trophy"></i> ${rogue ? 'Deepest runs' : 'Best clears'}</b>${board ? `<ol class="pn-gm-top">${board}</ol>` : '<p class="pn-hint">Not cleared yet.</p>'}
          ${gmWeekly((rogue ? 'rogue:' : 'dungeon:') + d.id, (v, t) => (rogue ? `${v} rooms · ${gmClock(t.tie)}` : gmClock(v)), dg.weekly)}</div></div>
      </section>`;
    };
    $('pn-dg-list').innerHTML = s.dungeons.map((d, i) => (d.mode === 'rogue' ? '' : dgCard(d, i))).join('')
      || '<section class="np-card"><p class="np-empty">No dungeons yet. Build one, then <code>/dungeon create MyDungeon</code> at a corner in game.</p></section>';
    $('pn-rg-list').innerHTML = s.dungeons.map((d, i) => (d.mode === 'rogue' ? dgCard(d, i) : '')).join('')
      || '<section class="np-card"><p class="np-empty">No rogue runs yet: give one a name above and press New rogue run.</p></section>';
    renderRogue(edit);

    renderRooms(edit);

    DG_KINDS.forEach((k) => {
      const pads = s.pads.map((p, i) => ({ p, i })).filter((x) => !!x.p.rogue === k.rogue);
      $(k.pads).innerHTML = pads.length ? `<ul class="pn-dg-runs">${pads.map(({ p, i }) => `<li><span class="np-chip">${esc(p.pool)}</span>
        <span>${esc(dimShort(p.pos.dim))} · ${Math.round(p.pos.x)}, ${Math.round(p.pos.y)}, ${Math.round(p.pos.z)}</span>
        ${s.dungeons.some((d) => dgIsRogue(d) === k.rogue && d.pool === p.pool && d.enabled) ? '' : `<span class="pn-dg-warn">no ${k.what} in this pool</span>`}
        <button type="button" class="np-btn small danger" data-dgpad="${i}" ${edit ? '' : 'disabled'}><i class="bi bi-trash"></i></button></li>`).join('')}</ul>`
        : `<p class="pn-hint">No pads yet: stand where players should start and type <code>${k.cmd} pad add &lt;pool&gt;</code>.</p>`;
      // Waiting areas: where parties queue when every copy is in use (set in game, per pool).
      const areas = Object.entries((k.rogue ? s.rogueWaiting : s.waiting) || {});
      $(k.pads).innerHTML += `<p class="pn-hint pn-dg-wait-head"><i class="bi bi-hourglass-split"></i> Waiting areas (optional): when every copy is in use, a party on the pad queues there and starts as soon as one is free. Without one, they try again later. Set one with <code>${k.cmd} pad wait &lt;pool&gt; [radius]</code> (radius ${Number(s.waitRadius || 8)}).</p>`
        + (areas.length ? `<ul class="pn-dg-runs">${areas.map(([pool, a]) => `<li><span class="np-chip">${esc(pool)}</span><span>${esc(dimShort(a.dim))} · ${Math.round(a.x)}, ${Math.round(a.y)}, ${Math.round(a.z)}</span>
        <button type="button" class="np-btn small danger" data-dgwait="${esc(pool)}" ${edit ? '' : 'disabled'} title="No waiting area for this pool"><i class="bi bi-trash"></i></button></li>`).join('')}</ul>` : '');
    });
    ['pn-dg-list', 'pn-rg-list'].forEach((id) => $(id).querySelectorAll('input, select, textarea, button').forEach((el) => { el.disabled = !edit; }));
  }

  /** Rooms a rogue group has (on and saved, with a start marker). */
  /** A rogue group list as written ("easy, hard" → ['easy', 'hard']). */
  const dgGroups = (text) => String(text || '').split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);

  /** Rogue rooms (on, saved, with a start marker) in a group or any group of a list. */
  function dgGroupRooms(g) {
    const names = dgGroups(g);
    if (!names.length) return 0;
    return (dg.settings.rooms || []).filter((r) => r.rogue && r.enabled && r.savedAt && r.groups.some((x) => names.includes(x)) && (r.markers || []).some((m) => m.type === 'start')).length;
  }

  function dgRogueWarn(d) {
    const fight = (d.roomGroups || {}).fight;
    if (!dgGroupRooms(d.startGroup) && !dgGroupRooms(fight)) return fight ? `No room in the group <code>${esc(fight)}</code> yet (saved, with a <code>start</code> marker): players can't start it.` : 'Set a group for fight rooms.';
    if (!(d.mobs || []).length) return 'No mobs listed: rooms only have the mobs their own <code>mob:</code> markers name.';
    return '';
  }

  /** A rogue run's own settings: room groups per type, how often each comes, mobs, bosses and scaling. */
  function dgRogueFields(d, field, num, lines, H) {
    const rg = d.roomGroups || {};
    const tw = d.typeWeights || {};
    const types = [['fight', '⚔ Fight', 'mobs, then a room reward'], ['elite', '☠ Elite', 'tougher mobs, more coins'], ['boss', '♛ Boss', 'a boss (every … rooms below)'],
      ['treasure', '✦ Treasure', 'a free boon'], ['shop', '🛒 Shop', 'spend run coins'], ['rest', '❤ Rest', 'heal up']];
    const rooms = (g) => (g ? dgGroupRooms(g) : 0);
    const rows = types.map(([t, label, what]) => `<tr><td><b>${label}</b><small>${what}</small></td>
        <td><input type="text" data-rg="${t}" value="${esc(String(rg[t] || '').split(',').join(', '))}" placeholder="${esc(d.name.toLowerCase() + '_' + t)}" spellcheck="false"></td>
        <td class="${rg[t] && !rooms(rg[t]) ? 'pn-dg-warn' : ''}">${rg[t] ? rooms(rg[t]) : '–'}</td>
        <td>${t === 'boss' ? '<small>every … rooms</small>' : `<input type="number" data-tw="${t}" min="0" max="100" value="${tw[t] ?? 0}">`}</td></tr>`).join('');
    return `${H('bi-shuffle', 'Rooms')}
      <p class="pn-hint pn-field-wide">Rooms are rogue rooms saved into a group (<code>/rogue room save &lt;room&gt; &lt;group&gt;</code>, listed under Rogue Runs rooms below) with markers <code>start</code>, <code>door</code>, <code>spawn</code> (and <code>shop</code> in shop rooms). A type only comes up when its group has rooms. A type can draw from several groups (<code>crypt_easy, crypt_hard</code>): each room uses the groups whose room range covers it (set the range on the group under Rogue Runs room groups: from room … to room …), so rooms can change as the run goes deeper.</p>
      ${field('First room (optional, a safe start), group <small>(' + rooms(d.startGroup) + ' rooms)</small>', `<input type="text" data-d="startGroup" value="${esc(String(d.startGroup || '').split(',').join(', '))}" placeholder="${esc(d.name.toLowerCase())}_start" spellcheck="false">`)}
      ${field('Boss room every … rooms (0 = never)', num('bossEvery', 0, 100))}
      ${field('Rooms to win (0 = endless)', num('maxDepth', 0, 999))}
      <div class="pn-field pn-field-wide"><table class="pn-rg-types"><thead><tr><th>Room type</th><th>Group (or several: <code>easy, hard</code>)</th><th>Rooms</th><th>How often</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${field('Boons', `<select data-d="rogueBoons"><option value="true" ${d.rogueBoons !== false ? 'selected' : ''}>after rooms and in shops</option><option value="false" ${d.rogueBoons === false ? 'selected' : ''}>none in this run</option></select>`)}
      ${H('bi-bug', 'Mobs and how hard it gets')}
      ${field('Mobs at spawn markers (one per line: <code>zombie</code>, <code>skeleton x2</code>, <code>npc:…</code>; <code>w5</code> = five times as often)', lines('mobs'), true)}
      ${field('Bosses for boss rooms (one at random: <code>ncc:…</code>, <code>katters:…</code>, any mob; <code>w5</code> = five times as often)', lines('bosses'), true)}
      ${field('Mobs in the first room', num('firstMobs', 0, 40))}
      ${field('More mobs per room', num('perRoom', 0, 20))}
      ${field('% more mobs per extra player', num('perPlayer', 0, 200))}
      ${field('% more health and damage per room', num('toughness', 0, 200))}
      ${field('Elite rooms: % more on top', num('eliteToughness', 0, 500))}`;
  }


  /** Rest room and unlock menu fields (data-rgk: key in the rogue settings, data-rgt: num, bool, text or lines). */
  function rgField(el, g) {
    const k = el.dataset.rgk;
    const t = el.dataset.rgt;
    if (g) {
      const v = g[k];
      el.value = t === 'lines' ? (v || []).join('\n') : t === 'bool' ? String(v !== false) : (v ?? '');
      return;
    }
    const v = el.value;
    dg.settings.rogue[k] = t === 'num' ? (Number(v) || 0) : t === 'bool' ? v === 'true' : t === 'lines' ? v.split('\n').map((x) => x.trim()).filter(Boolean) : v;
  }
  document.querySelectorAll('[data-rgk]').forEach((el) => el.addEventListener('input', () => { rgField(el); dgChanged(false); }));

  const RG_GLOBAL = { 'pn-rg-coins': 'coinsPerKill', 'pn-rg-elite': 'eliteCoins', 'pn-rg-boss': 'bossCoins', 'pn-rg-growth': 'priceGrowth', 'pn-rg-rest': 'restHeal', 'pn-rg-choices': 'choices', 'pn-rg-seconds': 'pickSeconds' };
  const RG_BOON_KINDS = [['attribute', 'Attribute'], ['effect', 'Effect'], ['item', 'Item'], ['heal', 'Heal'], ['command', 'Command']];
  const RG_UNLOCK_KINDS = [['coins', 'Coins at the start'], ['boon', 'A boon at the start'], ['reroll', 'Boon rerolls'], ['choice', 'One more boon to choose from']];

  /** Boon and unlock cards that are open ("b:2", "u:0"). */
  const rgOpen = new Set();
  /** A boon in a few words, like the game says it ("+4 max health", "regeneration"). */
  function rgDescribe(b) {
    if (b.description) return b.description;
    const what = String(b.target || '').replace(/^minecraft:/, '').replace(/_/g, ' ');
    if (b.kind === 'attribute') return (b.op === 'percent' ? `+${Math.round(b.amount * 100)} %` : `${b.amount >= 0 ? '+' : ''}${b.amount}`) + ' ' + what;
    if (b.kind === 'effect') return what + ' (stronger each time)';
    if (b.kind === 'item') return `${b.amount} × ${what}`;
    if (b.kind === 'heal') return `heals ${b.amount / 2} hearts`;
    return 'a command';
  }

  /** Rogue runs' shared settings: coins, boons, the shop and the unlocks. */
  function renderRogue(edit) {
    const g = dg.settings.rogue || (dg.settings.rogue = { boons: [], shop: [], unlocks: [] });
    Object.entries(RG_GLOBAL).forEach(([id, k]) => { $(id).value = g[k]; $(id).disabled = !edit; });
    document.querySelectorAll('[data-rgk]').forEach((el) => { rgField(el, g); el.disabled = !edit; });
    const sel = (attrs, opts, cur) => `<select ${attrs}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    const boonOpts = (g.boons || []).map((b) => [b.id, b.name || b.id]);
    const f = (label, html, wide) => `<label class="pn-field${wide ? ' pn-field-wide' : ''}"><span>${label}</span>${html}</label>`;
    $('pn-rg-boons').innerHTML = (g.boons || []).map((b, i) => {
      const a = (k) => `data-bi="${i}" data-bk="${k}"`;
      const targetLabel = { attribute: 'Attribute', effect: 'Effect', item: 'Item', command: 'Command ({player})', heal: '' }[b.kind];
      const amountLabel = { attribute: 'Amount per boon', item: 'How many', heal: 'Health points', effect: '', command: '' }[b.kind];
      return `<section class="pn-gm-card ${b.enabled ? '' : 'off'}${rgOpen.has('b:' + i) ? '' : ' collapsed'}" data-rgcard="b:${i}"><div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <label class="np-switch" title="Offered or not"><input type="checkbox" ${a('enabled')} ${b.enabled ? 'checked' : ''}><span></span></label>
          <span class="pn-rw-give-icon"><i class="bi bi-stars"></i></span><b class="pn-gm-name">${esc(b.name || b.id)}</b><span class="pn-hint">${esc(rgDescribe(b))}</span>${b.weight ? '' : '<span class="np-chip">shop only</span>'}
          <span class="pn-rw-actions"><button type="button" class="np-btn small danger" data-rgdel="${i}" title="Remove"><i class="bi bi-trash"></i></button></span></div>
        <div class="pn-rw-grid">
          ${f('Name', `<input type="text" ${a('name')} value="${esc(b.name)}" maxlength="40">`)}
          ${f('What it does', sel(a('kind'), RG_BOON_KINDS, b.kind))}
          ${targetLabel ? f(targetLabel, `<input type="text" ${a('target')} value="${esc(b.target)}" spellcheck="false">`, b.kind === 'command' || b.kind === 'item') : ''}
          ${amountLabel ? f(amountLabel, `<input type="number" step="any" ${a('amount')} value="${b.amount}">`) : ''}
          ${b.kind === 'attribute' ? f('How', sel(a('op'), [['add', 'add (flat)'], ['percent', 'percent (0.1 = +10 %)']], b.op)) : ''}
          ${f('At most per run (0 = no limit)', `<input type="number" min="0" max="99" ${a('maxStacks')} value="${b.maxStacks}">`)}
          ${f('How often offered (weight, 0 = shop only)', `<input type="number" min="0" max="100" ${a('weight')} value="${b.weight}">`)}
          ${f('Icon item', `<input type="text" ${a('icon')} value="${esc(b.icon)}" spellcheck="false">`)}
          ${f('Text in menus (empty = made from the above)', `<input type="text" ${a('description')} value="${esc(b.description)}" maxlength="100">`, true)}
        </div></section>`;
    }).join('') || '<p class="pn-hint">No boons: nothing to choose after rooms, nothing in shops.</p>';
    const RW_KINDS = [['boon', 'Boon (each picks one)'], ['coins', 'Run coins'], ['health', 'Max health'], ['armor', 'Armor']];
    const RW_AMOUNT = { coins: 'coins', health: 'health points (2 = a heart)', armor: 'armor points' };
    const rwTotal = (g.rewards || []).filter((x) => x.enabled).reduce((n, x) => n + x.weight, 0);
    $('pn-rg-rewards').innerHTML = (g.rewards || []).length ? `<ul class="pn-dg-runs">${g.rewards.map((x, i) => {
      const a = (k) => `data-ri="${i}" data-rk="${k}"`;
      return `<li>
        <label class="np-switch" title="On or off"><input type="checkbox" ${a('enabled')} ${x.enabled ? 'checked' : ''}><span></span></label>
        ${sel(a('kind'), RW_KINDS, x.kind)}
        <label class="pn-dg-inline">weight <input type="number" min="0" max="100" ${a('weight')} value="${x.weight}"></label>
        ${x.kind === 'boon' ? '' : `<label class="pn-dg-inline">${RW_AMOUNT[x.kind] || 'amount'} <input type="number" min="0" ${a('amount')} value="${x.amount}"></label>
        <label class="pn-dg-inline" title="Added for each room after the first, so deeper rooms give more">+ per room <input type="number" min="0" ${a('perRoom')} value="${x.perRoom}"></label>`}
        <small>${x.enabled && rwTotal ? Math.round(x.weight * 100 / rwTotal) + ' %' : 'off'}</small>
        <button type="button" class="np-btn small danger" data-rgdel="${i}" title="Remove"><i class="bi bi-trash"></i></button></li>`;
    }).join('')}</ul>` : '<p class="pn-hint">No room rewards: clearing a room gives nothing.</p>';
    $('pn-rg-shop').innerHTML = (g.shop || []).length ? `<ul class="pn-dg-runs">${g.shop.map((e, i) => `<li>
        <label class="np-switch" title="For sale or not"><input type="checkbox" data-si="${i}" data-sk="enabled" ${e.enabled ? 'checked' : ''}><span></span></label>
        ${sel(`data-si="${i}" data-sk="boon"`, boonOpts.some(([v]) => v === e.boon) ? boonOpts : [[e.boon, e.boon ? e.boon + ' (gone)' : 'pick a boon'], ...boonOpts], e.boon)}
        <label class="pn-dg-inline"><input type="number" min="0" max="100000" data-si="${i}" data-sk="price" value="${e.price}"> ⛁</label>
        <button type="button" class="np-btn small danger" data-rgdel="${i}" title="Remove"><i class="bi bi-trash"></i></button></li>`).join('')}</ul>`
      : '<p class="pn-hint">Nothing for sale: shop rooms are empty.</p>';
    $('pn-rg-unlocks').innerHTML = (g.unlocks || []).map((u, i) => {
      const a = (k) => `data-ui="${i}" data-uk="${k}"`;
      return `<section class="pn-gm-card ${u.enabled ? '' : 'off'}${rgOpen.has('u:' + i) ? '' : ' collapsed'}" data-rgcard="u:${i}"><div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <label class="np-switch" title="Can be bought or not"><input type="checkbox" ${a('enabled')} ${u.enabled ? 'checked' : ''}><span></span></label>
          <span class="pn-rw-give-icon"><i class="bi bi-unlock"></i></span><b class="pn-gm-name">${esc(u.name || u.id)}</b><span class="pn-hint">${esc((RG_UNLOCK_KINDS.find(([k]) => k === u.kind) || ['', u.kind])[1])}</span><span class="np-chip">${u.maxLevel} level${u.maxLevel === 1 ? '' : 's'} · from ${u.cost}</span>
          <span class="pn-rw-actions"><button type="button" class="np-btn small danger" data-rgdel="${i}" title="Remove"><i class="bi bi-trash"></i></button></span></div>
        <div class="pn-rw-grid">
          ${f('Name', `<input type="text" ${a('name')} value="${esc(u.name)}" maxlength="40">`)}
          ${f('What each level gives', sel(a('kind'), RG_UNLOCK_KINDS, u.kind))}
          ${u.kind === 'boon' ? f('Boon', sel(a('boon'), boonOpts.some(([v]) => v === u.boon) ? boonOpts : [[u.boon, 'pick a boon'], ...boonOpts], u.boon)) : ''}
          ${u.kind === 'coins' ? f('Coins per level', `<input type="number" min="0" max="10000" ${a('amount')} value="${u.amount}">`) : ''}
          ${f('Icon item', `<input type="text" ${a('icon')} value="${esc(u.icon)}" spellcheck="false">`)}
          ${f('Text in the menu (empty = made from the kind)', `<input type="text" ${a('description')} value="${esc(u.description || '')}" maxlength="120">`, true)}
          ${f(`Price of level 1 (${esc(po.settings?.name || 'points')})`, `<input type="number" min="0" ${a('cost')} value="${u.cost}">`)}
          ${f('Levels', `<input type="number" min="1" max="${u.kind === 'choice' ? 3 : 20}" ${a('maxLevel')} value="${u.maxLevel}">`)}
        </div></section>`;
    }).join('') || '<p class="pn-hint">No unlocks.</p>';
    ['pn-rg-rewards', 'pn-rg-boons', 'pn-rg-shop', 'pn-rg-unlocks'].forEach((id) => $(id).querySelectorAll('input, select, button').forEach((el) => { el.disabled = !edit; }));
    ['pn-rg-reward-add', 'pn-rg-boon-add', 'pn-rg-shop-add', 'pn-rg-unlock-add', 'pn-dg-rogue-name', 'pn-dg-rogue-add'].forEach((id) => { $(id).disabled = !edit; });
  }

  Object.entries(RG_GLOBAL).forEach(([id, k]) => $(id).addEventListener('input', (e) => { dg.settings.rogue[k] = Number(e.target.value) || 0; dgChanged(false); }));
  const RG_LISTS = { 'pn-rg-rewards': ['rewards', 'ri', 'rk'], 'pn-rg-boons': ['boons', 'bi', 'bk'], 'pn-rg-shop': ['shop', 'si', 'sk'], 'pn-rg-unlocks': ['unlocks', 'ui', 'uk'] };
  Object.entries(RG_LISTS).forEach(([id, [list, ia, ka]]) => {
    $(id).addEventListener('input', (e) => {
      const t = e.target;
      const i = t.dataset[ia];
      const k = t.dataset[ka];
      if (i == null || !k) return;
      const row = dg.settings.rogue[list][+i];
      row[k] = t.type === 'checkbox' ? t.checked : t.type === 'number' ? (Number(t.value) || 0) : t.value;
      dgChanged(false);
    });
    // A new kind shows other fields; names show in the head.
    $(id).addEventListener('change', (e) => { if (id === 'pn-rg-rewards' || e.target.tagName === 'SELECT' || e.target.type === 'checkbox' || e.target.dataset[ka] === 'name') renderRogue(can('settings.server')); });
    $(id).addEventListener('click', (e) => {
      const head = e.target.closest('.pn-gm-toggle');
      if (head && !e.target.closest('input, button, label, select, a')) {
        const card = head.closest('[data-rgcard]');
        if (card.classList.toggle('collapsed')) rgOpen.delete(card.dataset.rgcard); else rgOpen.add(card.dataset.rgcard);
        return;
      }
      const b = e.target.closest('[data-rgdel]');
      if (!b) return;
      dg.settings.rogue[list].splice(+b.dataset.rgdel, 1);
      rgOpen.clear();
      dgChanged(true);
    });
  });
  $('pn-rg-reward-add').addEventListener('click', () => {
    dg.settings.rogue.rewards.push({ enabled: true, kind: 'coins', weight: 10, amount: 10, perRoom: 0 });
    dgChanged(true);
  });
  $('pn-rg-boon-add').addEventListener('click', () => {
    rgOpen.add('b:' + dg.settings.rogue.boons.length);
    dg.settings.rogue.boons.push({ id: '', enabled: true, name: 'New boon', icon: 'minecraft:nether_star', kind: 'attribute', target: 'minecraft:max_health', amount: 2, op: 'add', maxStacks: 3, weight: 10, description: '' });
    dgChanged(true);
  });
  $('pn-rg-shop-add').addEventListener('click', () => {
    dg.settings.rogue.shop.push({ id: '', enabled: true, boon: (dg.settings.rogue.boons[0] || {}).id || '', price: 10 });
    dgChanged(true);
  });
  $('pn-rg-unlock-add').addEventListener('click', () => {
    rgOpen.add('u:' + dg.settings.rogue.unlocks.length);
    dg.settings.rogue.unlocks.push({ id: '', enabled: true, name: 'New unlock', icon: 'minecraft:experience_bottle', kind: 'coins', boon: '', description: '', amount: 5, cost: 50, maxLevel: 3 });
    dgChanged(true);
  });

  /** A dungeon's room spots (jigsaws with a group), each with its own chance (empty: the group's). */
  function dgSpots(d, i) {
    const spots = (d.connectors || []).filter((c) => c.pool);
    if (!spots.length) return '';
    return `<div class="pn-field pn-field-wide"><span>Room spots (chance it gets a room; empty = the group's)</span><ul class="pn-dg-spots">${spots.map((c) => {
      const key = `${c.x},${c.y},${c.z}`;
      const v = (d.spotChances || {})[key];
      const rooms = dg.settings.rooms.filter((r) => r.groups.includes(c.pool) && r.enabled).length;
      return `<li><span class="np-chip">${esc(c.pool)}</span><small>${esc(key)} · facing ${esc(c.facing)} · door ${esc(c.target || '?')}</small>
        <input type="number" min="0" max="100" data-dgspot="${esc(key)}" data-dungeon-i="${i}" value="${v == null ? '' : v}" placeholder="${dg.settings.groups.find((g) => g.name === c.pool)?.fillChance ?? 100}"> %
        ${rooms ? '' : '<span class="pn-dg-warn">no rooms in this group</span>'}</li>`;
    }).join('')}</ul></div>`;
  }

  function renderRooms(edit) {
    DG_KINDS.forEach((k) => renderRoomsOf(edit, k));
  }

  /** One kind's room groups and rooms (indexes stay those of the whole lists). */
  function renderRoomsOf(edit, k) {
    const s = dg.settings;
    const rooms = (s.rooms || []).filter((r) => !!r.rogue === k.rogue);
    const groups = (s.groups || []).map((g, i) => ({ g, i })).filter((x) => !!x.g.rogue === k.rogue);
    $(k.groups).innerHTML = groups.length ? `<ul class="pn-dg-runs">${groups.map(({ g, i }) => {
      const inGroup = rooms.filter((r) => r.groups.includes(g.name) && r.enabled);
      const total = inGroup.reduce((n, r) => n + r.weight, 0);
      const shares = inGroup.map((r) => `${esc(r.name)} ${Math.round(r.weight * 100 / total)}%`).join(', ');
      return `<li data-group="${i}"><b>${esc(g.name)}</b>
        <label class="pn-dg-inline">filled <input type="number" min="0" max="100" data-g="fillChance" value="${g.fillChance}"> %</label>
        ${k.rogue
          ? `<label class="pn-dg-inline" title="Its rooms come from this room number on (0 = from the start)">from room <input type="number" min="0" max="999" data-g="minDepth" value="${g.minDepth}"></label>
        <label class="pn-dg-inline" title="Its rooms come up to this room number (0 = no end)">to room <input type="number" min="0" max="999" data-g="maxDepth" value="${g.maxDepth || 0}"></label>`
          : `<label class="pn-dg-inline" title="0 = right away, 1 = only in rooms inside another room…">from level <input type="number" min="0" max="8" data-g="minDepth" value="${g.minDepth}"></label>`}
        <small>${inGroup.length ? shares : '<span class="pn-dg-warn">no rooms (that are on)</span>'}${(() => {
          const runs = !k.rogue ? [] : s.dungeons.filter((d) => d.mode === 'rogue' && (dgGroups(d.startGroup).includes(g.name) || Object.values(d.roomGroups || {}).some((v) => dgGroups(v).includes(g.name)))).map((d) => {
            const t = [...(dgGroups(d.startGroup).includes(g.name) ? ['first room'] : []), ...Object.entries(d.roomGroups || {}).filter(([, v]) => dgGroups(v).includes(g.name)).map(([t]) => t)].join(', ');
            return `${esc(d.name)} (${esc(t)})`;
          });
          return runs.length ? ` · rogue run: ${runs.join(', ')}` : '';
        })()}</small></li>`;
    }).join('')}</ul>` : `<p class="pn-hint">No groups yet: ${k.rogue ? 'a rogue run\'s room types or a room\'s group make one' : 'a spot\'s target pool or a room\'s group makes one'}.</p>`;
    $(k.rooms).innerHTML = (s.rooms || []).map((r, i) => {
      if (!!r.rogue !== k.rogue) return '';
      const doors = {};
      (r.connectors || []).filter((c) => !c.pool).forEach((c) => { doors[c.name] = (doors[c.name] || 0) + 1; });
      const spots = (r.connectors || []).filter((c) => c.pool).map((c) => c.pool);
      const counts = {};
      (r.markers || []).forEach((m) => { counts[m.type] = (counts[m.type] || 0) + 1; });
      const rogueRoom = (r.markers || []).some((m) => m.type === 'door' || m.type === 'spawn' || m.type === 'shop');
      const info = [Object.entries(doors).map(([k, n]) => `jigsaw door ${esc(k)}${n > 1 ? ' ×' + n : ''}`).join(', ') || (rogueRoom ? '' : '<span class="pn-dg-warn">no jigsaw doors</span>'),
        spots.length ? 'spots: ' + spots.map(esc).join(', ') : '', Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')].filter(Boolean).join(' · ');
      const usedBy = !k.rogue ? [] : s.dungeons.filter((d) => d.mode === 'rogue' && [d.startGroup, ...Object.values(d.roomGroups || {})].some((v) => dgGroups(v).some((g) => r.groups.includes(g)))).map((d) => d.name);
      return `<section class="pn-gm-card ${r.enabled ? '' : 'off'}${rmOpen.has(r.id || r.name) ? '' : ' collapsed'}" data-room="${i}">
        <div class="pn-rw-head pn-gm-toggle" title="Open or close">
          <i class="bi bi-chevron-right pn-gm-chevron"></i>
          <label class="np-switch" title="Can be picked or not"><input type="checkbox" data-r="enabled" ${r.enabled ? 'checked' : ''}><span></span></label>
          <span class="pn-rw-give-icon"><i class="bi bi-bounding-box"></i></span>
          <b class="pn-gm-name">${esc(r.name)}</b>
          ${r.sizeX ? `<span class="np-chip">${r.sizeX} × ${r.sizeY} × ${r.sizeZ}</span>` : ''}${r.groups.map((g) => `<span class="np-chip">${esc(g)}</span>`).join('') || '<span class="np-chip pn-dg-warnchip">no group</span>'}${usedBy.length ? `<span class="pn-hint">rogue: ${esc(usedBy.join(', '))}</span>` : ''}
          <span class="pn-rw-actions">${r.from ? `<button type="button" class="np-btn small" data-dgresave="room" data-name="${esc(r.name)}" title="Copy the build in the world again (after changes to it)"><i class="bi bi-arrow-repeat"></i> Save again from the build</button>` : ''}<button type="button" class="np-btn small danger" data-dgroomdel="${i}" title="Remove the room and its saved blocks"><i class="bi bi-trash"></i></button></span>
        </div>
        <p class="pn-hint"><i class="bi bi-signpost-split"></i> ${info}${r.savedAt ? ` · saved ${esc(new Date(r.savedAt).toLocaleString())}${r.savedBy ? ' by ' + esc(r.savedBy) : ''}` : ''}</p>
        <div class="pn-rw-grid">
          <label class="pn-field pn-field-wide"><span>Groups (comma separated)</span><input type="text" data-r="groups" value="${esc(r.groups.join(', '))}" placeholder="hall"></label>
          <label class="pn-field"><span>Weight (picked more often)</span><input type="number" data-r="weight" min="1" max="100" value="${r.weight}"></label>
          <label class="pn-field"><span>Chance it's considered (%)</span><input type="number" data-r="chance" min="0" max="100" value="${r.chance}"></label>
          <label class="pn-field"><span>At most per copy (0 = no limit)</span><input type="number" data-r="maxPerCopy" min="0" max="99" value="${r.maxPerCopy}"></label>
        </div>
      </section>`;
    }).join('') || `<p class="pn-hint">No rooms yet: build one, then <code>${k.cmd} room create &lt;name&gt;</code> at a corner in game.</p>`;
    [k.groups, k.rooms].forEach((id) => $(id).querySelectorAll('input, select, button').forEach((el) => { el.disabled = !edit; }));
  }

  function dgChanged(rerender) {
    dg.dirty = true;
    DG_SAVES.forEach(([b, m]) => { $(b).disabled = false; formMsg(m, 'Not saved yet.', true); });
    if (rerender) renderDungeons();
  }

  /** The dungeon cards and the rogue run cards share their handlers (both are entries of the dungeons list). */
  function dgOn(type, fn) { ['pn-dg-list', 'pn-rg-list'].forEach((id) => $(id).addEventListener(type, fn)); }
  // A card's header opens and closes it (not its switch or buttons); open ones stay open across reloads of the page.
  dgOn('click', (e) => {
    const head = e.target.closest('.pn-gm-toggle');
    if (!head || e.target.closest('input, button, label, select, a')) return;
    const card = head.closest('[data-dungeon]');
    const d = dg.settings.dungeons[+card.dataset.dungeon];
    const key = d.id || d.name;
    if (card.classList.toggle('collapsed')) dgOpen.delete(key); else dgOpen.add(key);
  });

  const DG_GLOBAL = { 'pn-dg-slots': 'maxSlots', 'pn-dg-party': 'maxParty', 'pn-dg-pieces': 'piecesPerTick' };
  Object.entries(DG_GLOBAL).forEach(([id, k]) => $(id).addEventListener('input', (e) => { dg.settings[k] = Number(e.target.value) || 0; dgChanged(false); }));
  $('pn-dg-enabled').addEventListener('change', (e) => { dg.settings.enabled = e.target.checked; dgChanged(false); });
  $('pn-rg-enabled').addEventListener('change', (e) => { dg.settings.rogueEnabled = e.target.checked; dgChanged(false); });
  // A rogue run: no build of its own (its rooms come from groups), so it's made here or with /rogue create.
  $('pn-dg-rogue-add').addEventListener('click', () => {
    const name = $('pn-dg-rogue-name').value.trim();
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(name)) { formMsg('pn-rg-note', 'A one-word name (letters, digits, - and _).', false); return; }
    if (dg.settings.dungeons.some((d) => d.name.toLowerCase() === name.toLowerCase())) { formMsg('pn-rg-note', 'There is a dungeon or rogue run with that name already (they share names).', false); return; }
    const low = name.toLowerCase();
    dg.settings.dungeons.push({
      id: '', name, mode: 'rogue', enabled: true, pool: 'default', minParty: 1, maxParty: 4, lives: 0, outSpectate: true, timeLimit: 0, peacefulFight: true,
      gear: 'kit', kit: [], moreKits: [], removePickups: true, clearOn: 'exit', enterMessage: '', prepareMessage: '', clearedMessage: '', failedMessage: '',
      enterCommands: [], exitCommands: [], markers: [], connectors: [], spotChances: {}, roomDepth: 4, maxRooms: 40,
      startGroup: low + '_start', rogueBoons: true,
      roomGroups: { fight: low + '_fight', elite: low + '_elite', boss: low + '_boss', treasure: low + '_treasure', shop: low + '_shop', rest: low + '_rest' },
      typeWeights: { fight: 70, elite: 30, boss: 0, treasure: 10, shop: 10, rest: 10 },
      bossEvery: 5, maxDepth: 0, mobs: ['minecraft:zombie', 'minecraft:skeleton', 'minecraft:spider'], bosses: ['ncc:frost_warden'],
      firstMobs: 3, perRoom: 1, perPlayer: 50, toughness: 10, eliteToughness: 50,
    });
    $('pn-dg-rogue-name').value = '';
    dgOpen.add(name);
    dgChanged(true);
  });
  dgOn('input', (e) => {
    const card = e.target.closest('[data-dungeon]');
    const k = e.target.dataset.d;
    if (card && e.target.dataset.rg) {
      const dd = dg.settings.dungeons[+card.dataset.dungeon];
      dd.roomGroups = dd.roomGroups || {};
      dd.roomGroups[e.target.dataset.rg] = dgGroups(e.target.value).join(',');
      dgChanged(false);
      return;
    }
    if (card && e.target.dataset.tw) {
      const dd = dg.settings.dungeons[+card.dataset.dungeon];
      dd.typeWeights = dd.typeWeights || {};
      dd.typeWeights[e.target.dataset.tw] = Number(e.target.value) || 0;
      dgChanged(false);
      return;
    }
    if (!card || !k) return;
    const d = dg.settings.dungeons[+card.dataset.dungeon];
    const v = e.target.value;
    if (e.target.type === 'checkbox') d[k] = e.target.checked;
    else if (e.target.type === 'number') d[k] = Number(v) || 0;
    else if (e.target.dataset.lines) d[k] = v.split('\n').map((x) => x.trim()).filter(Boolean);
    else if (v === 'true' || v === 'false') d[k] = v === 'true';
    else if (k === 'startGroup') d[k] = dgGroups(v).join(',');
    else d[k] = v;
    if (k === 'enabled') card.classList.toggle('off', !d.enabled);
    dgChanged(k === 'gear');
  });
  dgOn('change', (e) => {
    const spot = e.target.dataset.dgspot;
    if (!spot) return;
    const d = dg.settings.dungeons[+e.target.dataset.dungeonI];
    d.spotChances = d.spotChances || {};
    if (e.target.value === '') delete d.spotChances[spot];
    else d.spotChances[spot] = Math.max(0, Math.min(100, Number(e.target.value) || 0));
    dgChanged(false);
  });
  const dgEach = (key, type, fn) => DG_KINDS.forEach((k) => $(k[key]).addEventListener(type, fn));
  dgEach('groups', 'input', (e) => {
    const li = e.target.closest('[data-group]');
    if (!li || !e.target.dataset.g) return;
    dg.settings.groups[+li.dataset.group][e.target.dataset.g] = Number(e.target.value) || 0;
    dgChanged(false);
  });
  dgEach('rooms', 'input', (e) => {
    const card = e.target.closest('[data-room]');
    const k = e.target.dataset.r;
    if (!card || !k) return;
    const r = dg.settings.rooms[+card.dataset.room];
    if (k === 'enabled') {
      r.enabled = e.target.checked;
      card.classList.toggle('off', !r.enabled);
    } else if (k === 'groups') {
      r.groups = e.target.value.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    } else {
      r[k] = Number(e.target.value) || 0;
    }
    dgChanged(false);
  });
  // Group shares and warnings follow the room fields once a field is left.
  dgEach('rooms', 'change', () => renderRooms(can('settings.server')));
  const dgResave = async (e) => {
    const b = e.target.closest('[data-dgresave]');
    if (!b) return false;
    if (dg.dirty) {
      dgNote('Save your changes first.', false);
      return true;
    }
    try {
      await api('api/dungeons/resave', { kind: b.dataset.dgresave, name: b.dataset.name });
      dgNote(`Saving ${b.dataset.name} again from the build…`, true);
      setTimeout(loadDungeons, 2500);
    } catch (err) {
      dgNote(err.message, false);
    }
    return true;
  };
  dgEach('rooms', 'click', async (e) => {
    const head = e.target.closest('.pn-gm-toggle');
    if (head && !e.target.closest('input, button, label, select, a')) {
      const card = head.closest('[data-room]');
      const r = dg.settings.rooms[+card.dataset.room];
      if (card.classList.toggle('collapsed')) rmOpen.delete(r.id || r.name); else rmOpen.add(r.id || r.name);
      return;
    }
    if (await dgResave(e)) return;
    const del = e.target.closest('[data-dgroomdel]');
    if (!del) return;
    const r = dg.settings.rooms[+del.dataset.dgroomdel];
    if (!confirm(`Remove the room ${r.name}? Its saved blocks go too once you save; what you built stays in the world.`)) return;
    if (r.id) dg.removed.rooms.push(r.id);
    dg.settings.rooms = dg.settings.rooms.filter((x) => x !== r);
    dgChanged(true);
  });
  dgOn('click', async (e) => {
    if (await dgResave(e)) return;
    const del = e.target.closest('[data-dgdel]');
    const kit = e.target.closest('[data-dgkit]');
    if (del) {
      const d = dg.settings.dungeons[+del.dataset.dgdel];
      if (!confirm(`Remove ${d.name}? Its saved blocks go too once you save; what you built stays in the world.`)) return;
      if (d.id) dg.removed.dungeons.push(d.id);
      dg.settings.dungeons = dg.settings.dungeons.filter((x) => x !== d);
      dgChanged(true);
    } else if (kit) {
      dg.settings.dungeons[+kit.dataset.dgkit].kit = [];
      dg.settings.dungeons[+kit.dataset.dgkit].moreKits = [];
      dgChanged(true);
    }
  });
  dgEach('pads', 'click', (e) => {
    const w = e.target.closest('[data-dgwait]');
    if (w) {
      const rogue = e.currentTarget.id === 'pn-rg-pads';
      dg.removed[rogue ? 'rogueWaiting' : 'waiting'].push(w.dataset.dgwait);
      delete dg.settings[rogue ? 'rogueWaiting' : 'waiting'][w.dataset.dgwait];
      dgChanged(true);
      return;
    }
    const b = e.target.closest('[data-dgpad]');
    if (!b) return;
    const pad = dg.settings.pads[+b.dataset.dgpad];
    if (pad && pad.id) dg.removed.pads.push(pad.id);
    dg.settings.pads.splice(+b.dataset.dgpad, 1);
    dgChanged(true);
  });
  dgEach('runs', 'click', async (e) => {
    const b = e.target.closest('[data-dgclose]');
    if (!b || !confirm('Close this run? Everyone in it is sent back.')) return;
    try {
      await api('api/dungeons/close', { slot: +b.dataset.dgclose });
      dgNote('Run closed.', true);
      setTimeout(loadDungeons, 1500);
    } catch (err) {
      dgNote(err.message, false);
    }
  });
  $('pn-dg-refresh').addEventListener('click', loadDungeons);
  DG_SAVES.forEach(([b, msg]) => $(b).addEventListener('click', async () => {
    try {
      await api('api/dungeons', { ...dg.settings, removed: dg.removed });
      dg.dirty = false;
      dg.removed = { dungeons: [], rooms: [], pads: [], waiting: [] };
      formMsg(msg, serverRunning ? 'Saved. The server picks it up within a few seconds.' : 'Saved.', true);
      loadDungeons();
    } catch (err) {
      formMsg(msg, err.message, false);
    }
  }));

  // ── Event rewards ──────────────────────────────────────────────────────

  const rw = { settings: null, triggers: [], actions: [], pets: [], dirty: false };
  // "Also give": non-item rewards a rule hands out (the same as /reward). Time is kept in seconds.
  const RW_UNITS = [['s', 1, 'seconds'], ['m', 60, 'minutes'], ['h', 3600, 'hours'], ['d', 86400, 'days']];
  const rwUnit = (sec) => RW_UNITS.slice().reverse().find(([, f]) => sec > 0 && sec % f === 0) || RW_UNITS[1];
  const RW_DEFAULT = { points: { amount: 10 }, fly: { seconds: 1800 }, claimblocks: { amount: 500 }, pet: {}, petslots: { amount: 1 }, listings: { amount: 2 }, coupons: { amount: 1, level: 3 },
    spotlight: { seconds: 86400 }, xp: { level: 2, seconds: 3600 }, haste: { level: 2, seconds: 3600 }, blockboost: { level: 2, seconds: 7200 },
    bondboost: { level: 2, seconds: 7200 }, toolcare: { seconds: 3600 }, trophy: { target: '' },
    joineffect: { target: 'fireworks', seconds: 2592000 }, pointsboost: { level: 2, seconds: 1800 }, freespins: { amount: 5 } };
  const RW_ICONS = { points: 'bi-coin', fly: 'bi-feather', claimblocks: 'bi-bounding-box', pet: 'bi-emoji-smile', petslots: 'bi-people', listings: 'bi-shop', coupons: 'bi-ticket-perforated',
    spotlight: 'bi-star', xp: 'bi-stars', haste: 'bi-lightning', blockboost: 'bi-graph-up-arrow', bondboost: 'bi-heart', toolcare: 'bi-tools', trophy: 'bi-trophy',
    joineffect: 'bi-magic', pointsboost: 'bi-rocket-takeoff', freespins: 'bi-dice-5' };
  /** The points carry their own name, in "Points" and "Points boost". */
  const rwNamed = (actions, name) => (actions || []).map((t) => (t.id === 'points' ? { ...t, label: name } : t.id === 'pointsboost' ? { ...t, label: t.label.replace(/^Points/, () => name) } : t));

  /** One "also give" row; src has the action types and pets, holder the attribute that tells the input handler whose it is. */
  function rwActionRow(a, ri, ai, src = rw, holder = `data-rule="${ri}"`) {
    const type = src.actions.find((x) => x.id === a.type) || { fields: '', label: a.type };
    const f = type.fields;
    const amountLabel = { points: `${src.pointsName || 'Points'} (minus takes)`, claimblocks: 'Blocks (minus takes)', petslots: 'Extra pets (1–2)', listings: 'Extra slots', coupons: 'How many coupons', freespins: 'Free spins (1–1,000)' }[a.type] || 'Amount';
    const levelLabel = a.type === 'points' ? '+ per score (games)' : a.type === 'haste' ? 'Level (1–3)' : a.type === 'coupons' ? 'Each worth (currency items)' : 'Multiplier (×)';
    // Real time, and 0 means for good.
    const good = a.type === 'joineffect';
    const [unit, factor] = good && !a.seconds ? RW_UNITS[3] : rwUnit(a.seconds);
    const fields = [
      f.includes('t') && a.type === 'trophy' ? `<label class="pn-field" style="min-width:260px"><span>Boss (empty: the one just beaten)</span><input type="text" list="pn-rw-bosses" data-a="${ai}" data-ak="target" value="${esc(a.target || '')}" placeholder="the boss just beaten" spellcheck="false"></label>`
        : a.type === 'joineffect' ? `<label class="pn-field"><span>Effect</span><select data-a="${ai}" data-ak="target">${(src.effects || []).map((x) => `<option value="${esc(x.id)}" ${x.id === a.target ? 'selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>`
        : f.includes('t') ? `<label class="pn-field"><span>Pet</span><select data-a="${ai}" data-ak="target">${src.pets.map((n) => `<option ${n === a.target ? 'selected' : ''}>${esc(n)}</option>`).join('') || '<option value="">no pets yet</option>'}</select></label>` : '',
      f.includes('a') ? `<label class="pn-field"><span>${amountLabel}</span><input type="number" data-a="${ai}" data-ak="amount" value="${a.amount}"></label>` : '',
      f.includes('l') ? `<label class="pn-field"><span>${levelLabel}</span><input type="number" data-a="${ai}" data-ak="level" value="${a.level}" step="${a.type === 'coupons' || a.type === 'haste' ? 1 : 0.5}" min="${a.type === 'points' ? 0 : 1}"></label>` : '',
      f.includes('s') ? `<label class="pn-field"><span>${good ? 'For how long (real time, 0 = for good)' : 'For how long'}</span><span class="pn-rw-time"><input type="number" data-a="${ai}" data-ak="time" value="${a.seconds / factor}" min="${good ? 0 : 1}"><select data-a="${ai}" data-ak="unit">${RW_UNITS.map(([u, , l]) => `<option value="${u}" ${u === unit ? 'selected' : ''}>${l}</option>`).join('')}</select></span></label>` : '',
    ].join('');
    return `<div class="pn-rw-give" ${holder}>
      <span class="pn-rw-give-icon"><i class="bi ${RW_ICONS[a.type] || 'bi-gift'}"></i></span><b>${esc(type.label)}</b>
      <div class="pn-rw-give-fields">${fields}</div>
      <button type="button" class="np-btn small danger" data-a="${ai}" data-ak="remove" title="Remove"><i class="bi bi-x-lg"></i></button>
    </div>`;
  }
  const newId = () => Math.random().toString(36).slice(2, 10);
  const REWARD_TEMPLATES = {
    welcome: { name: 'Welcome kit', trigger: 'firstJoin', repeat: 'oncePerPlayer', commands: ['give {player} minecraft:bread 16', 'give {player} minecraft:stone_sword'], message: '§aWelcome to the server, {player}! Here is a little something to get you started.' },
    dailyfly: { name: 'Daily flight', trigger: 'join', repeat: 'always', cooldownMinutes: 1200, commands: [], message: '', actions: [{ type: 'fly', amount: 0, level: 0, seconds: 600, target: '' }] },
    xp30: { name: 'Level 30 boost', trigger: 'level', number: 30, repeat: 'oncePerPlayer', commands: [], message: '§6{player} reached level 30!', messageEveryone: true, actions: [{ type: 'xp', amount: 0, level: 2, seconds: 3600, target: '' }] },
    veteran: { name: 'Veteran: a second pet', trigger: 'playtime', number: 100, repeat: 'oncePerPlayer', commands: [], message: '', actions: [{ type: 'petslots', amount: 1, level: 0, seconds: 0, target: '' }] },
    homehaste: { name: 'Haste at home', trigger: 'enterClaim', repeat: 'always', cooldownMinutes: 30, commands: [], message: '', actions: [{ type: 'haste', amount: 0, level: 1, seconds: 600, target: '' }] },
    giftpack: { name: 'Starter pack', trigger: 'manual', repeat: 'oncePerPlayer', commands: [], message: '', actions: [{ type: 'claimblocks', amount: 500, level: 0, seconds: 0, target: '' }, { type: 'coupons', amount: 2, level: 3, seconds: 0, target: '' }] },
    daily: { name: 'Daily login reward', trigger: 'join', repeat: 'always', cooldownMinutes: 1200, commands: ['give {player} minecraft:emerald 1'], message: '§6Thanks for coming back! Here is your daily emerald.' },
    nether: { name: 'First trip to the Nether', trigger: 'dimension', value: 'minecraft:the_nether', repeat: 'oncePerPlayer', commands: ['effect give {player} minecraft:fire_resistance 120'], message: '§c{player} entered the Nether for the first time!', messageEveryone: true },
    level30: { name: 'Level 30', trigger: 'level', number: 30, repeat: 'oncePerPlayer', commands: [], message: '§6{player} reached level 30!', messageEveryone: true },
    night: { name: 'Nightfall warning', trigger: 'dayTime', value: '18:30', repeat: 'always', commands: [], message: '§7The sun is setting. Mobs come out soon.', messageEveryone: true },
    tip: { name: 'Hourly tip', trigger: 'interval', number: 60, repeat: 'always', commands: [], message: '§6Tip: type /market to buy and sell with other players.', messageEveryone: true },
    holiday: { name: 'Winter holiday', trigger: 'date', value: 'December 24', repeat: 'always', commands: ['give {player} minecraft:cake'], message: '§cHappy holidays, {player}!' },
    day100: { name: 'Day 100', trigger: 'gameDay', number: 100, repeat: 'once', commands: ['title @a title {"text":"Day 100!","color":"gold"}'], message: '' },
  };

  async function loadRewards() {
    if (rw.dirty && rw.settings) { renderRewards(); return; }
    try {
      const d = await api('api/rewards');
      rw.settings = d.settings;
      rw.triggers = d.triggers;
      // The "Points" reward carries the points' own name.
      rw.pointsName = d.pointsName || 'Points';
      rw.actions = rwNamed(d.actions, rw.pointsName);
      rw.effects = d.effects || [];
      rw.pets = d.pets || [];
      // Bosses for trophies (from the boss guide): the field's suggestions and the looks list.
      rw.bosses = await bossInfo();
      $('pn-rw-bosses').innerHTML = Object.entries(rw.bosses).map(([k, b]) => `<option value="${esc(k)}">${esc(b.name)}</option>`).join('');
      rw.dirty = false;
      renderRewards();
      Dirty.reset('rewards');
    } catch (err) {
      formMsg('pn-rw-msg', err.message, false);
    }
  }

  function renderRewards() {
    const s = rw.settings;
    const edit = can('settings.server');
    rwTrophies();
    $('pn-rw-enabled').checked = s.enabled;
    $('pn-rw-enabled').disabled = !edit;
    const trig = (id) => rw.triggers.find((t) => t.id === id) || {};
    $('pn-rw-rules').innerHTML = s.rules.map((r, i) => {
      const t = trig(r.trigger);
      const opts = rw.triggers.map((x) => `<option value="${x.id}" ${x.id === r.trigger ? 'selected' : ''}>${esc(x.label)}</option>`).join('');
      return `<section class="pn-rw-rule ${r.enabled ? '' : 'off'}" data-rule="${i}">
        <div class="pn-rw-head">
          <label class="np-switch" title="On or off"><input type="checkbox" data-k="enabled" ${r.enabled ? 'checked' : ''}><span></span></label>
          <input type="text" class="pn-rw-name" data-k="name" value="${esc(r.name)}" placeholder="Name this rule" maxlength="60">
          <span class="pn-rw-actions">
            <button type="button" class="np-btn small" data-act="again" title="Forget who it already ran for, so &quot;once&quot; rules run again"><i class="bi bi-arrow-repeat"></i></button>
            <button type="button" class="np-btn small" data-act="copy" title="Duplicate"><i class="bi bi-copy"></i></button>
            <button type="button" class="np-btn small danger" data-act="delete" title="Delete"><i class="bi bi-trash"></i></button>
          </span>
        </div>
        <div class="pn-rw-grid">
          <label class="pn-field"><span>When…</span><select data-k="trigger">${opts}</select></label>
          ${t.value ? `<label class="pn-field"><span>${esc(t.value)}</span><input type="text" data-k="value" value="${esc(r.value)}" placeholder="${{ dimension: 'minecraft:the_nether', kill: 'minecraft:ender_dragon', dayTime: '18:30', date: 'December 24' }[r.trigger] || 'minecraft:story/mine_diamond'}"></label>` : ''}
          ${t.number ? `<label class="pn-field"><span>${esc(t.number)}</span><input type="number" data-k="number" value="${r.number}" min="0"></label>` : ''}
          <label class="pn-field"><span>For</span><select data-k="who"><option value="everyone">everyone</option><option value="player" ${r.who === 'player' ? 'selected' : ''}>one player</option></select></label>
          ${r.who === 'player' ? `<label class="pn-field"><span>Player</span><input type="text" data-k="player" value="${esc(r.player)}" maxlength="16" placeholder="Name"></label>` : ''}
          <label class="pn-field"><span>How often</span><select data-k="repeat">
            <option value="always">every time</option><option value="oncePerPlayer" ${r.repeat === 'oncePerPlayer' ? 'selected' : ''}>once per player</option><option value="once" ${r.repeat === 'once' ? 'selected' : ''}>once for the whole server</option></select></label>
          <label class="pn-field" title="Minutes before it can run again for the same player; 0 = no wait"><span>Cooldown (minutes)</span><input type="number" data-k="cooldownMinutes" value="${r.cooldownMinutes}" min="0"></label>
          <label class="np-check pn-rw-claims" title="Only while the player stands in a claim they own or are a Builder (or more) in${r.trigger === 'manual' ? '; given outside, it waits until they are' : ''}"><input type="checkbox" data-k="claimsOnly" ${r.claimsOnly ? 'checked' : ''}> only in their claims</label>
        </div>
        ${r.trigger === 'manual' ? `<p class="pn-hint">Given by hand with <code>/reward give &lt;players&gt; ${esc(r.name || 'name')}</code> (works for offline players too: it waits until they're on${r.claimsOnly ? ' and in their claims' : ''}).</p>` : ''}
        ${t.world ? `<p class="pn-hint">${{ dayTime: 'The Nice Actions clock when the pack is installed, else the Minecraft day. ', date: 'Like "December 24" or "Sunday", on the Nice Actions calendar. ', interval: 'Real minutes, counted from when the server starts. ' }[r.trigger] || ''}Runs once on its own; commands with {player} (and a message to the player) run for everyone online.</p>` : ''}
        <div class="pn-rw-gives">
          <div class="pn-rw-gives-head"><b><i class="bi bi-gift"></i> Rewards</b>
            <select data-addaction aria-label="Add a reward"><option value="">+ Add a reward…</option>${rw.actions.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select></div>
          ${(r.actions || []).map((a, ai) => rwActionRow(a, i, ai)).join('') || '<p class="pn-hint">Flight time, claim blocks, a pet, perks, coupons… pick one above. They show in the message as <code>{rewards}</code>.</p>'}
        </div>
        <label class="pn-field"><span>Commands (one per line, without /; run as the server at the player)</span><textarea data-k="commands" rows="${Math.max(2, r.commands.length + 1)}" spellcheck="false" placeholder="give {player} minecraft:diamond 1">${esc(r.commands.join('\n'))}</textarea></label>
        <div class="pn-rw-msgrow">
          <label class="pn-field"><span>Message (optional; § colour codes)</span><input type="text" data-k="message" value="${esc(r.message)}" maxlength="1000" placeholder="§aWell done, {player}!"></label>
          <label class="np-check"><input type="checkbox" data-k="messageEveryone" ${r.messageEveryone ? 'checked' : ''}> to everyone</label>
        </div>
      </section>`;
    }).join('') || '<p class="np-empty">No rules yet. Add one, or start from an example.</p>';
    $('pn-rw-rules').querySelectorAll('input, select, textarea, button').forEach((el) => { el.disabled = !edit; });
    $('pn-rw-save').disabled = !edit || !rw.dirty;
  }
  $('pn-rw-trophies').addEventListener('input', (e) => {
    const li = e.target.closest('[data-trophy]');
    if (!li || !e.target.hasAttribute('data-tskin')) return;
    rw.settings.trophySkins[li.dataset.trophy] = e.target.value.trim();
    rwChanged(false);
  });
  $('pn-rw-trophies').addEventListener('click', (e) => {
    const rm = e.target.closest('[data-trm]');
    if (rm) {
      delete rw.settings.trophySkins[rm.closest('[data-trophy]').dataset.trophy];
      rwChanged(false);
      rwTrophies();
      return;
    }
    if (!e.target.closest('#pn-rw-tadd')) return;
    let k = $('pn-rw-tboss').value.trim().toLowerCase();
    if (!k) return;
    if (!k.includes(':')) k = (rw.bosses || {})['ncc:' + k] ? 'ncc:' + k : 'minecraft:' + k;
    rw.settings.trophySkins = rw.settings.trophySkins || {};
    if (!(k in rw.settings.trophySkins)) rw.settings.trophySkins[k] = '';
    rwTrophies();
    rwChanged(false);
  });

  /** Boss trophy looks: boss → head skin (the Rewards settings' trophySkins). */
  function rwTrophies() {
    const s = rw.settings;
    s.trophySkins = s.trophySkins || {};
    const rows = Object.entries(s.trophySkins);
    const name = (k) => (rw.bosses || {})[k]?.name || k;
    $('pn-rw-trophies').innerHTML = (rows.length ? `<ul class="pn-dg-runs">${rows.map(([k, v]) => `<li data-trophy="${esc(k)}"><b>${esc(name(k))}</b><small>${esc(k)}</small>
        <input type="text" data-tskin value="${esc(v)}" placeholder="skin link, hash or base64" spellcheck="false" style="flex:1;min-width:200px">
        <button type="button" class="np-btn small danger" data-trm title="Back to the default look"><i class="bi bi-x-lg"></i></button></li>`).join('')}</ul>` : '<p class="pn-hint">No own looks yet: every trophy uses its mob\'s vanilla head where there is one (skulls, creeper, piglin…), else a plain player head.</p>')
      + `<div class="np-filters" data-dirty-ignore><input type="text" list="pn-rw-bosses" id="pn-rw-tboss" placeholder="ncc:frost_warden" spellcheck="false"><button type="button" class="np-btn small" id="pn-rw-tadd"><i class="bi bi-plus-lg"></i> Own look</button></div>`;
    $('pn-rw-trophies').querySelectorAll('input, button').forEach((el) => { el.disabled = !can('settings.server'); });
  }


  function rwChanged(rerender) {
    rw.dirty = true;
    $('pn-rw-save').disabled = false;
    formMsg('pn-rw-msg', 'Not saved yet.', true);
    if (rerender) renderRewards();
  }

  // The "Also give" rows of a rule.
  function rwAction(e) {
    const el = e.target.closest('[data-ak]');
    const add = e.target.closest('[data-addaction]');
    const box = e.target.closest('section[data-rule]');
    if (!box || (!el && !add)) return false;
    const r = rw.settings.rules[+box.dataset.rule];
    r.actions = r.actions || [];
    if (add) {
      if (e.type !== 'change' || !add.value) return true;
      r.actions.push({ type: add.value, amount: 0, level: 0, seconds: 0, target: add.value === 'pet' ? (rw.pets[0] || '') : '', ...(RW_DEFAULT[add.value] || {}) });
      add.value = '';
      rwChanged(true);
      return true;
    }
    const a = r.actions[+el.dataset.a];
    const k = el.dataset.ak;
    if (e.type === 'click' && k === 'remove') {
      r.actions.splice(+el.dataset.a, 1);
      rwChanged(true);
      return true;
    }
    if (e.type === 'click') return true;
    if (k === 'time' || k === 'unit') {
      const row = el.closest('.pn-rw-time');
      const n = Number(row.querySelector('[data-ak="time"]').value) || 0;
      const f = RW_UNITS.find(([u]) => u === row.querySelector('[data-ak="unit"]').value)[1];
      a.seconds = Math.round(n * f);
    } else if (k === 'target') a.target = el.value;
    else a[k] = Number(el.value) || 0;
    rwChanged(false);
    return true;
  }
  $('pn-rw-rules').addEventListener('change', (e) => { if (e.target.closest('[data-addaction]')) rwAction(e); });

  $('pn-rw-rules').addEventListener('input', (e) => {
    if (e.target.closest('[data-addaction]')) return;
    if (rwAction(e)) return;
    const box = e.target.closest('[data-rule]');
    const k = e.target.dataset.k;
    if (!box || !k) return;
    const r = rw.settings.rules[+box.dataset.rule];
    if (e.target.type === 'checkbox') r[k] = e.target.checked;
    else if (e.target.type === 'number') r[k] = Number(e.target.value) || 0;
    else if (k === 'commands') r[k] = e.target.value.split('\n');
    else r[k] = e.target.value;
    if (k === 'enabled') box.classList.toggle('off', !r.enabled);
    rwChanged(e.target.tagName === 'SELECT');
  });
  $('pn-rw-rules').addEventListener('click', (e) => {
    if (e.target.closest('[data-ak]') && rwAction(e)) return;
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const i = +b.closest('[data-rule]').dataset.rule;
    const rules = rw.settings.rules;
    if (b.dataset.act === 'delete') {
      if (!confirm(`Delete "${rules[i].name || 'this rule'}"?`)) return;
      rules.splice(i, 1);
    } else if (b.dataset.act === 'copy') {
      rules.splice(i + 1, 0, { ...structuredClone(rules[i]), id: newId(), name: (rules[i].name || 'Rule') + ' (copy)' });
    } else if (b.dataset.act === 'again') {
      if (!confirm('Forget who this rule already ran for? "Once" rules then run again for everyone, after you save.')) return;
      rules[i].id = newId();
    }
    rwChanged(true);
  });
  $('pn-rw-add').addEventListener('change', (e) => {
    const k = e.target.value;
    e.target.value = '';
    if (!k) return;
    const base = { id: newId(), name: '', enabled: true, trigger: 'join', value: '', number: 0, who: 'everyone', player: '', repeat: 'always', cooldownMinutes: 0, commands: [], message: '', messageEveryone: false, claimsOnly: false, actions: [] };
    rw.settings.rules.push({ ...base, ...(k === 'blank' ? {} : structuredClone(REWARD_TEMPLATES[k])) });
    rwChanged(true);
    $('pn-rw-rules').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('pn-rw-enabled').addEventListener('change', (e) => { rw.settings.enabled = e.target.checked; rwChanged(false); });
  $('pn-rw-save').addEventListener('click', async () => {
    const s = structuredClone(rw.settings);
    s.rules.forEach((r) => { r.commands = r.commands.map((c) => c.trim()).filter(Boolean); });
    try {
      const d = await api('api/rewards', s);
      rw.settings = d.settings;
      rw.dirty = false;
      renderRewards();
      formMsg('pn-rw-msg', serverRunning ? 'Saved. The server picks it up within a few seconds.' : 'Saved.', true);
    } catch (err) {
      formMsg('pn-rw-msg', err.message, false);
    }
  });

  // ── Log files ──────────────────────────────────────────────────────────

  const logf = { level: 'warnings', view: 'grouped', harmless: false, files: null };

  async function loadLogFiles() {
    try {
      const data = await api('api/logs');
      const sel = $('pn-logf-file');
      const keep = sel.value;
      logf.files = data.files;
      sel.innerHTML = data.files.map((f) => `<option value="${esc(f.name)}">${esc(f.name === 'latest.log' ? 'Today (latest.log)' : f.name.replace(/\.log(\.gz)?$/, ''))} · ${esc(bytes(f.size))}</option>`).join('')
        || '<option value="">No log files yet</option>';
      if (keep && data.files.some((f) => f.name === keep)) sel.value = keep;
      showLogFile();
    } catch (err) {
      $('pn-logf-body').innerHTML = `<p class="np-empty">${esc(err.message)}</p>`;
    }
  }

  async function showLogFile() {
    const name = $('pn-logf-file').value;
    document.querySelectorAll('[data-logf]').forEach((b) => b.classList.toggle('active', logf[b.dataset.logf] === b.dataset.value));
    if (!name) {
      $('pn-logf-body').innerHTML = '<p class="np-empty">The server writes its log to logs/ once it has run.</p>';
      return;
    }
    $('pn-logf-body').innerHTML = '<p class="np-empty">Reading…</p>';
    const q = $('pn-logf-search').value.trim();
    try {
      const d = await api(`api/logs/view?name=${encodeURIComponent(name)}&level=${logf.level}&q=${encodeURIComponent(q)}&harmless=${logf.harmless ? 1 : 0}`);
      $('pn-logf-sum').innerHTML = `<span class="np-chip">${num(d.lines)} lines</span><span class="np-chip ${d.errors ? 'bad' : ''}">${num(d.errors)} errors</span><span class="np-chip ${d.warnings ? 'gold' : ''}">${num(d.warnings)} warnings</span>`
        + (logf.view === 'lines' && d.matched > d.entries.length ? `<small>showing the last ${num(d.entries.length)} of ${num(d.matched)}</small>` : '');
      const cls = (l) => (l === 'ERROR' || l === 'FATAL' ? 'poor' : l === 'WARN' ? 'warn' : '');
      if (logf.view === 'grouped') {
        const groups = q ? d.groups.filter((g) => g.example.toLowerCase().includes(q.toLowerCase())) : d.groups;
        $('pn-logf-body').innerHTML = groups.length ? `<div class="np-table-wrap"><table class="np-table pn-logf-groups"><thead><tr><th>Message</th><th>Times</th><th>First – last</th></tr></thead><tbody>${groups.map((g) => `<tr>
          <td><span class="np-mono ${cls(g.level)}">${esc(g.example)}</span>${g.harmless ? ' <span class="np-chip">harmless</span>' : ''}</td>
          <td class="num">${num(g.count)}×</td><td class="pn-nowrap">${esc(g.first)}${g.last && g.last !== g.first ? ' – ' + esc(g.last) : ''}</td></tr>`).join('')}</tbody></table></div>`
          : `<p class="np-empty">${d.errors + d.warnings ? 'Only harmless warnings in this file.' : 'No errors or warnings in this file. 👍'}</p>`;
        return;
      }
      $('pn-logf-body').innerHTML = `<div class="np-console-log pn-log pn-logf-lines">${d.entries.map((e) => `<div class="${cls(e.level)}">[${esc(e.time)}] [${esc(e.thread)}/${esc(e.level)}]: ${esc(e.message)}${e.more.length ? `<details><summary>${e.more.length} more line${e.more.length === 1 ? '' : 's'}</summary>${e.more.map((m) => esc(m)).join('\n')}</details>` : ''}</div>`).join('')
        || '<div class="np-empty">Nothing matches.</div>'}</div>`;
      const box = $('pn-logf-body').querySelector('.pn-logf-lines');
      fitHeights();
      box.scrollTop = box.scrollHeight;
    } catch (err) {
      $('pn-logf-body').innerHTML = `<p class="np-empty">${esc(err.message)}</p>`;
    }
  }

  $('pn-logf-file').addEventListener('change', showLogFile);
  $('pn-logf-reload').addEventListener('click', loadLogFiles);
  $('pn-logf-download').addEventListener('click', () => {
    const name = $('pn-logf-file').value;
    if (name) location.href = 'api/files/download?path=' + encodeURIComponent('logs/' + name);
  });
  $('pn-logf-tools').addEventListener('click', (e) => {
    const b = e.target.closest('[data-logf]');
    if (!b) return;
    logf[b.dataset.logf] = b.dataset.value;
    showLogFile();
  });
  $('pn-logf-harmless').addEventListener('change', (e) => { logf.harmless = e.target.checked; showLogFile(); });
  let logfTimer = null;
  $('pn-logf-search').addEventListener('input', () => {
    clearTimeout(logfTimer);
    logfTimer = setTimeout(showLogFile, 350);
  });

  // ── Own account ────────────────────────────────────────────────────────

  function renderAccount() {
    $('pn-account-intro').textContent = me.envAdmin
      ? `You're logged in as ${me.user}, the container's admin account. Its password is set with PANEL_ADMIN_PASSWORD in the container settings, and it can do everything.`
      : `You're logged in as ${me.user}. Changing your password logs you out everywhere.`;
    $('pn-password-form').hidden = me.envAdmin;
    loadKeys();
  }

  async function loadKeys() {
    if (me.envAdmin) {
      $('pn-keys').innerHTML = '<p class="np-card-intro">The container admin logs in to SFTP with its password (PANEL_ADMIN_PASSWORD).</p>';
      $('pn-key-form').hidden = true;
      return;
    }
    $('pn-key-form').hidden = false;
    try {
      const data = await api('api/me/keys');
      $('pn-keys').innerHTML = data.keys.map((k) => `<div class="pn-role" data-key="${k.id}"><b>${esc(k.name)}</b>
        <div class="np-chips"><span class="np-chip">${esc(k.fingerprint)}</span></div>
        <small class="np-form-msg">${k.lastUsed ? 'last used ' + esc(dateTime(k.lastUsed)) : 'not used yet'}</small>
        <div class="pn-role-actions"><button type="button" class="np-btn small danger" data-key-remove>Remove</button></div></div>`).join('')
        || '<p class="np-card-intro">No keys yet.</p>';
    } catch (err) {
      $('pn-keys').textContent = err.message;
    }
  }

  $('pn-keys').addEventListener('click', async (e) => {
    if (!e.target.closest('[data-key-remove]')) return;
    try {
      await api(`api/me/keys/${e.target.closest('[data-key]').dataset.key}/delete`, {});
      loadKeys();
    } catch (err) {
      alert(err.message);
    }
  });

  $('pn-key-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('api/me/keys', { key: e.target.key.value.trim() });
      e.target.reset();
      formMsg('pn-key-msg', 'Key added.', true);
      loadKeys();
    } catch (err) {
      formMsg('pn-key-msg', err.message, false);
    }
  });

  $('pn-password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      await api('api/me/password', { current: form.current.value, password: form.password.value });
      form.reset();
      showLogin();
      $('pn-login-msg').className = 'np-form-msg ok';
      $('pn-login-msg').textContent = 'Password changed. Log in with the new one.';
    } catch (err) {
      formMsg('pn-password-msg', err.message, false);
    }
  });

  // ── Backups ────────────────────────────────────────────────────────────

  const bytes = (b) => b >= 1073741824 ? (b / 1073741824).toFixed(2) + ' GB' : b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  let backupData = null;
  let restoreName = null;

  const backupTime = (sec) => sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round(sec % 3600 / 60)} min` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${Math.max(1, sec)} s`;

  /** A running backup: phase, bar by bytes written, speed, time left, files; used on Backups and in the update steps. */
  function backupProgress(st) {
    const writing = st.bytesTotal > 0;
    const pct = writing ? Math.min(100, Math.floor(st.bytesDone / st.bytesTotal * 100)) : 0;
    const facts = writing
      ? [`${pct} %`, `${bytes(st.bytesDone)} of ${bytes(st.bytesTotal)}`,
        st.bytesPerSecond > 0 ? `${bytes(st.bytesPerSecond)}/s` : '',
        st.etaSeconds >= 0 ? `about ${backupTime(st.etaSeconds)} left` : 'working out the time left…',
        st.filesTotal ? `${st.filesDone.toLocaleString()} of ${st.filesTotal.toLocaleString()} files` : '']
      : [st.phaseSeconds ? `for ${backupTime(st.phaseSeconds)}` : ''];
    return `<div class="pn-backup-progress"><b>${esc(st.phase || 'Working…')}</b> · ${facts.filter(Boolean).map(esc).join(' · ')}
      <div class="pn-bar${writing ? '' : ' waiting'}"><span style="width:${writing ? pct : 100}%"></span></div></div>`;
  }

  async function loadBackups() {
    try {
      backupData = await api('api/backups');
    } catch (err) {
      $('pn-backup-status').textContent = err.message;
      return;
    }
    const st = backupData.status;
    const parts = [];
    if (st.running) {
      parts.push(backupProgress(st));
    } else if (st.lastError) {
      parts.push(`<span class="np-form-msg error">${esc(st.lastError)}</span>`);
    } else if (st.lastResult) {
      parts.push('Last: ' + esc(st.lastResult));
    }
    if (st.freeBytes) parts.push(`${bytes(st.freeBytes)} free on the backup disk`);
    // Each backup is about as big as the newest one, and one more is written next to them before retention runs.
    const list = backupData.backups;
    const newest = list.length ? list[0].size : 0;
    if (newest && st.freeBytes && !st.running) {
      const unpinned = list.filter((b) => !b.pinned).length;
      const more = Math.max(0, backupData.settings.keepLast - unpinned);
      const room = Math.floor(st.freeBytes / newest);
      if (room < 1) parts.push(`<span class="np-form-msg error">Not enough room for the next backup (about ${bytes(newest)})</span>`);
      else if (room <= more) parts.push(`<span class="np-form-msg error">Room for about ${room} more backup${room === 1 ? '' : 's'}, but ${backupData.settings.keepLast} are kept: lower "Backups to keep"</span>`);
    }
    $('pn-backup-status').innerHTML = parts.join(' · ');
    const manage = can('backup.manage');
    $('pn-backup-rows').innerHTML = backupData.backups.map((b) => `<tr data-backup="${esc(b.name)}">
      <td class="name">${esc(dateTime(b.time))}${b.pinned ? ' <i class="bi bi-pin-angle-fill" title="Pinned: never removed automatically"></i>' : ''}<small>${esc(b.name)}</small></td>
      <td>${esc(b.label)}</td><td class="num">${bytes(b.size)}</td><td>${esc(b.by)}</td>
      <td><div class="pn-row-actions">
        <a class="np-btn small" href="api/backups/${encodeURIComponent(b.name)}/download" download><i class="bi bi-download"></i></a>
        ${manage ? `<button type="button" class="np-btn small" data-backup-act="pin">${b.pinned ? 'Unpin' : 'Pin'}</button>
        <button type="button" class="np-btn small" data-backup-act="restore">Restore</button>
        <button type="button" class="np-btn small danger" data-backup-act="delete">Delete</button>` : ''}
      </div></td></tr>`).join('') || '<tr><td colspan="5" class="np-empty">No backups yet.</td></tr>';
    const form = $('pn-backup-settings');
    if (!form.dataset.filled) {
      form.dataset.filled = '1';
      form.keepLast.value = backupData.settings.keepLast;
      exSet = new Set(backupData.settings.exclude);
      renderExPatterns();
      loadExTree();
      Dirty.reset('backups');
    }
    $('pn-backup-form').querySelector('button').disabled = st.running;
  }

  $('pn-backup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('api/backups', { label: $('pn-backup-label').value.trim() });
      $('pn-backup-label').value = '';
      formMsg('pn-backup-msg', 'Backup started.', true);
      loadBackups();
    } catch (err) {
      formMsg('pn-backup-msg', err.message, false);
    }
  });

  $('pn-backup-rows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-backup-act]');
    if (!b) return;
    const name = b.closest('tr').dataset.backup;
    const entry = backupData.backups.find((x) => x.name === name);
    const act = b.dataset.backupAct;
    try {
      if (act === 'pin') await api(`api/backups/${encodeURIComponent(name)}/pin`, { pinned: !entry.pinned });
      if (act === 'delete') {
        if (!confirm(`Delete ${name}? This can't be undone.`)) return;
        await api(`api/backups/${encodeURIComponent(name)}/delete`, {});
      }
      if (act === 'restore') return openRestore(name);
      loadBackups();
    } catch (err) {
      alert(err.message);
    }
  });

  async function openRestore(name) {
    restoreName = name;
    $('pn-restore').hidden = false;
    $('pn-restore-title').textContent = 'Restore ' + name;
    $('pn-restore-msg').textContent = '';
    $('pn-restore-paths').value = '';
    $('pn-restore-items').textContent = 'Loading…';
    try {
      const data = await api(`api/backups/${encodeURIComponent(name)}/contents`);
      $('pn-restore-items').innerHTML = data.contents.map((c) => `<label><input type="checkbox" value="${esc(c.path)}" checked>
        <span>${esc(c.path)} <small>${c.files} file${c.files === 1 ? '' : 's'} · ${bytes(c.bytes)}</small></span></label>`).join('');
    } catch (err) {
      $('pn-restore-items').textContent = err.message;
    }
    $('pn-restore').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  $('pn-restore-cancel').addEventListener('click', () => { $('pn-restore').hidden = true; });
  $('pn-restore-go').addEventListener('click', async () => {
    const paths = $('pn-restore-paths').value.split('\n').map((l) => l.trim()).filter(Boolean);
    const only = paths.length ? paths : [...$('pn-restore-items').querySelectorAll('input:checked')].map((i) => i.value);
    if (!only.length) return formMsg('pn-restore-msg', 'Choose at least one item.', false);
    const backupFirst = $('pn-restore-safety').checked;
    if (!confirm(`Restore ${paths.length ? only.join(', ') : only.length + ' item' + (only.length === 1 ? '' : 's')} from ${restoreName}?${backupFirst ? ' The current state is backed up first.' : ' The current state is not backed up.'}`)) return;
    try {
      await api(`api/backups/${encodeURIComponent(restoreName)}/restore`, { only, backupFirst });
      $('pn-restore').hidden = true;
      loadBackups();
    } catch (err) {
      formMsg('pn-restore-msg', err.message, false);
    }
  });

  // ── What backups leave out: a folder tree with ticks, plus free patterns ──

  let exSet = new Set();
  /** A plain path ("logs/latest.log") or a whole folder ("logs/**"); everything else is a free pattern. */
  const exIsPath = (p) => /^[^*?[\]{}]+(\/\*\*)?$/.test(p);
  const exKey = (path, dir) => (dir ? path + '/**' : path);
  const exFolderOf = (p) => (p.endsWith('/**') ? p.slice(0, -3) : null);

  function renderExPatterns() {
    const free = [...exSet].filter((p) => !exIsPath(p));
    $('pn-ex-patterns').innerHTML = free.map((p) => `<span class="np-chip">${esc(p)} <button type="button" data-ex-remove="${esc(p)}" aria-label="Remove ${esc(p)}">×</button></span>`).join('')
      || '<span class="pn-hint">none</span>';
  }

  function exRow(path, entry) {
    const dir = !!entry.dir;
    return `<div class="pn-tree-node" data-path="${esc(path)}" data-dir="${dir ? 1 : ''}">
      <div class="pn-tree-row">
        ${dir ? '<button type="button" class="pn-tree-caret" aria-label="Open folder"><i class="bi bi-chevron-right"></i></button>' : '<span class="pn-tree-caret"></span>'}
        <label><input type="checkbox" data-ex="${esc(path)}"> <i class="bi ${dir ? 'bi-folder-fill' : 'bi-file-earmark'}"></i> ${esc(entry.name)}</label>
      </div>
      ${dir ? '<div class="pn-tree-children" hidden></div>' : ''}
    </div>`;
  }

  async function exLoad(container, path) {
    try {
      const data = await api('api/files/list?path=' + encodeURIComponent(path));
      const entries = [...data.entries].sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name));
      container.innerHTML = entries.map((e) => exRow((path ? path + '/' : '') + e.name, e)).join('') || '<div class="pn-hint pn-tree-empty">empty</div>';
      container.dataset.loaded = '1';
      exRefresh();
    } catch (err) {
      container.innerHTML = `<div class="pn-hint">${esc(err.message)}${!can('files.read') ? ' (browsing needs the Files permission; patterns still work)' : ''}</div>`;
    }
  }

  function loadExTree() {
    exLoad($('pn-ex-tree'), '');
  }

  /** Ticks: own pattern = ticked; inside a ticked folder = ticked and greyed; something inside left out = half. */
  function exRefresh() {
    const folders = [...exSet].map(exFolderOf).filter((f) => f !== null);
    $('pn-ex-tree').querySelectorAll('[data-ex]').forEach((box) => {
      const node = box.closest('.pn-tree-node');
      const path = box.dataset.ex;
      const dir = !!node.dataset.dir;
      const inherited = folders.some((f) => path.startsWith(f + '/'));
      box.checked = inherited || exSet.has(exKey(path, dir));
      box.disabled = inherited;
      box.indeterminate = !box.checked && dir && [...exSet].some((p) => exIsPath(p) && p.startsWith(path + '/'));
      node.classList.toggle('excluded', box.checked);
    });
  }

  $('pn-ex-tree').addEventListener('click', (e) => {
    const caret = e.target.closest('button.pn-tree-caret');
    if (!caret) return;
    const node = caret.closest('.pn-tree-node');
    const kids = node.querySelector(':scope > .pn-tree-children');
    kids.hidden = !kids.hidden;
    node.classList.toggle('open', !kids.hidden);
    if (!kids.hidden && !kids.dataset.loaded) exLoad(kids, node.dataset.path);
  });
  $('pn-ex-tree').addEventListener('change', (e) => {
    const box = e.target.closest('[data-ex]');
    if (!box) return;
    const path = box.dataset.ex;
    const dir = !!box.closest('.pn-tree-node').dataset.dir;
    if (box.checked) {
      // A whole folder replaces what was ticked inside it.
      if (dir) [...exSet].forEach((p) => { if (exIsPath(p) && p.startsWith(path + '/')) exSet.delete(p); });
      exSet.add(exKey(path, dir));
    } else {
      exSet.delete(exKey(path, dir));
    }
    exRefresh();
  });
  $('pn-ex-patterns').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ex-remove]');
    if (!b) return;
    exSet.delete(b.dataset.exRemove);
    renderExPatterns();
    exRefresh();
  });
  $('pn-ex-add').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const v = e.target.value.trim().replace(/^\/+/, '');
    if (!v) return;
    exSet.add(v);
    e.target.value = '';
    renderExPatterns();
    exRefresh();
  });

  $('pn-backup-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    try {
      const res = await api('api/backups/settings', {
        keepLast: Number(form.keepLast.value),
        exclude: [...exSet],
      });
      formMsg('pn-backup-settings-msg', res.deleted.length ? `Saved. ${res.deleted.length} old backup(s) removed.` : 'Saved.', true);
      loadBackups();
    } catch (err) {
      formMsg('pn-backup-settings-msg', err.message, false);
    }
  });

  // ── Scheduled tasks ────────────────────────────────────────────────────

  let scheduleData = null;
  const STEP_LABELS = { restart: 'Restart', stop: 'Stop the server', start: 'Start the server', backup: 'Backup', command: 'Console command', say: 'Chat message', wait: 'Wait', trim: 'Reset the outer wilds', pregen: 'Pregenerate',
    cleanup: 'Clean up', maintenance: 'Maintenance mode' };

  async function loadSchedule() {
    try {
      scheduleData = await api('api/schedule');
    } catch (err) {
      $('pn-task-list').textContent = err.message;
      return;
    }
    $('pn-zone').textContent = scheduleData.zone;
    loadModTasks();
    const manage = can('schedule.manage');
    $('pn-task-list').innerHTML = scheduleData.tasks.map(({ task, next, last, running }) => `<div class="pn-task ${task.enabled ? '' : 'off'}" data-task="${esc(task.id)}">
      <div><b>${esc(task.name)}</b>
        <small>${esc(whenText(task))} · ${esc(task.steps.map(stepText).join(' → '))}</small>
        <small>${running ? `<span class="good">Running: ${esc(running)}</span>` : task.enabled ? 'Next: ' + esc(next ? dateTime(next) : '–') : 'Off'}${last ? ` · last run ${esc(dateTime(last.time))}: <span class="${last.ok ? 'good' : 'bad'}">${esc(last.message)}</span>` : ''}</small>
      </div>
      ${manage ? `<div class="pn-row-actions">
        <button type="button" class="np-btn small" data-task-act="run" ${running ? 'disabled' : ''}>Run now</button>
        <button type="button" class="np-btn small" data-task-act="toggle">${task.enabled ? 'Turn off' : 'Turn on'}</button>
        <button type="button" class="np-btn small" data-task-act="edit">Edit</button>
        <button type="button" class="np-btn small danger" data-task-act="delete">Delete</button></div>` : ''}
    </div>`).join('') || '<p class="np-empty">No scheduled tasks yet.</p>';
  }

  // ── Tasks still in the mod's own schedule ──

  let modTasks = [];

  async function loadModTasks() {
    if (!can('dashboard.view')) return;
    try {
      modTasks = (await api('dashboard/api/schedule')).tasks || [];
    } catch (e) {
      modTasks = [];
    }
    $('pn-modtasks').hidden = !modTasks.length;
    const manage = can('schedule.manage');
    $('pn-modtask-list').innerHTML = modTasks.map((t) => {
      const conv = convertModTask(t);
      const when = t.repeat === 'interval' ? `every ${t.every} min` : t.repeat === 'once' ? `once on ${t.date} ${t.time}`
        : t.repeat === 'after' ? 'after another task' : t.repeat === 'weekly' ? `${t.time} on ${(t.days || []).map((d) => (scheduleData ? scheduleData.days[d - 1] : d)).join(', ')}` : `${t.time} daily`;
      return `<div class="pn-task ${t.enabled ? '' : 'off'}" data-modtask="${esc(t.id)}">
        <div><b>${esc(t.name || (t.commands || [])[0] || 'Task')}</b>
          <small>${esc(when)} · ${esc((t.commands || []).join(' → '))}</small>
          ${conv.error ? `<small>${esc(conv.error)}</small>` : ''}</div>
        ${manage && !conv.error ? '<div class="pn-row-actions"><button type="button" class="np-btn small primary" data-modtask-move>Move to the panel</button></div>' : ''}
      </div>`;
    }).join('');
  }

  /** A mod task as a panel task: commands become command steps, "wait" lines and pauses become waits. */
  function convertModTask(t) {
    if (t.repeat === 'once') return { error: 'Runs once, so it stays in the mod.' };
    if (t.repeat === 'after') return { error: 'Follows another task, so it stays in the mod.' };
    const steps = [];
    (t.commands || []).forEach((c, i) => {
      const line = c.trim().replace(/^\//, '');
      const wait = line.match(/^wait\s+(\d+)\s*([smh]?)$/i);
      if (wait) {
        const n = Number(wait[1]) * ({ s: 1, m: 60, h: 3600 }[wait[2].toLowerCase()] || 1);
        steps.push({ type: 'wait', seconds: Math.max(1, Math.min(3600, n)) });
      } else if (line) {
        if (i > 0 && t.pause > 0 && steps.length && steps[steps.length - 1].type !== 'wait') steps.push({ type: 'wait', seconds: Math.min(3600, t.pause) });
        steps.push({ type: 'command', text: line });
      }
    });
    if (!steps.length) return { error: 'Has no commands.' };
    const task = { name: (t.name || steps[0].text || 'Task').slice(0, 60), enabled: !!t.enabled, steps };
    if (t.repeat === 'interval') Object.assign(task, { when: 'interval', everyMinutes: Math.max(1, Math.min(10080, t.every || 60)) });
    else Object.assign(task, { when: 'daily', times: [t.time || '04:00'], days: t.repeat === 'weekly' ? (t.days || []) : [] });
    return { task };
  }

  $('pn-modtask-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-modtask-move]');
    if (!b) return;
    const id = b.closest('[data-modtask]').dataset.modtask;
    const t = modTasks.find((x) => x.id === id);
    const conv = t && convertModTask(t);
    if (!conv || conv.error) return;
    b.disabled = true;
    try {
      await api('api/schedule', conv.task);
      await modPost('api/schedule/delete', { id });
      loadSchedule();
    } catch (err) {
      alert(err.message);
      b.disabled = false;
    }
  });

  function whenText(t) {
    if (t.when === 'interval') return t.everyMinutes % 60 === 0 ? `every ${t.everyMinutes / 60} h` : `every ${t.everyMinutes} min`;
    const days = t.days.length && t.days.length < 7 ? ' on ' + t.days.map((d) => scheduleData.days[d - 1]).join(', ') : ' daily';
    return t.times.join(', ') + days;
  }

  function stepText(s) {
    switch (s.type) {
      case 'restart': return s.minutes ? `restart after ${s.minutes} min countdown` : 'restart';
      case 'command': return '/' + s.text.replace(/^\//, '');
      case 'say': return `say "${s.text}"`;
      case 'wait': return `wait ${s.seconds} s`;
      case 'backup': return 'backup' + (s.text ? ` (${s.text})` : '');
      case 'trim': return (s.minutes ? `reset the outer wilds after ${s.minutes} min countdown` : 'reset the outer wilds') + (s.backup ? ' (backup first)' : '');
      case 'pregen': return s.text === 'all' ? 'pregenerate everything' : 'pregenerate the outer wilds';
      case 'cleanup': return s.text === 'excess' ? 'remove mobs over their limit' : (s.text || '').startsWith('excess') ? `remove mobs over ${s.text.split(':')[1]} per chunk` : 'clear dropped items';
      case 'maintenance': return s.text === 'off' ? 'maintenance off' : 'maintenance on';
      default: return STEP_LABELS[s.type].toLowerCase();
    }
  }

  $('pn-task-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-task-act]');
    if (!b) return;
    const id = b.closest('.pn-task').dataset.task;
    const task = scheduleData.tasks.find((x) => x.task.id === id).task;
    try {
      switch (b.dataset.taskAct) {
        case 'run': await api(`api/schedule/${id}/run`, {}); break;
        case 'toggle': await api('api/schedule', Object.assign({}, task, { enabled: !task.enabled })); break;
        case 'edit': return openTask(task);
        case 'delete':
          if (!confirm(`Delete the task "${task.name}"?`)) return;
          await api(`api/schedule/${id}/delete`, {});
          break;
      }
      loadSchedule();
    } catch (err) {
      alert(err.message);
    }
  });

  let editingTask = null;

  function openTask(task) {
    editingTask = task;
    const form = $('pn-task-form');
    form.hidden = false;
    $('pn-task-title').textContent = task.id ? 'Edit ' + task.name : 'New task';
    $('pn-task-msg').textContent = '';
    form.name.value = task.name || '';
    form.when.value = task.when || 'daily';
    form.times.value = (task.times || []).join(', ');
    form.everyMinutes.value = task.everyMinutes || 60;
    form.enabled.checked = task.enabled !== false;
    $('pn-task-days').innerHTML = scheduleData.days.map((d, i) => `<label><input type="checkbox" value="${i + 1}" ${(task.days || []).includes(i + 1) ? 'checked' : ''}> ${esc(d)}</label>`).join('');
    renderSteps(task.steps || []);
    showWhen();
    form.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function showWhen() {
    const when = $('pn-task-form').when.value;
    document.querySelectorAll('#pn-task-form .pn-when').forEach((el) => { el.hidden = el.dataset.when !== when; });
  }

  function stepRow(s) {
    const opts = Object.entries(STEP_LABELS).map(([k, l]) => `<option value="${k}" ${k === s.type ? 'selected' : ''}>${l}</option>`).join('');
    let fields = '';
    if (s.type === 'restart') fields = `<span>after a countdown of</span><input type="number" data-f="minutes" min="0" max="60" value="${s.minutes ?? 5}"><span>min, message</span>
      <input type="text" data-f="text" value="${esc(s.text || '')}" placeholder="The server restarts in {time}.">`;
    if (s.type === 'command') fields = `<input type="text" data-f="text" value="${esc(s.text || '')}" placeholder="e.g. save-all">`;
    if (s.type === 'say') fields = `<input type="text" data-f="text" value="${esc(s.text || '')}" placeholder="Message to everyone online">`;
    if (s.type === 'backup') fields = `<input type="text" data-f="text" value="${esc(s.text || '')}" placeholder="Note (optional)">`;
    if (s.type === 'trim') fields = `<span>stops the server after a countdown of</span><input type="number" data-f="minutes" min="0" max="60" value="${s.minutes ?? 5}"><span>min, trims outside the soft borders, starts it again; message</span>
      <input type="text" data-f="text" value="${esc(s.text || '')}" placeholder="The outer wilds reset in {time}.">
      <label class="np-check"><input type="checkbox" data-f="backup" ${s.backup ? 'checked' : ''}> back up first</label>`;
    if (s.type === 'pregen') fields = `<select data-f="text"><option value="wilds" ${s.text !== 'all' ? 'selected' : ''}>only the outer wilds</option><option value="all" ${s.text === 'all' ? 'selected' : ''}>everything up to the hard border</option></select>`
      + ((m) => `<select data-f="mode"><option value="slow" ${m === 'slow' ? 'selected' : ''}>slow down while players are online</option><option value="pause" ${m === 'pause' ? 'selected' : ''}>pause while players are online</option><option value="full" ${m === 'full' ? 'selected' : ''}>full speed even with players online</option></select>`)(s.mode || 'slow') + `<span>(dimensions with Pregen on, World tab)</span>`;
    if (s.type === 'wait') fields = `<input type="number" data-f="seconds" min="1" max="3600" value="${s.seconds ?? 30}"><span>seconds</span>`;
    if (s.type === 'cleanup') {
      const caps = [8, 16, 24, 32, 48, 64];
      const cur = (s.text || 'items').startsWith('excess') ? s.text : 'items';
      fields = `<select data-f="text"><option value="items" ${cur === 'items' ? 'selected' : ''}>clear dropped items and XP</option><option value="excess" ${cur === 'excess' ? 'selected' : ''}>remove mobs over their limit (Tuning → Mob limits)</option>${caps.map((n) => `<option value="excess:${n}" ${cur === 'excess:' + n ? 'selected' : ''}>remove mobs over ${n} of one kind per chunk</option>`).join('')}</select>
        <span>warn in chat</span><input type="number" data-f="seconds" min="0" max="600" value="${s.seconds ?? 30}"><span>seconds before (items only)</span>`;
    }
    if (s.type === 'maintenance') fields = `<select data-f="text"><option value="on" ${s.text !== 'off' ? 'selected' : ''}>switch on (staff only)</option><option value="off" ${s.text === 'off' ? 'selected' : ''}>switch off</option></select><span>(settings under Settings → Server → Maintenance)</span>`;
    // Variables for chat texts: click one to put it into the message.
    const vars = ['say', 'restart', 'trim'].includes(s.type) ? `<div class="pn-vars">${(s.type === 'say' ? [] : [['{time}', 'time left']])
      .concat([['{player}', "reader's name"], ['{online}', 'everyone online'], ['{clock}', 'time now'], ['{date}', 'date'], ['&a', 'green'], ['&c', 'red'], ['&e', 'yellow'], ['&l', 'bold'], ['&r', 'reset']])
      .map(([v, l]) => `<button type="button" class="pn-var" data-var="${v}" title="${l}">${v}<small>${l}</small></button>`).join('')}</div>` : '';
    return `<div class="pn-step"><select data-f="type">${opts}</select>${fields}<button type="button" class="np-btn small" data-step-remove title="Remove"><i class="bi bi-x-lg"></i></button>${vars}</div>`;
  }

  function renderSteps(steps) {
    $('pn-steps').innerHTML = steps.map(stepRow).join('');
  }

  function readSteps() {
    return [...$('pn-steps').children].map((row) => {
      const s = { type: row.querySelector('[data-f="type"]').value, text: '', minutes: 5, seconds: 30 };
      row.querySelectorAll('input[data-f], select[data-f]:not([data-f="type"])').forEach((i) => { s[i.dataset.f] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? Number(i.value) : i.value.trim(); });
      return s;
    });
  }

  $('pn-steps').addEventListener('change', (e) => {
    if (e.target.dataset.f !== 'type') return;
    const steps = readSteps();
    renderSteps(steps);
  });
  $('pn-steps').addEventListener('click', (e) => {
    const v = e.target.closest('[data-var]');
    if (v) {
      const input = v.closest('.pn-step').querySelector('input[data-f="text"]');
      if (!input) return;
      // A countdown starts from its default text, so a variable is added to it rather than replacing it.
      if (!input.value && /\{time\}/.test(input.placeholder)) input.value = input.placeholder;
      const at = input.selectionStart ?? input.value.length;
      input.setRangeText(v.dataset.var, at, input.selectionEnd ?? at, 'end');
      input.focus();
      return;
    }
    if (!e.target.closest('[data-step-remove]')) return;
    e.target.closest('.pn-step').remove();
  });
  $('pn-step-add').addEventListener('click', () => {
    $('pn-steps').insertAdjacentHTML('beforeend', stepRow({ type: 'command', text: '' }));
  });
  $('pn-task-form').when.addEventListener('change', showWhen);
  $('pn-task-cancel').addEventListener('click', () => { $('pn-task-form').hidden = true; });
  $('pn-task-new').addEventListener('click', () => openTask({ name: '', when: 'daily', times: ['04:00'], days: [], steps: [] }));
  document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.preset === 'restart') {
      openTask({ name: 'Daily restart', when: 'daily', times: ['04:00'], days: [], steps: [
        { type: 'backup', text: 'before restart' },
        { type: 'restart', minutes: 5, text: '' },
      ] });
    } else if (b.dataset.preset === 'wilds') {
      openTask({ name: 'Weekly outer wilds reset', when: 'daily', times: ['05:00'], days: [1], steps: [
        { type: 'trim', minutes: 5, text: '' },
        { type: 'pregen', text: 'wilds' },
      ] });
    } else {
      openTask({ name: 'Backup every 6 hours', when: 'interval', everyMinutes: 360, steps: [{ type: 'backup', text: 'scheduled' }] });
    }
  }));

  $('pn-task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const task = {
      id: editingTask && editingTask.id ? editingTask.id : null,
      name: form.name.value.trim(),
      enabled: form.enabled.checked,
      when: form.when.value,
      times: form.times.value.split(',').map((t) => t.trim()).filter(Boolean).map((t) => t.length === 4 ? '0' + t : t),
      days: [...$('pn-task-days').querySelectorAll('input:checked')].map((i) => Number(i.value)),
      everyMinutes: Number(form.everyMinutes.value),
      steps: readSteps(),
    };
    try {
      await api('api/schedule', task);
      form.hidden = true;
      loadSchedule();
    } catch (err) {
      formMsg('pn-task-msg', err.message, false);
    }
  });

  // ── Editor window (files and configs) ──────────────────────────────────

  /** Opens a file in the editor window (editor.html); one window per file. */
  function openEditor(path) {
    const url = 'editor.html#' + encodeURIComponent(path);
    const w = window.open(url, 'ncc-edit-' + path.replace(/[^\w]/g, '_'), 'popup,width=1100,height=820');
    if (!w) window.open(url, '_blank');
    else w.focus();
  }

  // The editor window tells the panel when it saved, so the file list shows the new size and time.
  if ('BroadcastChannel' in window) {
    new BroadcastChannel('ncc-files').onmessage = () => { if (activeTab === 'files') loadFiles(); };
  }

  // ── Files ──────────────────────────────────────────────────────────────

  let cwd = '';
  let fileData = null;

  async function loadFiles(path) {
    if (path !== undefined) cwd = path;
    try {
      fileData = await api('api/files/list?path=' + encodeURIComponent(cwd));
    } catch (err) {
      $('pn-files-msg').className = 'np-form-msg error';
      $('pn-files-msg').textContent = err.message;
      return;
    }
    cwd = fileData.path;
    const parts = cwd ? cwd.split('/') : [];
    $('pn-crumbs').innerHTML = `<button type="button" data-crumb=""><i class="bi bi-hdd"></i> server</button>`
      + parts.map((p, i) => `<span>/</span><button type="button" data-crumb="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</button>`).join('');
    const running = $('pn-state-text').textContent === 'Running' || $('pn-state-text').textContent === 'Starting…';
    const write = can('files.write');
    $('pn-file-rows').innerHTML = (cwd ? `<tr><td></td><td class="name"><button type="button" data-open="${esc(parts.slice(0, -1).join('/'))}" data-dir="1"><i class="bi bi-arrow-90deg-up"></i>..</button></td><td></td><td></td><td></td></tr>` : '')
      + fileData.entries.map((f) => {
        const path = (cwd ? cwd + '/' : '') + f.name;
        const locked = running && (path === fileData.world || path.startsWith(fileData.world + '/'));
        const icon = f.dir ? 'bi-folder-fill' : /\.(zip|jar)$/i.test(f.name) ? 'bi-file-zip' : /\.(json5?|toml|ya?ml|properties|txt|cfg|conf|ini|mcfunction|log)$/i.test(f.name) ? 'bi-file-text' : 'bi-file-earmark';
        return `<tr data-path="${esc(path)}" data-dir="${f.dir ? 1 : ''}" class="${locked ? 'locked' : ''}">
          <td class="pn-check">${write ? `<input type="checkbox" data-select aria-label="Select ${esc(f.name)}">` : ''}</td>
          <td class="name"><button type="button" data-open="${esc(path)}" data-dir="${f.dir ? 1 : ''}"><i class="bi ${icon}"></i>${esc(f.name)}</button></td>
          <td class="num">${f.dir ? '' : bytes(f.size)}</td><td>${esc(dateTime(f.time))}</td>
          <td><div class="pn-row-actions">
            <a class="np-btn small" href="api/files/download?path=${encodeURIComponent(path)}" title="${f.dir ? 'Download as zip' : 'Download'}"><i class="bi bi-download"></i></a>
            ${write ? `<button type="button" class="np-btn small" data-file-act="rename" title="Rename or move"><i class="bi bi-pencil"></i></button>
            <button type="button" class="np-btn small" data-file-act="copy" title="Copy"><i class="bi bi-files"></i></button>
            ${/\.zip$/i.test(f.name) ? '<button type="button" class="np-btn small" data-file-act="unzip" title="Extract here"><i class="bi bi-box-arrow-up"></i></button>' : ''}
            <button type="button" class="np-btn small danger" data-file-act="delete" title="Delete"><i class="bi bi-trash"></i></button>` : ''}
          </div></td></tr>`;
      }).join('');
    $('pn-select-all').checked = false;
    updateSelection();
  }

  function selected() {
    return [...$('pn-file-rows').querySelectorAll('[data-select]:checked')].map((c) => c.closest('tr').dataset.path);
  }

  function updateSelection() {
    const n = selected().length;
    $('pn-zip-selected').disabled = !n;
    $('pn-download-selected').disabled = !n;
    $('pn-delete-selected').disabled = !n;
  }

  function filesNote(t, ok) {
    $('pn-files-msg').className = 'np-form-msg ' + (ok ? 'ok' : 'error');
    $('pn-files-msg').textContent = t;
  }

  $('pn-crumbs').addEventListener('click', (e) => { const b = e.target.closest('[data-crumb]'); if (b) loadFiles(b.dataset.crumb); });
  $('pn-file-rows').addEventListener('change', updateSelection);
  $('pn-select-all').addEventListener('change', () => {
    $('pn-file-rows').querySelectorAll('[data-select]').forEach((c) => { c.checked = $('pn-select-all').checked; });
    updateSelection();
  });

  /** One action on one file or folder; used by the row buttons and the right-click menu. */
  async function fileAction(act, path, isDir) {
    const name = path.split('/').pop();
    try {
      switch (act) {
        case 'open':
          if (isDir) return loadFiles(path);
          return openEditor(path);
        case 'download':
          location.href = 'api/files/download?path=' + encodeURIComponent(path);
          return;
        case 'rename': {
          const to = prompt('New name or path (relative to the server folder):', path);
          if (!to || to === path) return;
          await api('api/files/move', { from: path, to });
          break;
        }
        case 'copy': {
          const to = prompt('Copy to (relative to the server folder):', path.replace(/(\.[^./]+)?$/, ' copy$1'));
          if (!to) return;
          const { job } = await api('api/files/copy', { from: path, to });
          await awaitJob(job, (t) => filesNote(t || 'Copying…', true));
          filesNote('Copied.', true);
          break;
        }
        case 'zip': {
          const to = prompt('Name of the zip file:', path + '.zip');
          if (!to) return;
          const { job } = await api('api/files/zip', { paths: [path], to });
          loadFiles();
          await awaitJob(job, (t) => filesNote(t || 'Packing…', true));
          filesNote('Zip ready.', true);
          break;
        }
        case 'unzip': {
          const { job } = await api('api/files/unzip', { path });
          const res = await awaitJob(job, (t) => filesNote(t || 'Unpacking…', true));
          filesNote(`Extracted ${res.files} files.`, true);
          break;
        }
        case 'copypath':
          await navigator.clipboard.writeText(path);
          filesNote(`Copied “${path}”.`, true);
          return;
        case 'delete':
          if (!confirm(`Delete ${name}? It stays in .panel-trash for 7 days (heap dumps and files of 1 GB or more are deleted for good).`)) return;
          await api('api/files/delete', { paths: [path] });
          loadTrash();
          break;
        default:
          return;
      }
      loadFiles();
    } catch (err) {
      filesNote(err.message, false);
    }
  }

  $('pn-file-rows').addEventListener('click', (e) => {
    const open = e.target.closest('[data-open]');
    if (open) return fileAction('open', open.dataset.open, !!open.dataset.dir);
    const b = e.target.closest('[data-file-act]');
    if (!b) return;
    const row = b.closest('tr');
    fileAction(b.dataset.fileAct, row.dataset.path, !!row.dataset.dir);
  });

  // ── Right-click menu on files and folders ──
  let fileMenu = null;

  function closeFileMenu() {
    if (fileMenu) fileMenu.remove();
    fileMenu = null;
  }

  $('pn-file-rows').addEventListener('contextmenu', (e) => {
    const row = e.target.closest('tr[data-path]');
    if (!row) return;
    e.preventDefault();
    closeFileMenu();
    const path = row.dataset.path;
    const isDir = !!row.dataset.dir;
    const write = can('files.write') && !row.classList.contains('locked');
    const items = [
      ['open', isDir ? 'bi-folder2-open' : 'bi-pencil-square', isDir ? 'Open' : 'Open in editor'],
      ['download', 'bi-download', isDir ? 'Download as zip' : 'Download'],
      ['copypath', 'bi-clipboard', 'Copy path'],
      null,
      ...(write ? [
        ['rename', 'bi-input-cursor-text', 'Rename or move'],
        ['copy', 'bi-files', 'Duplicate'],
        ['zip', 'bi-file-zip', 'Zip'],
        ...(/\.zip$/i.test(path) ? [['unzip', 'bi-box-arrow-up', 'Extract here']] : []),
        null,
        ['delete', 'bi-trash', 'Delete', 'danger'],
      ] : []),
    ];
    fileMenu = document.createElement('div');
    fileMenu.className = 'pn-menu';
    fileMenu.setAttribute('role', 'menu');
    fileMenu.innerHTML = `<div class="pn-menu-title">${esc(path.split('/').pop())}</div>` + items.filter((it, i, arr) => it || (i > 0 && arr[i - 1] && i < arr.length - 1))
      .map((it) => (it ? `<button type="button" role="menuitem" class="${it[3] || ''}" data-menu="${it[0]}"><i class="bi ${it[1]}"></i>${it[2]}</button>` : '<hr>')).join('');
    document.body.appendChild(fileMenu);
    const r = fileMenu.getBoundingClientRect();
    fileMenu.style.left = Math.min(e.clientX, window.innerWidth - r.width - 8) + 'px';
    fileMenu.style.top = Math.min(e.clientY, window.innerHeight - r.height - 8) + 'px';
    fileMenu.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-menu]');
      if (!b) return;
      closeFileMenu();
      fileAction(b.dataset.menu, path, isDir);
    });
    fileMenu.querySelector('button').focus();
  });
  document.addEventListener('click', (e) => { if (fileMenu && !fileMenu.contains(e.target)) closeFileMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFileMenu(); });
  window.addEventListener('scroll', closeFileMenu, true);
  window.addEventListener('blur', closeFileMenu);

  $('pn-newfile').addEventListener('click', async () => {
    const name = prompt('File name (e.g. notes.txt or config/mymod.json):');
    if (!name) return;
    const path = name.includes('/') && !name.startsWith('./') ? name.replace(/^\/+/, '') : (cwd ? cwd + '/' : '') + name.replace(/^\.\//, '');
    if (fileData && fileData.entries.some((f) => (cwd ? cwd + '/' : '') + f.name === path)) return filesNote(`${path} already exists.`, false);
    try {
      // Empty files don't pass the JSON/TOML check yet; they're filled in the editor.
      await api('api/files/write', { path, text: '', force: true });
      loadFiles();
      openEditor(path);
    } catch (err) {
      filesNote(err.message, false);
    }
  });

  $('pn-mkdir').addEventListener('click', async () => {
    const name = prompt('Folder name:');
    if (!name) return;
    try {
      await api('api/files/mkdir', { path: (cwd ? cwd + '/' : '') + name });
      loadFiles();
    } catch (err) {
      filesNote(err.message, false);
    }
  });

  async function loadTrash() {
    if (!can('files.write')) return;
    try {
      const { bytes: size } = await api('api/files/trash');
      $('pn-trash-size').textContent = size ? `Trash: ${bytes(size)}` : 'The trash is empty.';
      $('pn-trash-empty').hidden = !size;
    } catch (err) {
      $('pn-trash-size').textContent = err.message;
    }
  }
  $('pn-trash-empty').addEventListener('click', async () => {
    if (!confirm(`Delete everything in .panel-trash for good? (${$('pn-trash-size').textContent.replace('Trash: ', '')})`)) return;
    try {
      await api('api/files/trash/empty', {});
      formMsg('pn-hk-msg', 'Trash emptied.', true);
    } catch (err) {
      formMsg('pn-hk-msg', err.message, false);
    }
    loadTrash();
  });

  // ── Server → Clean up: leftovers ─────────────────────────────────────

  const HK_KINDS = {
    leftover: ['bi-puzzle', 'Leftovers of removed mods'],
    disabled: ['bi-toggle-off', 'Turned-off mods and packs'],
    updates: ['bi-clock-history', 'Old update files'],
    bak: ['bi-file-earmark-diff', 'Earlier versions from the file editor (.bak)'],
    dimension: ['bi-globe2', 'Dimensions the server no longer has'],
    scoreboard: ['bi-list-ol', 'Scoreboard objectives'],
    storage: ['bi-database', 'Command storage'],
    savedata: ['bi-hdd', 'Saved data of removed mods'],
    packlist: ['bi-box-seam', "level.dat's list of data packs"],
  };
  let hkItems = [];

  async function loadLeftovers() {
    formMsg('pn-hk-msg', 'Looking…', true);
    try {
      const data = await api('api/cleanup/scan');
      hkItems = data.items;
      $('pn-hk-dims').textContent = 'World data (dimensions, scoreboard objectives, command storage, saved data, level.dat\'s pack list) is listed when no mod, data pack or config mentions it any more and no installed mod has its namespace as mod id. Entries inside a file (an objective with its scores, a storage id, a pack in level.dat, a dimension in world_gen_settings.dat) are taken out of it; a copy of the file as it was goes to the trash.';
      formMsg('pn-hk-msg', hkItems.length ? `${hkItems.length} found, ${bytes(hkItems.reduce((n, i) => n + Math.max(0, i.size), 0))} together.` : 'Nothing to clean up.', true);
    } catch (err) {
      hkItems = [];
      formMsg('pn-hk-msg', err.message, false);
    }
    const write = can('files.write');
    $('pn-hk-groups').innerHTML = Object.entries(HK_KINDS).map(([kind, [icon, title]]) => {
      const list = hkItems.filter((i) => i.kind === kind);
      if (!list.length) return '';
      return `<h4 class="pn-subhead pn-hk-head"><i class="bi ${icon}"></i> ${esc(title)} <small>${list.length} · ${bytes(list.reduce((n, i) => n + Math.max(0, i.size), 0))}</small></h4>
        <div class="np-table-wrap"><table class="np-table pn-file-table pn-hk-table">
          <thead><tr><th class="pn-check">${write ? `<input type="checkbox" data-hk-all="${kind}" aria-label="Select all ${esc(title)}">` : ''}</th><th>Path</th><th class="num">Size</th><th>Changed</th></tr></thead>
          <tbody>${list.map((i) => `<tr><td class="pn-check">${write ? `<input type="checkbox" data-hk="${esc(i.path)}" data-kind="${kind}">` : ''}</td>
            <td class="name"><code>${esc(i.path)}</code><small>${esc(i.note)}</small></td><td class="num">${i.size < 0 ? 'entry' : bytes(i.size)}</td><td>${i.time ? esc(dateTime(i.time)) : ''}</td></tr>`).join('')}</tbody>
        </table></div>`;
    }).join('');
    hkChosen();
  }

  function hkChosen() {
    const picked = [...$('pn-hk-groups').querySelectorAll('[data-hk]:checked')].map((c) => c.dataset.hk);
    const size = hkItems.filter((i) => picked.includes(i.path)).reduce((n, i) => n + Math.max(0, i.size), 0);
    $('pn-hk-trash').disabled = !picked.length;
    $('pn-hk-chosen').textContent = picked.length ? `${picked.length} chosen, ${bytes(size)}` : '';
    return picked;
  }

  $('pn-hk-groups').addEventListener('change', (e) => {
    const all = e.target.closest('[data-hk-all]');
    if (all) $('pn-hk-groups').querySelectorAll(`[data-kind="${all.dataset.hkAll}"]`).forEach((c) => { c.checked = all.checked; });
    hkChosen();
  });
  $('pn-hk-scan').addEventListener('click', loadLeftovers);
  $('pn-hk-trash').addEventListener('click', async () => {
    const paths = hkChosen();
    if (!paths.length || !confirm(`Move ${paths.length} item${paths.length === 1 ? '' : 's'} to the trash? They stay there for 7 days (heap dumps and files of 1 GB or more are deleted for good).`)) return;
    try {
      const r = await api('api/cleanup/trash', { paths });
      const parts = [];
      if (r.trashed.length) parts.push(`${r.trashed.length} moved to the trash`);
      if (r.edited.length) parts.push(`${r.edited.length} taken out of their files (copies of the files in the trash)`);
      if (r.deletedForGood.length) parts.push(`${r.deletedForGood.length} deleted for good (too big for the trash)`);
      if (r.failed.length) parts.push(`not moved: ${r.failed.join(', ')}`);
      await loadLeftovers();
      formMsg('pn-hk-msg', parts.join('; ') || 'Nothing moved.', !r.failed.length);
    } catch (err) {
      formMsg('pn-hk-msg', err.message, false);
    }
    loadTrash();
  });

  $('pn-delete-selected').addEventListener('click', async () => {
    const paths = selected();
    if (!confirm(`Delete ${paths.length} item${paths.length === 1 ? '' : 's'}? They stay in .panel-trash for 7 days (heap dumps and files of 1 GB or more are deleted for good).`)) return;
    try {
      await api('api/files/delete', { paths });
      loadFiles();
      loadTrash();
    } catch (err) {
      filesNote(err.message, false);
    }
  });

  $('pn-download-selected').addEventListener('click', () => {
    const paths = selected();
    if (paths.length) location.href = 'api/files/download?' + paths.map((p) => 'paths=' + encodeURIComponent(p)).join('&');
  });
  $('pn-zip-selected').addEventListener('click', async () => {
    const paths = selected();
    const to = prompt('Name of the zip file:', (cwd ? cwd + '/' : '') + (paths.length === 1 ? paths[0].split('/').pop() : 'files') + '.zip');
    if (!to) return;
    try {
      const { job } = await api('api/files/zip', { paths, to });
      loadFiles();
      await awaitJob(job, (t) => filesNote(t || 'Packing…', true));
      filesNote('Zip ready.', true);
      loadFiles();
    } catch (err) {
      filesNote(err.message, false);
    }
  });

  /**
   * Uploads run in the background with a progress box on every tab, one batch after another, so the
   * Files tab (or any other) can be left meanwhile. Dropped folders keep their structure.
   */
  const uploadQueue = [];
  let uploading = null;

  function uploadBox() {
    let box = $('pn-uploads');
    if (!box) {
      box = document.createElement('div');
      box.id = 'pn-uploads';
      box.className = 'pn-uploads';
      box.setAttribute('role', 'status');
      document.body.appendChild(box);
    }
    return box;
  }

  function showUploads(pct) {
    const box = uploadBox();
    if (!uploading) {
      box.remove();
      return;
    }
    const n = uploading.files.length;
    const waiting = uploadQueue.reduce((sum, b) => sum + b.files.length, 0);
    box.innerHTML = `<b>Uploading ${n} file${n === 1 ? '' : 's'} to /${esc(uploading.dir)}</b> · ${pct}%
      <div class="pn-bar"><span style="width:${pct}%"></span></div>
      <small>${esc(uploading.files.slice(0, 3).map((f) => f.path).join(', '))}${n > 3 ? ` and ${n - 3} more` : ''}${waiting ? ` · ${waiting} more waiting` : ''}</small>`;
  }

  /** entries: [{ file, path }] with path relative to dir (folders included). */
  function upload(entries, overwrite, dir = cwd) {
    if (!entries.length) return;
    uploadQueue.push({ files: entries, overwrite, dir });
    if (!uploading) nextUpload();
    else showUploads(0);
  }

  function nextUpload() {
    uploading = uploadQueue.shift() || null;
    if (!uploading) {
      showUploads(0);
      return;
    }
    const batch = uploading;
    const form = new FormData();
    batch.files.forEach((f) => {
      form.append('files', f.file, f.file.name);
      form.append('paths', f.path);
    });
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `api/files/upload?path=${encodeURIComponent(batch.dir)}${batch.overwrite ? '&overwrite=1' : ''}`);
    xhr.setRequestHeader('X-NCC', '1');
    showUploads(0);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) showUploads(Math.round(e.loaded / e.total * 100)); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* not JSON */ }
      if (xhr.status === 400 && /already exists/.test(data.error || '') && !batch.overwrite && confirm(data.error + ' Replace it?')) {
        uploadQueue.unshift({ files: batch.files, overwrite: true, dir: batch.dir });
      } else if (xhr.status >= 400) {
        filesNote(data.error || 'Upload failed', false);
      } else {
        filesNote(`Uploaded ${data.saved.length} file${data.saved.length === 1 ? '' : 's'} to /${batch.dir}.`, true);
      }
      if (activeTab === 'files') loadFiles();
      nextUpload();
    };
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => {
      filesNote('Upload failed (connection).', false);
      nextUpload();
    };
    xhr.send(form);
  }

  window.addEventListener('beforeunload', (e) => {
    if (uploading) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

  /** Files (and the contents of dropped folders) from a drop, with their paths. */
  async function droppedEntries(dt) {
    const out = [];
    const items = [...(dt.items || [])].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null));
    if (!items.length || items.some((i) => !i)) return [...dt.files].map((file) => ({ file, path: file.name }));
    const walk = async (entry, prefix) => {
      if (entry.isFile) {
        out.push({ file: await new Promise((res, rej) => entry.file(res, rej)), path: prefix + entry.name });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        // readEntries returns at most 100 at a time.
        for (;;) {
          const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
          if (!batch.length) break;
          for (const e of batch) await walk(e, prefix + entry.name + '/');
        }
      }
    };
    for (const entry of items) await walk(entry, '');
    return out;
  }

  $('pn-upload').addEventListener('change', (e) => { upload([...e.target.files].map((file) => ({ file, path: file.name })), false); e.target.value = ''; });
  // The whole Files tab takes drops, not just the table.
  const dropArea = document.querySelector('.np-tab-panel[data-tab="files"]');
  const drop = $('pn-drop');
  dropArea.addEventListener('dragover', (e) => {
    if (!can('files.write') || ![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    drop.classList.add('dragging');
  });
  dropArea.addEventListener('dragleave', (e) => { if (!dropArea.contains(e.relatedTarget)) drop.classList.remove('dragging'); });
  dropArea.addEventListener('drop', async (e) => {
    if (![...e.dataTransfer.types].includes('Files')) return;
    e.preventDefault();
    drop.classList.remove('dragging');
    if (!can('files.write')) return;
    const dir = cwd;
    upload(await droppedEntries(e.dataTransfer), false, dir);
  });
  // A file dropped next to the drop area mustn't make the browser leave the panel to show it.
  window.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });

  // ── Log cleanup ────────────────────────────────────────────────────────

  function cleanupRow(r) {
    return `<div class="pn-step"><span>In</span><input type="text" data-f="folder" value="${esc(r.folder || '')}" placeholder="logs" style="flex:0 1 160px;min-width:100px">
      <span>delete</span><input type="text" data-f="pattern" value="${esc(r.pattern || '*')}" style="flex:0 1 140px;min-width:80px">
      <span>older than</span><input type="number" data-f="maxAgeDays" min="1" max="3650" value="${r.maxAgeDays || 14}"><span>days</span>
      <label class="np-check"><input type="checkbox" data-f="enabled" ${r.enabled !== false ? 'checked' : ''}> on</label>
      <button type="button" class="np-btn small" data-rule-remove title="Remove"><i class="bi bi-x-lg"></i></button></div>`;
  }

  function readCleanup() {
    return {
      daily: $('pn-cleanup-daily').checked,
      rules: [...$('pn-cleanup-rules').children].map((row) => ({
        folder: row.querySelector('[data-f="folder"]').value.trim(),
        pattern: row.querySelector('[data-f="pattern"]').value.trim() || '*',
        maxAgeDays: Number(row.querySelector('[data-f="maxAgeDays"]').value),
        enabled: row.querySelector('[data-f="enabled"]').checked,
      })),
    };
  }

  function renderCleanup(view) {
    $('pn-cleanup-daily').checked = view.settings.daily;
    $('pn-cleanup-rules').innerHTML = view.settings.rules.map(cleanupRow).join('');
    const total = view.preview.reduce((n, c) => n + c.size, 0);
    $('pn-cleanup-preview').textContent = view.preview.length
      ? `Right now this would delete ${view.preview.length} file${view.preview.length === 1 ? '' : 's'} (${bytes(total)}), e.g. ${view.preview.slice(0, 3).map((c) => c.path).join(', ')}.`
      : 'Right now there is nothing old enough to delete.';
    Dirty.reset('logs');
  }

  async function loadCleanup() {
    if (!can('files.write')) return;
    try {
      renderCleanup(await api('api/cleanup'));
    } catch (err) {
      formMsg('pn-cleanup-msg', err.message, false);
    }
  }

  $('pn-cleanup-rules').addEventListener('click', (e) => { if (e.target.closest('[data-rule-remove]')) e.target.closest('.pn-step').remove(); });
  $('pn-cleanup-add').addEventListener('click', () => $('pn-cleanup-rules').insertAdjacentHTML('beforeend', cleanupRow({ folder: '', pattern: '*', maxAgeDays: 14 })));
  $('pn-cleanup-save').addEventListener('click', async () => {
    try {
      renderCleanup(await api('api/cleanup/settings', readCleanup()));
      formMsg('pn-cleanup-msg', 'Saved.', true);
    } catch (err) {
      formMsg('pn-cleanup-msg', err.message, false);
    }
  });
  $('pn-cleanup-run').addEventListener('click', async () => {
    if (!confirm('Delete the old log files listed above now?')) return;
    try {
      const res = await api('api/cleanup/run', {});
      formMsg('pn-cleanup-run-msg', res.result + '.', true);
      loadCleanup();
    } catch (err) {
      formMsg('pn-cleanup-run-msg', err.message, false);
    }
  });

  // ── Config editor ──────────────────────────────────────────────────────

  let configFiles = [];

  async function loadConfigs() {
    try {
      configFiles = (await api('api/configs')).files;
    } catch (err) {
      $('pn-config-files').textContent = err.message;
      return;
    }
    renderConfigs();
  }

  function renderConfigs() {
    const q = $('pn-config-search').value.trim().toLowerCase();
    const groups = new Map();
    for (const f of configFiles) {
      const rel = f.path.replace(/^config\//, '');
      if (q && !rel.toLowerCase().includes(q)) continue;
      const slash = rel.indexOf('/');
      const group = slash < 0 ? '' : rel.slice(0, slash);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push([f, slash < 0 ? rel : rel.slice(slash + 1)]);
    }
    $('pn-config-files').innerHTML = [...groups].sort((a, b) => a[0].localeCompare(b[0])).map(([g, list]) =>
      (g ? `<div class="pn-config-group">${esc(g)}</div>` : '')
      + list.map(([f, name]) => `<button type="button" class="pn-config-file" data-config="${esc(f.path)}" title="${esc(f.path)}">${esc(name)}</button>`).join('')
    ).join('') || '<p class="np-empty">No config files found.</p>';
  }

  $('pn-config-search').addEventListener('input', renderConfigs);
  $('pn-config-files').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-config]');
    if (!b) return;
    openEditor(b.dataset.config);
  });

  // ── Versions ─────────────────────────────────────────────────────────

  const versionState = { installed: null, games: [], running: false, plan: null };
  const STATUS_LABEL = { ok: 'works', update: 'update', missing: 'no version yet', unknown: 'not on Modrinth', companion: 'panel mod' };

  /** 26.1+ releases first; "26.3" > "26.1.2" > "1.21.11". */
  const versionKey = (v) => v.split(/[.\-]/).map((p) => (/^\d+$/.test(p) ? p.padStart(5, '0') : p)).join('.');

  async function loadVersions(full) {
    let data;
    try {
      data = await api('api/versions');
    } catch (err) {
      $('pn-installed').textContent = err.message;
      return;
    }
    const inst = data.installed;
    versionState.installed = inst;
    versionState.running = data.status.running;
    $('pn-installed').innerHTML = [
      `<span class="np-chip">Minecraft ${esc(inst.mc || '?')}</span>`,
      `<span class="np-chip">Fabric Loader ${esc(inst.loader || '?')}</span>`,
      inst.installer ? `<span class="np-chip">Launcher ${esc(inst.installer)}</span>` : '',
      `<span class="np-chip">${esc(inst.jar)}</span>`,
    ].join('');
    renderUpdateStatus(data.status);
    if (full) await loadAvailable();
  }

  function renderUpdateStatus(st) {
    const show = st.running || st.log.length;
    $('pn-update-progress').hidden = !show;
    $('pn-update-phase').textContent = st.running ? (st.phase || 'Working…') : (st.result || 'Last update');
    $('pn-update-log').innerHTML = stepList(st.log, st.running);
    $('pn-update-backup-progress').hidden = !st.backup;
    if (st.backup) $('pn-update-backup-progress').innerHTML = backupProgress(st.backup);
    $('pn-update-go').disabled = st.running;
    $('pn-update-cancel').hidden = !st.waiting || !can('versions.manage');
    if (st.waiting) $('pn-update-phase').textContent = `Waiting for the next restart: ${st.waitingFor || 'update'}`;
    // Only the newest update can be undone, and only if it went through (a rollback already undid itself).
    const latestBackup = st.history.length && st.history[0].backup && st.history[0].result === 'Done' ? st.history[0] : null;
    $('pn-version-history').innerHTML = st.history.map((h, i) => `<div class="pn-task">
      <div><b>${esc(h.to)}</b><small>from ${esc(h.from)} · ${esc(dateTime(h.time))} · ${esc(h.by || '')}</small>
      <small class="${h.result === 'Done' ? 'good' : 'bad'}">${esc(h.result)}</small></div>
      ${can('versions.manage') && h.backup && h === latestBackup ? `<div class="pn-row-actions"><button type="button" class="np-btn small" data-undo="${esc(h.backup)}">Undo</button></div>` : ''}
    </div>`).join('') || '<p class="np-empty">No updates yet.</p>';
  }

  async function loadAvailable() {
    const inst = versionState.installed;
    try {
      const data = await api('api/versions/available?mc=' + encodeURIComponent(inst.mc || ''));
      versionState.games = data.games;
      renderGames();
      const stable = (data.loaders || []).find((l) => l.stable);
      $('pn-loader-hint').innerHTML = stable && inst.loader && stable.version !== inst.loader
        ? `Fabric Loader ${esc(stable.version)} is out for Minecraft ${esc(inst.mc)}. ${can('versions.manage') ? `<button type="button" class="np-btn small" id="pn-loader-quick">Update Fabric Loader</button>` : ''}`
        : (stable ? `Fabric Loader ${esc(inst.loader)} is the newest for Minecraft ${esc(inst.mc)}.` : '');
      await loadLoaders();
    } catch (err) {
      formMsg('pn-versions-msg', err.message, false);
    }
  }

  function renderGames() {
    const all = $('pn-mc-all').checked;
    const current = versionState.installed.mc;
    const list = versionState.games.filter((g) => all || (g.stable && /^(2[6-9]|[3-9]\d)\./.test(g.version)) || g.version === current)
      .sort((a, b) => versionKey(b.version).localeCompare(versionKey(a.version)));
    const chosen = $('pn-mc').value || current;
    $('pn-mc').innerHTML = list.map((g) => `<option value="${esc(g.version)}" ${g.version === chosen ? 'selected' : ''}>${esc(g.version)}${g.version === current ? ' (installed)' : ''}${g.stable ? '' : ' – snapshot'}</option>`).join('');
  }

  async function loadLoaders() {
    const mc = $('pn-mc').value;
    if (!mc) return;
    try {
      const data = await api('api/versions/available?mc=' + encodeURIComponent(mc));
      const stable = data.loaders.find((l) => l.stable) || data.loaders[0];
      $('pn-loader').innerHTML = data.loaders.slice(0, 25).map((l) => `<option value="${esc(l.version)}" ${stable && l.version === stable.version ? 'selected' : ''}>${esc(l.version)}${l.stable ? '' : ' – beta'}${l.version === versionState.installed.loader && mc === versionState.installed.mc ? ' (installed)' : ''}</option>`).join('');
    } catch (err) {
      formMsg('pn-versions-msg', err.message, false);
    }
    $('pn-mod-plan').hidden = true;
  }

  async function checkMods() {
    const mc = $('pn-mc').value;
    formMsg('pn-versions-msg', 'Checking the mods on Modrinth and GitHub…', true);
    try {
      const data = await api('api/versions/check', { mc, loader: $('pn-loader').value });
      versionState.plan = data.mods;
      formMsg('pn-versions-msg', '', true);
    } catch (err) {
      return formMsg('pn-versions-msg', err.message, false);
    }
    $('pn-mod-rows').innerHTML = versionState.plan.map((m) => `<tr data-mod="${esc(m.key || m.file)}">
      <td class="name">${esc(m.name)}${m.kind === 'datapack' ? ' <span class="np-chip">data pack</span>' : ''}${m.source === 'github' ? ' <span class="np-chip" title="Linked to GitHub in Updates; checked against its releases"><i class="bi bi-github"></i> GitHub</span>' : ''}<small>${esc(m.file)}</small></td><td>${esc(m.version || '')}</td>
      <td><span class="pn-status ${esc(m.status)}">${esc(m.source === 'github' && m.status === 'unknown' ? 'GitHub didn\'t answer' : (STATUS_LABEL[m.status] || m.status))}</span>${m.newVersion ? ' ' + esc(m.newVersion) : ''}
        ${m.builtFor ? ` <span class="np-chip" title="This build is tagged ${esc(m.builtFor)} on Modrinth, not ${esc($('pn-mc').value)}, but its fabric.mod.json allows ${esc($('pn-mc').value)}">built for ${esc(m.builtFor)}</span>` : ''}
        ${m.needsMc ? `<br><span class="pn-status missing" title="The newest build for the version before doesn't allow this one">its build needs Minecraft ${esc(m.needsMc)}</span>` : ''}
        ${m.needsLoader ? `<br><span class="pn-status missing">needs Fabric Loader ${esc(m.needsLoader)}</span>` : ''}</td>
      <td><select class="pn-plan-select">${['keep', 'update', 'disable'].filter((a) => a !== 'update' || m.status === 'update')
        .map((a) => `<option value="${a}" ${a === m.action ? 'selected' : ''}>${{ keep: 'keep as is', update: 'update', disable: 'turn off' }[a]}</option>`).join('')}</select></td></tr>`).join('')
      || '<tr><td colspan="4" class="np-empty">No mods installed.</td></tr>';
    const inst = versionState.installed;
    const loader = $('pn-loader').value;
    $('pn-update-label').textContent = mc === inst.mc ? `Update to Fabric Loader ${loader}` : `Update to Minecraft ${mc} with Fabric Loader ${loader}`;
    $('pn-mod-plan').hidden = false;
  }

  async function startUpdate() {
    const mc = $('pn-mc').value;
    const loader = $('pn-loader').value;
    const actions = {};
    $('pn-mod-rows').querySelectorAll('[data-mod]').forEach((row) => { actions[row.dataset.mod] = row.querySelector('select').value; });
    const blocked = (versionState.plan || []).filter((m) => m.needsLoader && actions[m.key || m.file] !== 'disable');
    if (blocked.length && !confirm(`${blocked.map((m) => m.name).join(', ')} need${blocked.length === 1 ? 's' : ''} a newer Fabric Loader than ${loader}. The server will most likely not start and the update will be rolled back. Continue anyway?`)) return;
    const off = Object.values(actions).filter((a) => a === 'disable').length;
    const upd = Object.values(actions).filter((a) => a === 'update').length;
    const backupFirst = $('pn-update-backup').checked;
    const atRestart = $('pn-update-later').checked;
    const steps = [atRestart ? 'Download now, then wait until the server next starts (scheduled restart, Restart or Start)' : null,
      backupFirst ? 'Backup' : null, atRestart ? null : 'Stop the server', `New server jar${upd ? `, ${upd} mod update${upd === 1 ? '' : 's'}` : ''}${off ? `, ${off} mod${off === 1 ? '' : 's'} turned off` : ''}`,
      `Start; if it doesn't come up, ${backupFirst ? 'the backup is restored' : 'the old mods and server jar are put back'}`].filter(Boolean);
    if (!confirm(`${$('pn-update-label').textContent}?\n\n${steps.map((t, i) => `${i + 1}. ${t}`).join('\n')}`)) return;
    try {
      await api('api/versions/update', { mc, loader, actions, backupFirst, atRestart });
      $('pn-mod-plan').hidden = true;
      loadVersions(false);
    } catch (err) {
      formMsg('pn-versions-msg', err.message, false);
    }
  }

  $('pn-mc').addEventListener('change', loadLoaders);
  $('pn-mc-all').addEventListener('change', () => { renderGames(); loadLoaders(); });
  $('pn-loader').addEventListener('change', () => { $('pn-mod-plan').hidden = true; });
  $('pn-mods-check').addEventListener('click', checkMods);
  $('pn-update-go').addEventListener('click', startUpdate);
  $('pn-update-cancel').addEventListener('click', async () => {
    if (!confirm('Call off the update that waits for the next restart? The downloads are thrown away.')) return;
    try {
      await api('api/versions/cancel', {});
      loadVersions(false);
    } catch (err) {
      formMsg('pn-versions-msg', err.message, false);
    }
  });
  $('pn-loader-hint').addEventListener('click', async (e) => {
    if (!e.target.closest('#pn-loader-quick')) return;
    $('pn-mc').value = versionState.installed.mc;
    await loadLoaders();
    await checkMods();
    $('pn-mod-plan').scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('pn-version-history').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-undo]');
    if (!b || !confirm(`Undo the last update? The server stops, the backup ${b.dataset.undo} is restored (world included) and the old version starts again.`)) return;
    try {
      await api('api/versions/undo', { backup: b.dataset.undo });
      loadVersions(false);
    } catch (err) {
      alert(err.message);
    }
  });

  // ── Discord ────────────────────────────────────────────────────────────

  const EVENT_LABELS = { join: 'Join', firstJoin: 'First join (also said in game chat)', leave: 'Leave', death: 'Death', advancement: 'Advancement', broadcast: '/tellraw @a and /say messages', start: 'Server online', stop: 'Server offline',
    maintenance: 'Maintenance on/off', crash: 'Crash', lag: 'Lag', lagOver: 'Lag over', taskFailed: 'Task failed', backupFailed: 'Backup failed',
    trimDone: 'Outer wilds reset', diskLow: 'Disk almost full', memory: 'Memory pressure', perf: 'Distances stepped down or up' };
  /** Extra placeholders some events have, shown under their name. */
  const EVENT_VARS = { crash: '{mod} {message}', taskFailed: '{name} {message}', advancement: '{player} {advancement}', death: '{message}', broadcast: '{message} {player}' };
  const EVENT_GROUPS = [
    ['Chat & server', ['join', 'firstJoin', 'leave', 'death', 'advancement', 'broadcast', 'start', 'stop', 'maintenance']],
    ['Alerts', ['crash', 'lag', 'lagOver', 'taskFailed', 'backupFailed', 'trimDone', 'diskLow', 'memory', 'perf']],
  ];
  let discordData = null;
  /** Fabled Roots' races (its fabled_roots.<race> tags), for a Discord role each. */
  const FR_RACES = ['aetherian', 'dunesworn', 'endling', 'frostborne', 'moonshroud', 'netherian', 'oakhearted', 'orebringer', 'palehearted', 'turtlekin'];

  async function loadDiscord() {
    try {
      discordData = await api('api/discord');
    } catch (err) {
      $('pn-discord-status').textContent = err.message;
      return;
    }
    const s = discordData.settings;
    const form = $('pn-discord-form');
    for (const key of ['enabled', 'requireLink', 'requireMember', 'opsBypass', 'chatToDiscord', 'chatToGame', 'presence', 'topicOn']) form[key].checked = !!s[key];
    form.playerDms.checked = s.playerDms !== false;
    form.topicChannelId.value = s.topicChannelId || '';
    form.topicFormat.value = s.topicFormat || '';
    form.topicOffline.value = s.topicOffline || '';
    $('pn-dc-topic-preview').textContent = discordData.topicPreview ? 'Right now: ' + discordData.topicPreview : '';
    form.token.value = '';
    form.token.placeholder = s.token ? 'saved (paste a new one to replace it)' : 'paste the bot token';
    // A token from the container settings (DISCORD_TOKEN) can't be changed here, so there's no field for it.
    $('pn-dc-token-row').hidden = discordData.tokenFromEnv;
    form.guildId.value = s.guildId || '';
    form.channelId.value = s.channelId || '';
    form.alertChannelId.value = s.alertChannelId || '';
    form.linkChannelId.value = s.linkChannelId || '';
    form.kickMessage.value = s.kickMessage || '';
    form.gameFormat.value = s.gameFormat || '';
    form.nameFormat.value = s.nameFormat || '';
    form.linkedRoleId.value = s.linkedRoleId || '';
    form.discordInvite.value = s.discordInvite || '';
    $('pn-dc-race-roles').innerHTML = FR_RACES.map((r) => `<label class="np-form-row">${r[0].toUpperCase() + r.slice(1)}<input type="text" data-race="${r}" inputmode="numeric" placeholder="role ID" value="${esc((s.raceRoles || {})[r] || '')}"></label>`).join('');
    previewGameFormat();
    // One grid: event · channel · message, so every column lines up.
    $('pn-discord-events').innerHTML = EVENT_GROUPS.map(([title, keys]) => `<h5 class="pn-dc-group">${title}</h5>
      <div class="pn-dc-head"><span>Event</span><span>Posted in</span><span>Message</span></div>
      ${keys.map((k) => `<div class="pn-dc-event" data-event="${k}">
        <label class="np-check"><input type="checkbox" ${s.events[k] ? 'checked' : ''}><span class="pn-event-name">${EVENT_LABELS[k]}${EVENT_VARS[k] ? `<small>${esc(EVENT_VARS[k])}</small>` : ''}</span></label>
        <select title="Channel"><option value="chat">Chat channel</option><option value="alerts" ${(s.eventChannels || {})[k] === 'alerts' ? 'selected' : ''}>Alerts channel</option></select>
        <input type="text" value="${esc(s.templates[k] || '')}"></div>`).join('')}`).join('');
    const st = discordData.status || '';
    const ok = st.startsWith('Connected as');
    $('pn-discord-status').className = 'pn-dc-status ' + (ok ? 'good' : /^Couldn|^Can't/.test(st) ? 'bad' : 'off');
    $('pn-discord-status').innerHTML = `<span class="pn-dc-dot"></span>Bot: ${esc(st)}${discordData.tokenFromEnv ? ' · token from the container settings' : ''}`;
    // Not on the server, channels it can't see, missing permissions; and the link that adds it with all of them.
    const problems = discordData.problems || [];
    $('pn-dc-problems').hidden = !problems.length;
    $('pn-dc-problems').innerHTML = problems.length ? `<ul>${problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`
      + (discordData.inviteUrl ? `<a href="${esc(discordData.inviteUrl)}" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right"></i> Add the bot to your server (with every permission it needs)</a>` : '') : '';
    renderDiscordLinks();
    Dirty.reset('discord');
  }

  /** The in-game look of a Discord message, drawn like the game would (same tags as the panel turns into chat). */
  const GAME_COLORS = { black: '#000000', dark_blue: '#0000AA', dark_green: '#00AA00', dark_aqua: '#00AAAA', dark_red: '#AA0000', dark_purple: '#AA00AA',
    gold: '#FFAA00', gray: '#AAAAAA', grey: '#AAAAAA', dark_gray: '#555555', dark_grey: '#555555', blue: '#5555FF', green: '#55FF55', aqua: '#55FFFF',
    red: '#FF5555', light_purple: '#FF55FF', purple: '#FF55FF', pink: '#FF55FF', orange: '#FFAA00', yellow: '#FFFF55', white: '#FFFFFF' };
  function previewGameFormat() {
    const format = $('pn-discord-form').gameFormat.value || '<aqua>Discord</aqua> <dark_gray>┃</dark_gray> %user%: %msg%';
    const stack = [{ color: '#FFFFFF', deco: '' }];
    let html = '';
    const put = (t) => { const st = stack[stack.length - 1]; if (t) html += `<span style="color:${st.color};${st.deco}">${esc(t)}</span>`; };
    const re = /<(\/?)([#a-zA-Z_:0-9]+)>|%user%|%msg%|%attachments%|\{user\}|\{message\}/g;
    let at = 0;
    for (let m; (m = re.exec(format));) {
      put(format.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[0] === '%user%' || m[0] === '{user}') { put('Steve'); continue; }
      if (m[0] === '%msg%' || m[0] === '{message}') { put('Hello from Discord!'); continue; }
      if (m[0] === '%attachments%') continue;
      const tag = m[2].toLowerCase().replace(/^color:/, '');
      const top = stack[stack.length - 1];
      if (tag === 'reset') { stack.length = 1; continue; }
      if (m[1]) { if (stack.length > 1) stack.pop(); continue; }
      const deco = { bold: 'font-weight:700;', b: 'font-weight:700;', italic: 'font-style:italic;', i: 'font-style:italic;', em: 'font-style:italic;',
        underlined: 'text-decoration:underline;', u: 'text-decoration:underline;', strikethrough: 'text-decoration:line-through;', st: 'text-decoration:line-through;' }[tag];
      if (/^#[0-9a-f]{6}$/.test(tag) || GAME_COLORS[tag]) stack.push({ color: GAME_COLORS[tag] || tag, deco: top.deco });
      else if (deco) stack.push({ color: top.color, deco: top.deco + deco });
      else put(m[0]);
    }
    put(format.slice(at));
    $('pn-dc-format-preview').innerHTML = html;
  }
  $('pn-discord-form').gameFormat.addEventListener('input', previewGameFormat);

  function renderDiscordLinks() {
    const q = $('pn-link-search').value.trim().toLowerCase();
    const rows = discordData.links.filter((l) => !q || l.name.toLowerCase().includes(q) || l.discordName.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
    $('pn-link-rows').innerHTML = rows.map((l) => `<tr data-link="${esc(l.uuid)}"><td class="name">${esc(l.name)}<small>${esc(l.uuid)}</small></td>
      <td>${esc(l.discordName)}</td><td>${esc(dateTime(l.linkedAt))}</td>
      <td><div class="pn-row-actions"><button type="button" class="np-btn small danger" data-unlink>Unlink</button></div></td></tr>`).join('')
      || '<tr><td colspan="4" class="np-empty">No linked accounts yet.</td></tr>';
  }

  $('pn-link-search').addEventListener('input', renderDiscordLinks);
  $('pn-link-rows').addEventListener('click', async (e) => {
    if (!e.target.closest('[data-unlink]')) return;
    const row = e.target.closest('[data-link]');
    if (!confirm('Unlink this player? They need a new code to join again.')) return;
    try {
      await api(`api/discord/links/${encodeURIComponent(row.dataset.link)}/delete`, {});
      loadDiscord();
    } catch (err) {
      alert(err.message);
    }
  });

  $('pn-discord-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const events = {};
    const templates = {};
    const eventChannels = {};
    $('pn-discord-events').querySelectorAll('[data-event]').forEach((row) => {
      events[row.dataset.event] = row.querySelector('input[type="checkbox"]').checked;
      eventChannels[row.dataset.event] = row.querySelector('select').value;
      templates[row.dataset.event] = row.querySelector('input[type="text"]').value;
    });
    const body = {
      enabled: form.enabled.checked, token: form.token.value.trim(), guildId: form.guildId.value.trim(), channelId: form.channelId.value.trim(), alertChannelId: form.alertChannelId.value.trim(), linkChannelId: form.linkChannelId.value.trim(),
      requireLink: form.requireLink.checked, requireMember: form.requireMember.checked, opsBypass: form.opsBypass.checked,
      bypass: [], kickMessage: form.kickMessage.value,
      notMemberMessage: discordData.settings.notMemberMessage,
      chatToDiscord: form.chatToDiscord.checked, chatToGame: form.chatToGame.checked, presence: form.presence.checked, playerDms: form.playerDms.checked, events, templates, eventChannels,
      gameFormat: form.gameFormat.value, nameFormat: form.nameFormat.value.trim(),
      linkedRoleId: form.linkedRoleId.value.trim(), discordInvite: form.discordInvite.value.trim(),
      topicOn: form.topicOn.checked, topicChannelId: form.topicChannelId.value.trim(), topicFormat: form.topicFormat.value.trim(), topicOffline: form.topicOffline.value.trim(),
      raceRoles: Object.fromEntries([...$('pn-dc-race-roles').querySelectorAll('[data-race]')].map((i) => [i.dataset.race, i.value.trim()]).filter(([, v]) => v)),
    };
    try {
      await api('api/discord/settings', body);
      formMsg('pn-discord-msg', 'Saved.', true);
      setTimeout(loadDiscord, 2500);
    } catch (err) {
      formMsg('pn-discord-msg', err.message, false);
    }
  });

  // ── Map ────────────────────────────────────────────────────────────────

  let mapData = null;

  async function loadMap() {
    try {
      mapData = await api('api/map');
    } catch (err) {
      $('pn-map-status').textContent = err.message;
      return;
    }
    const s = mapData.settings;
    const st = mapData.status;
    const form = $('pn-map-form');
    form.enabled.checked = s.enabled;
    form.title.value = s.title;
    form.showPlayers.checked = s.showPlayers;
    form.showClaims.checked = s.showClaims;
    form.showStatus.checked = s.showStatus !== false;
    form.statusNames.checked = !!s.statusNames;
    form.showClock.checked = s.showClock !== false;
    form.hubs.value = s.hubs;
    $('pn-map-dims').innerHTML = mapData.dimensions.map((d) => `<div class="pn-map-dim"><label><input type="checkbox" data-shown value="${esc(d.id)}" ${s.hidden.includes(d.id) ? '' : 'checked'}> ${esc(d.name)}</label>
      <label class="pn-map-roof" title="${d.gameCeiling ? 'The game knows this one has a roof.' : 'For worlds with a solid roof (like a cave world): the map shows what is below it, like the Nether.'}"><input type="checkbox" data-roof value="${esc(d.id)}" ${d.ceiling ? 'checked' : ''} ${d.gameCeiling ? 'disabled' : ''}> has a roof</label></div>`).join('');
    $('pn-map-status').textContent = `${st.status} · ${st.rendered}/${st.regions} regions · colors: ${st.colors}`;
    $('pn-map-host').innerHTML = mapData.host
      ? `Public address: <a href="https://${esc(mapData.host)}/" target="_blank" rel="noopener">${esc(mapData.host)}</a>`
      : 'Set <code>MAP_HOST</code> (e.g. map.example.com) to give the map its own address.';
    Dirty.reset('map');
  }

  $('pn-map-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.target;
    const shown = [...$('pn-map-dims').querySelectorAll('input[data-shown]:checked')].map((i) => i.value);
    const roofs = [...$('pn-map-dims').querySelectorAll('input[data-roof]:checked:not(:disabled)')].map((i) => i.value);
    try {
      await api('api/map/settings', {
        enabled: form.enabled.checked, title: form.title.value.trim(), showPlayers: form.showPlayers.checked, showClaims: form.showClaims.checked,
        showStatus: form.showStatus.checked, statusNames: form.statusNames.checked, showClock: form.showClock.checked,
        hubs: form.hubs.value, hidden: mapData.dimensions.map((d) => d.id).filter((id) => !shown.includes(id)), roofs,
      });
      formMsg('pn-map-msg', 'Saved.', true);
      loadMap();
    } catch (err) {
      formMsg('pn-map-msg', err.message, false);
    }
  });
  $('pn-map-rerender').addEventListener('click', async () => {
    try {
      await api('api/map/rerender', {});
      formMsg('pn-map-rerender-msg', 'Every region is drawn again over the next minutes.', true);
    } catch (err) {
      formMsg('pn-map-rerender-msg', err.message, false);
    }
  });

  // ── Players: whitelist, operators, bans ────────────────────────────────

  let plData = null;

  async function loadPlayerLists() {
    try {
      plData = await api('api/players/lists');
    } catch (err) {
      formMsg('pn-pl-msg', err.message, false);
      return;
    }
    const d = plData;
    $('pn-pl-intro').textContent = (d.running
      ? 'The server is running: changes go through its console and apply right away.'
      : 'The server is stopped: changes are written to whitelist.json, ops.json and the ban lists and apply at the next start.')
      + (d.onlineMode ? ' Names are looked up at Mojang.' : ' The server runs in offline mode, so offline UUIDs are used.')
      + (d.whitelistOn && !d.enforce ? ' Note: players already online stay until they leave (enforce-whitelist is off).' : '');
    $('pn-pl-wl').checked = d.whitelistOn;
    const head = (name) => `<img src="https://mc-heads.net/avatar/${encodeURIComponent(name)}/20" alt="" loading="lazy">`;
    const btn = (action, target, label) => `<button type="button" class="np-btn small" data-pl="${action}" data-target="${esc(target)}">${label}</button>`;
    const set = (tableId, countId, list, headRow, row, empty) => {
      $(countId).textContent = list.length ? `(${list.length})` : '';
      setHtml($(tableId), list.length ? `<thead><tr>${headRow}</tr></thead><tbody>${list.map(row).join('')}</tbody>` : `<tbody><tr><td>${empty}</td></tr></tbody>`);
    };
    set('pn-pl-whitelist', 'pn-pl-wl-count', d.whitelist, '<th>Player</th><th></th>',
      (p) => `<tr><td class="name">${head(p.name)}${esc(p.name)}</td><td class="num">${btn('whitelist-remove', p.name, 'Remove')}</td></tr>`, 'Nobody is on the whitelist.');
    set('pn-pl-ops', 'pn-pl-op-count', d.ops, '<th>Player</th><th class="num">Level</th><th></th>',
      (p) => `<tr><td class="name">${head(p.name)}${esc(p.name)}</td><td class="num">${p.level ?? '–'}</td><td class="num">${btn('deop', p.name, 'Remove')}</td></tr>`, 'No operators.');
    set('pn-pl-bans', 'pn-pl-ban-count', d.bans, '<th>Player</th><th>Reason</th><th>By</th><th></th>',
      (p) => `<tr><td class="name">${head(p.name)}${esc(p.name)}</td><td>${esc(p.reason || '')}</td><td>${esc(p.source || '')}<br><small>${esc(p.created || '')}</small></td><td class="num">${btn('pardon', p.name, 'Unban')}</td></tr>`, 'Nobody is banned.');
    loadOnlinePlayers(d.running, head, btn);
    set('pn-pl-ipbans', 'pn-pl-ip-count', d.ipBans, '<th>IP</th><th>Reason</th><th></th>',
      (p) => `<tr><td>${esc(p.ip)}</td><td>${esc(p.reason || '')}</td><td class="num">${btn('pardon-ip', p.ip, 'Unban')}</td></tr>`, 'No IP bans.');
  }

  /** Kick and ban for whoever is online (the mod's player list); moderation lives here, not on the Players page. */
  async function loadOnlinePlayers(running, head, btn) {
    let online = [];
    if (running) {
      try {
        online = ((await api('dashboard/api/players')).players || []).filter((p) => p.online);
      } catch (e) { /* the mod isn't answering yet */ }
    }
    $('pn-pl-online-card').hidden = !running;
    $('pn-pl-online-count').textContent = online.length ? `(${online.length})` : '';
    const banned = new Set((plData.bans || []).map((b) => b.name.toLowerCase()));
    setHtml($('pn-pl-online'), online.length
      ? `<thead><tr><th>Player</th><th></th></tr></thead><tbody>${online.map((p) => `<tr><td class="name">${head(p.name)}${esc(p.name)}</td>
        <td class="num"><div class="pn-row-actions">${btn('kick', p.name, 'Kick')}${banned.has(p.name.toLowerCase()) ? '' : btn('ban', p.name, 'Ban')}</div></td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td>Nobody is online.</td></tr></tbody>');
  }

  async function playerAction(body) {
    try {
      const res = await api('api/players/lists', body);
      formMsg('pn-pl-msg', res.console ? 'Sent to the server.' : 'Saved.', true);
      // The server writes its files a moment after the command.
      setTimeout(loadPlayerLists, res.console ? 1200 : 0);
      return true;
    } catch (err) {
      formMsg('pn-pl-msg', err.message, false);
      return false;
    }
  }

  // Several actions for one player in one go (whitelist and operator, or ban), applied one after another.
  $('pn-pl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const target = f.plTarget.value.trim();
    const actions = [];
    if (f.wl.checked) actions.push({ action: 'whitelist-add' });
    if (f.op.checked) actions.push({ action: 'op', level: f.level.value });
    if (f.ban.checked) actions.push({ action: 'ban', reason: f.reason.value });
    if (!actions.length) return formMsg('pn-pl-msg', 'Tick at least one: whitelist, operator or ban.', false);
    if (f.ban.checked && (f.wl.checked || f.op.checked) && !confirm(`Ban ${target} and also whitelist or op them?`)) return;
    let ok = true;
    for (const a of actions) {
      if (!(await playerAction({ target, ...a }))) { ok = false; break; }
    }
    if (ok) {
      f.plTarget.value = '';
      f.reason.value = '';
    }
  });
  $('pn-pl-ipform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (await playerAction({ action: 'ban-ip', target: f.ip.value.trim(), reason: f.reason.value })) f.reset();
  });
  $('pn-pl-wl').addEventListener('change', (e) => playerAction({ action: e.target.checked ? 'whitelist-on' : 'whitelist-off', target: '' }));
  document.querySelector('[data-tab="players"].np-tab-panel').addEventListener('click', (e) => {
    const b = e.target.closest('[data-pl]');
    if (!b) return;
    const action = b.dataset.pl;
    if (action === 'kick' || action === 'ban') {
      const reason = prompt(`${b.textContent} ${b.dataset.target}? Optional reason:`, '');
      if (reason !== null) playerAction({ action, target: b.dataset.target, reason });
      return;
    }
    if (action.startsWith('pardon') || confirm(`${b.textContent} ${b.dataset.target}?`)) playerAction({ action, target: b.dataset.target });
  });

  /** A step log as a checklist: done steps ticked, the current one spinning, the outcome green or red. */
  function stepList(lines, running) {
    return lines.map((l, i) => {
      const last = i === lines.length - 1;
      const failed = /^(Failed|Stopped|Rolled back|The update failed)|failed/i.test(l);
      const cls = last ? (running ? 'now' : failed ? 'bad' : 'ok') : '';
      const icon = last && running ? 'bi-arrow-repeat' : last && failed ? 'bi-x-circle' : last ? 'bi-check2-circle' : 'bi-check2';
      return `<li class="${cls}"><i class="bi ${icon}"></i><span>${esc(l)}</span></li>`;
    }).join('');
  }

  // ── Background jobs (copy, zip, unzip, trim preview) ───────────────────

  /** Polls a panel job until it's done: resolves with its result, rejects with its error. */
  async function awaitJob(id, onProgress) {
    for (;;) {
      const j = await api('api/jobs/' + id);
      if (j.done) {
        if (j.error) throw new Error(j.error);
        return j.result;
      }
      if (onProgress) onProgress(j.progress);
      await new Promise((r) => setTimeout(r, 700));
    }
  }

  // ── Stats: the server over days and weeks ──────────────────────────────

  let statsRange = '24h';
  let statsData = null;
  const MARKER_TEXT = { start: 'Server started', stop: 'Server stopped', crash: 'Crash', trimDone: 'Outer wilds reset', backupFailed: 'Backup failed',
    taskFailed: 'Task failed', lag: 'Lag', lagOver: 'Lag over', diskLow: 'Disk almost full', memory: 'Memory pressure' };
  const svgNs = 'http://www.w3.org/2000/svg';

  async function loadStats() {
    try {
      const [series, heat] = await Promise.all([api('api/stats?range=' + statsRange), api('api/stats/heatmap?days=30')]);
      statsData = series;
      renderStats(series);
      renderHeat(heat);
    } catch (err) {
      $('pn-stats-summary').textContent = err.message;
    }
  }

  $('pn-stats-range').addEventListener('click', (e) => {
    const b = e.target.closest('[data-range]');
    if (!b) return;
    statsRange = b.dataset.range;
    $('pn-stats-range').querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    loadStats();
  });

  const fmtTime = (t, span) => new Date(t).toLocaleString([], span > 2 * 86400000
    ? { day: 'numeric', month: 'short' } : { hour: '2-digit', minute: '2-digit' });
  const fmtFull = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const num1 = (v) => v == null ? '–' : (Math.round(v * 10) / 10).toLocaleString();

  function renderStats(d) {
    const pts = d.points;
    const span = d.to - d.from;
    const up = pts.length ? pts.reduce((s, p) => s + (p.up || 0), 0) / pts.length * 100 : 0;
    const withTps = pts.filter((p) => p.tps != null);
    const avgTps = withTps.length ? withTps.reduce((s, p) => s + p.tps, 0) / withTps.length : null;
    const peak = pts.reduce((m, p) => Math.max(m, p.players || 0), 0);
    const crashes = d.markers.filter((m) => m.type === 'crash').length;
    const f = d.forecast;
    const forecast = f && f.days != null ? `the drive is full in about ${f.days.toLocaleString()} days at the current rate (${bytes(f.perDay)} a day)`
      : f ? 'free disk space isn\'t shrinking' : 'not enough data for a disk forecast yet';
    $('pn-stats-summary').textContent = pts.length
      ? `Online ${num1(up)}% of the time · average ${num1(avgTps)} TPS · up to ${peak} players · ${crashes} crash${crashes === 1 ? '' : 'es'} · ${forecast}.`
      : 'No data yet: the panel records a point every minute while it runs.';
    const charts = [
      { title: 'TPS', series: [{ key: 'tps', label: 'TPS', color: 'var(--series-1)' }], max: 20, fmt: (v) => num1(v), ref: { v: 20, label: 'target 20' } },
      { title: 'Milliseconds per tick', series: [{ key: 'mspt', label: 'average', color: 'var(--series-1)' }, { key: 'msptMax', label: 'slowest tick', color: 'var(--series-2)' }],
        fmt: (v) => num1(v) + ' ms', ref: { v: 50, label: '50 ms budget' } },
      { title: 'Players online', series: [{ key: 'players', label: 'players', color: 'var(--series-1)' }], fmt: (v) => Math.round(v), area: true, integer: true },
      { title: 'Memory after garbage collection', series: [{ key: 'heapPct', label: '% of max', color: 'var(--series-1)' }], max: 100, fmt: (v) => Math.round(v) + '%',
        ref: { v: 90, label: '90%' }, map: (p) => p.heapLive != null && p.heapMax ? { heapPct: p.heapLive / p.heapMax * 100 } : {} },
      { title: 'Free disk space', series: [{ key: 'freeGb', label: 'free', color: 'var(--series-1)' }], fmt: (v) => num1(v) + ' GB', area: true,
        map: (p) => p.free != null ? { freeGb: p.free / 1073741824 } : {} },
    ];
    $('pn-stats-charts').innerHTML = '';
    // All cards go in first so the grid has its final layout; then each chart is measured and drawn.
    const cards = charts.map(() => {
      const card = document.createElement('section');
      card.className = 'np-card pn-chart';
      $('pn-stats-charts').appendChild(card);
      return card;
    });
    charts.forEach((c, i) => lineChart(cards[i], c, pts.map((p) => Object.assign({}, p, c.map ? c.map(p) : {})), d, span));
    renderStatsTable(pts);
  }

  /** One card with an SVG line chart: thin lines, recessive grid, crosshair + tooltip, markers along the bottom. */
  function lineChart(card, c, pts, d, span) {
    const latest = [...pts].reverse().find((p) => p[c.series[0].key] != null);
    // Reference lines are named in the legend row, never on the plot, so they can't cover the data.
    const refKey = c.ref ? `<span class="ref">${esc(c.ref.label)}</span>` : '';
    card.innerHTML = `<div class="pn-chart-head"><h4>${esc(c.title)}</h4>${c.series.length > 1
      ? `<div class="pn-legend">${c.series.map((s) => `<span style="--c:${s.color}">${esc(s.label)}</span>`).join('')}${refKey}</div>`
      : `<div class="pn-legend">${refKey}<span class="now">${latest ? 'now ' + esc(c.fmt(latest[c.series[0].key])) : ''}</span></div>`}</div>`;
    // Drawn at its real width, so text and lines keep their size (redrawn on resize).
    const cs = getComputedStyle(card);
    const W = Math.max(260, Math.round(card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)));
    const H = 150, L = 46, R = 8, T = 8, B = 22;
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('width', W);
    svg.setAttribute('height', H);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', c.title + ' over the selected time range');
    let max = c.max || 0;
    for (const p of pts) for (const s of c.series) if (p[s.key] != null) max = Math.max(max, p[s.key]);
    if (!c.max) max = niceMax(max || 1, c.integer);
    const x = (t) => L + (t - d.from) / (d.to - d.from) * (W - L - R);
    const y = (v) => T + (1 - v / max) * (H - T - B);
    let html = '<g class="grid">';
    const ticks = 4;
    for (let i = 0; i <= ticks; i++) {
      const v = max * i / ticks;
      html += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`;
    }
    html += '</g><g class="axis">';
    for (let i = 0; i <= ticks; i += 2) html += `<text x="${L - 6}" y="${y(max * i / ticks) + 4}" text-anchor="end">${esc(c.fmt(max * i / ticks))}</text>`;
    // As many time labels as fit (about one per 90 px).
    const xt = Math.max(1, Math.min(4, Math.floor((W - L) / 90)));
    for (let i = 0; i <= xt; i++) {
      const t = d.from + (d.to - d.from) * i / xt;
      html += `<text x="${x(t)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === xt ? 'end' : 'middle'}">${esc(fmtTime(t, span))}</text>`;
    }
    html += '</g>';
    if (c.ref && c.ref.v <= max) html += `<line class="ref" x1="${L}" x2="${W - R}" y1="${y(c.ref.v)}" y2="${y(c.ref.v)}"/>`;
    for (const m of d.markers) {
      if (m.t < d.from) continue;
      html += `<line class="marker ${m.type === 'crash' ? 'crash' : ''}" x1="${x(m.t)}" x2="${x(m.t)}" y1="${H - B - 6}" y2="${H - B}"/>`;
    }
    // Lines break where there's no data (server off) or a gap longer than two steps.
    for (const s of c.series) {
      let path = '', area = '', prevT = null, segStart = null;
      for (const p of pts) {
        const v = p[s.key];
        if (v == null || (prevT != null && p.t - prevT > 2.5 * d.step)) {
          if (segStart != null && c.area) area += `L${x(prevT)},${y(0)}L${segStart},${y(0)}Z`;
          segStart = null;
          if (v == null) { prevT = null; continue; }
        }
        if (segStart == null) { segStart = x(p.t); path += `M${x(p.t)},${y(v)}`; area += `M${x(p.t)},${y(v)}`; } else { path += `L${x(p.t)},${y(v)}`; area += `L${x(p.t)},${y(v)}`; }
        prevT = p.t;
      }
      if (segStart != null && c.area) area += `L${x(prevT)},${y(0)}L${segStart},${y(0)}Z`;
      if (c.area && area) html += `<path class="area" d="${area}" fill="${s.color}"/>`;
      html += `<path class="series" d="${path}" stroke="${s.color}" />`;
    }
    html += `<line class="cross" y1="${T}" y2="${H - B}" visibility="hidden"/>`;
    svg.innerHTML = html;
    card.appendChild(svg);
    const tip = document.createElement('div');
    tip.className = 'pn-tip';
    tip.hidden = true;
    card.appendChild(tip);
    const cross = svg.querySelector('.cross');
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      const t = d.from + ((e.clientX - r.left) / r.width * W - L) / (W - L - R) * (d.to - d.from);
      let best = null;
      for (const p of pts) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
      if (!best || Math.abs(best.t - t) > 3 * d.step) { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); return; }
      const near = d.markers.filter((m) => Math.abs(m.t - best.t) <= d.step);
      cross.setAttribute('x1', x(best.t));
      cross.setAttribute('x2', x(best.t));
      cross.setAttribute('visibility', 'visible');
      tip.innerHTML = `<b>${esc(fmtFull(best.t))}</b><br>` + (best[c.series[0].key] == null && (best.up === 0 || best.paused) ? (best.up === 0 ? 'Server offline' : 'Idle: nobody online, ticks paused')
        : c.series.map((s) => `<i style="--c:${s.color}"></i>${esc(s.label)}: <b>${esc(best[s.key] == null ? '–' : c.fmt(best[s.key]))}</b>`).join('<br>'))
        + near.map((m) => `<br>⚑ ${esc(MARKER_TEXT[m.type] || m.type)}${m.text ? ': ' + esc(m.text) : ''}`).join('');
      tip.hidden = false;
      const px = x(best.t);
      const left = px + 14 + tip.offsetWidth > r.width ? px - tip.offsetWidth - 10 : px + 14;
      tip.style.left = Math.max(0, left + svg.offsetLeft) + 'px';
      tip.style.top = (svg.offsetTop + 10) + 'px';
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  }

  // Redrawn when the chart area changes width (window resize, the page's scrollbar appearing, the sidebar).
  let statsResize = null;
  let statsWidth = 0;
  new ResizeObserver((entries) => {
    const w = Math.round(entries[0].contentRect.width);
    if (!w || w === statsWidth) return;
    statsWidth = w;
    clearTimeout(statsResize);
    statsResize = setTimeout(() => { if (activeTab === 'stats' && statsData) renderStats(statsData); }, 120);
  }).observe($('pn-stats-charts'));

  function niceMax(v, integer) {
    const p = 10 ** Math.floor(Math.log10(v));
    const n = [1, 2, 2.5, 5, 10].map((k) => k * p).find((k) => k >= v) || v;
    return integer ? Math.max(4, Math.ceil(n)) : n;
  }

  function renderHeat(h) {
    $('pn-heat-zone').textContent = h.zone;
    const max = Math.max(1, ...h.grid.flat().filter((v) => v != null));
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    let html = '<span></span>' + Array.from({ length: 24 }, (_, i) => `<span class="hr">${i}</span>`).join('');
    h.grid.forEach((row, d) => {
      html += `<span class="lbl">${days[d]}</span>` + row.map((v, hr) => v == null
        ? `<span class="cell empty" title="${days[d]} ${hr}:00 – no data"></span>`
        : `<span class="cell" style="--v:${Math.round(8 + v / max * 92)}%" title="${days[d]} ${hr}:00 – ${num1(v)} players on average"></span>`).join('');
    });
    $('pn-heat').innerHTML = html;
    $('pn-heat').insertAdjacentHTML('afterend', '');
    let scale = $('pn-heat').nextElementSibling;
    if (!scale || !scale.classList.contains('pn-heat-scale')) {
      scale = document.createElement('div');
      scale.className = 'pn-heat-scale';
      $('pn-heat').after(scale);
    }
    scale.innerHTML = `<span>0</span><span class="bar"></span><span>${num1(max)} players</span>`;
  }

  /** The table: one row per day (newest first); a day opens to its hours when the data is that fine. */
  function renderStatsTable(pts) {
    const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const groups = new Map();
    for (const p of pts) {
      const k = dayKey(p.t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p);
    }
    // Crashes, and how often dynamic distances stepped down (Settings → Tuning).
    const crashesOn = (from, to) => {
      const ms = (statsData ? statsData.markers : []).filter((m) => m.t >= from && m.t < to);
      return [ms.filter((m) => m.type === 'crash').length, ms.filter((m) => m.type === 'perf' && /^Lag/.test(m.text || '')).length];
    };
    const summary = (list) => {
      const avg = (k) => { const v = list.filter((p) => p[k] != null); return v.length ? v.reduce((s, p) => s + p[k], 0) / v.length : null; };
      const max = (k) => { const v = list.filter((p) => p[k] != null); return v.length ? Math.max(...v.map((p) => p[k])) : null; };
      const mem = list.filter((p) => p.heapLive != null && p.heapMax);
      const disk = [...list].reverse().find((p) => p.free != null);
      return { up: avg('up'), tps: avg('tps'), mspt: avg('mspt'), msptMax: max('msptMax'), players: max('players'),
        mem: mem.length ? Math.max(...mem.map((p) => p.heapLive / p.heapMax * 100)) : null, free: disk ? disk.free : null };
    };
    const cells = (s, label, [crashes, steps]) => `<td>${label}</td><td class="num">${s.up == null ? '–' : Math.round(s.up * 100) + '%'}</td><td class="num">${num1(s.tps)}</td>
      <td class="num">${num1(s.mspt)}</td><td class="num">${num1(s.msptMax)}</td><td class="num">${s.players ?? '–'}</td><td class="num">${crashes || ''}</td><td class="num">${steps || ''}</td>
      <td class="num">${s.mem == null ? '–' : Math.round(s.mem) + '%'}</td><td class="num">${s.free == null ? '–' : bytes(s.free)}</td>`;
    const fine = statsData && statsData.step <= 3600000;
    const rows = [...groups].reverse().map(([key, list]) => {
      const start = new Date(list[0].t); start.setHours(0, 0, 0, 0);
      const label = start.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
      const day = `<tr class="pn-day" data-day="${key}">${cells(summary(list), `${fine ? '<i class="bi bi-chevron-right"></i>' : ''}<b>${esc(label)}</b>`, crashesOn(start.getTime(), start.getTime() + 86400000))}</tr>`;
      if (!fine) return day;
      const hours = new Map();
      for (const p of list) {
        const h = new Date(p.t).getHours();
        if (!hours.has(h)) hours.set(h, []);
        hours.get(h).push(p);
      }
      return day + [...hours].reverse().map(([h, hl]) => {
        const from = new Date(start); from.setHours(h);
        return `<tr class="pn-hour" data-of="${key}" hidden>${cells(summary(hl), `${String(h).padStart(2, '0')}:00`, crashesOn(from.getTime(), from.getTime() + 3600000))}</tr>`;
      }).join('');
    }).join('');
    $('pn-stats-table').innerHTML = `<thead><tr><th>Day</th><th class="num">Online</th><th class="num">TPS</th><th class="num">MSPT</th><th class="num">Slowest tick</th>
      <th class="num">Peak players</th><th class="num">Crashes</th><th class="num" title="How often dynamic distances stepped down (Settings → Tuning)">Lag steps</th><th class="num">Peak memory</th><th class="num">Free disk</th></tr></thead><tbody>${rows}</tbody>`;
  }

  $('pn-stats-table').addEventListener('click', (e) => {
    const row = e.target.closest('tr.pn-day');
    if (!row || !row.querySelector('.bi-chevron-right')) return;
    const open = row.classList.toggle('open');
    $('pn-stats-table').querySelectorAll(`tr[data-of="${row.dataset.day}"]`).forEach((r) => { r.hidden = !open; });
  });


  // ── World: borders, pregenerate and trim ───────────────────────────────

  let worldDims = [];
  let worldBorders = {};
  let worldTicks = 0;
  let bordersDirty = false;

  async function loadWorld() {
    try {
      const data = await api('api/trim');
      worldDims = data.dimensions;
      worldBorders = data.borders || {};
      renderBorders();
      renderWilds(data.wilds || {});
      renderTrim(data);
    } catch (err) {
      formMsg('pn-borders-msg', err.message, false);
    }
    loadPregen();
  }

  function worldTick() {
    if (++worldTicks % 2) return;
    loadPregen();
    api('api/trim').then((d) => renderTrim(d)).catch(() => {});
  }

  /** One row per dimension; a dimension without saved borders shows a suggestion from its world border. */
  function renderBorders() {
    bordersDirty = false;
    $('pn-borders').querySelector('tbody').innerHTML = worldDims.map((d) => {
      const b = worldBorders[d.id];
      const vanilla = d.border && d.border.size < 59999968 ? d.border : null;
      const v = b || { shape: 'square', x: Math.round(vanilla ? vanilla.x : 0), z: Math.round(vanilla ? vanilla.z : 0),
        soft: vanilla ? Math.round(vanilla.size / 4) : 2000, hard: vanilla ? Math.round(vanilla.size / 2) : 0, pregen: true, worldBorder: true, showSoft: true };
      // A <label>, so clicking the switch's track toggles the hidden checkbox.
      const sw = (f, on) => `<label class="np-switch"><input type="checkbox" data-f="${f}" ${on ? 'checked' : ''}><span></span></label>`;
      return `<tr data-dim="${esc(d.id)}" class="${b ? '' : 'off'}">
        <td class="name">${esc(d.name)}<small>${esc(d.id)}</small></td>
        <td>${sw('on', !!b)}</td>
        <td><select data-f="shape"><option value="square" ${v.shape === 'square' ? 'selected' : ''}>Square</option><option value="circle" ${v.shape === 'circle' ? 'selected' : ''}>Circle</option></select></td>
        <td><input type="number" data-f="x" value="${v.x}"></td>
        <td><input type="number" data-f="z" value="${v.z}"></td>
        <td><input type="number" data-f="soft" min="16" value="${v.soft}"></td>
        <td><input type="number" data-f="hard" min="0" value="${v.hard}"></td>
        <td>${sw('pregen', v.pregen !== false)}</td>
        <td>${sw('worldBorder', v.worldBorder !== false)}</td>
        <td>${sw('showSoft', v.showSoft !== false)}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="10">No dimensions found yet: start the server once.</td></tr>';
    const sel = $('pn-trim-dim');
    const chosen = sel.value;
    const bordered = worldDims.filter((d) => worldBorders[d.id]);
    sel.innerHTML = bordered.map((d) => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('') || '<option value="">No borders saved</option>';
    if (chosen && bordered.some((d) => d.id === chosen)) sel.value = chosen;
    Dirty.reset('borders');
  }

  $('pn-borders').addEventListener('input', (e) => {
    bordersDirty = true;
    const row = e.target.closest('tr');
    if (row && e.target.dataset.f === 'on') row.classList.toggle('off', !e.target.checked);
  });

  $('pn-borders-save').addEventListener('click', async () => {
    const rows = [...$('pn-borders').querySelectorAll('tr[data-dim]')];
    try {
      for (const row of rows) {
        const f = (name) => row.querySelector(`[data-f="${name}"]`);
        const on = f('on').checked;
        if (!on && !worldBorders[row.dataset.dim]) continue;
        const border = on ? { shape: f('shape').value, x: Number(f('x').value), z: Number(f('z').value), soft: Number(f('soft').value),
          hard: Number(f('hard').value) || 0, pregen: f('pregen').checked, worldBorder: f('worldBorder').checked, showSoft: f('showSoft').checked } : null;
        const res = await api('api/borders/save', { dimension: row.dataset.dim, border });
        worldBorders = res.borders;
      }
      renderBorders();
      formMsg('pn-borders-msg', 'Saved. A running server picks the hard border up within a few seconds.', true);
    } catch (err) {
      formMsg('pn-borders-msg', err.message, false);
    }
  });

  function renderWilds(w) {
    const f = $('pn-wilds-form');
    for (const k of ['enabled', 'sound', 'postEffect']) f.elements[k].checked = !!w[k];
    for (const k of ['enteredText', 'enteredColor', 'exitedText', 'exitedColor', 'postEffectId']) f.elements[k].value = w[k] ?? '';
    f.elements.postEffectId.disabled = !w.postEffect;
    Dirty.reset('wilds');
  }

  $('pn-wilds-form').addEventListener('change', (e) => {
    if (e.target.name === 'postEffect') e.currentTarget.elements.postEffectId.disabled = !e.target.checked;
  });

  $('pn-wilds-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const w = { enabled: f.elements.enabled.checked, sound: f.elements.sound.checked, postEffect: f.elements.postEffect.checked };
    for (const k of ['enteredText', 'enteredColor', 'exitedText', 'exitedColor', 'postEffectId']) w[k] = f.elements[k].value;
    try {
      const res = await api('api/borders/wilds', w);
      renderWilds(res.wilds);
      formMsg('pn-wilds-msg', 'Saved.', true);
    } catch (err) {
      formMsg('pn-wilds-msg', err.message, false);
    }
  });

  const duration2 = (sec) => sec < 0 ? '–' : sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round(sec % 3600 / 60)} min` : sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec} s`;
  const dimName = (id) => (worldDims.find((d) => d.id === id) || { name: id }).name;

  async function loadPregen() {
    let st;
    try {
      st = await api('dashboard/api/pregen');
    } catch (err) {
      $('pn-pregen-status').textContent = /not available|doesn't answer|runs/.test(err.message) ? 'Pregenerating needs the server to run (with the Nice Control Center mod 1.5.0 or newer).' : err.message;
      return;
    }
    const show = st.running ? st : st.last;
    const queued = (st.queued || []).map(dimName);
    $('pn-pregen-lods-row').hidden = !st.lodsAvailable;
    if (!show) {
      $('pn-pregen-status').textContent = 'Nothing pregenerated yet.';
    } else {
      const pct = show.total ? Math.round(show.done / show.total * 100) : 0;
      const ring = show.skipRadius ? ` outside ${show.skipRadius}` : '';
      $('pn-pregen-status').innerHTML = `<b>${st.running ? (show.paused ? 'Paused: ' + esc(show.paused) : 'Pregenerating') : 'Last run (' + esc(show.result || 'stopped') + ')'}</b> · ${esc(dimName(show.dimension))} · ${show.shape} radius ${show.radius}${ring} around ${show.x}, ${show.z}<br>
        ${show.phase === 'lods' && st.running ? `Chunks done · Distant Horizons LODs: ${esc(show.lodStatus || 'working…')}` : show.counting ? 'Counting chunks…' : `${show.done.toLocaleString()} of ${show.total.toLocaleString()} chunks (${pct}%) · ${show.perSecond}/s${st.running ? ' · about ' + duration2(show.etaSeconds) + ' left' : ''}${show.failed ? ` · ${show.failed} failed` : ''}${show.lods ? ' · then Distant Horizons LODs' : ''}`}
        ${queued.length ? `<br>Then: ${queued.map(esc).join(', ')}` : ''}
        <div class="pn-bar"><span style="width:${pct}%"></span></div>`;
    }
    $('pn-pregen-start').disabled = st.running;
    $('pn-pregen-stop').disabled = !st.running;
  }

  async function modPost(path, body) {
    const res = await fetch('dashboard/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-NCC': '1' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || res.statusText);
    return data;
  }

  $('pn-pregen-start').addEventListener('click', async () => {
    if (bordersDirty) return formMsg('pn-pregen-msg', 'Save the borders first.', false);
    const wilds = $('pn-pregen-wilds').checked;
    const jobs = Object.entries(worldBorders).filter(([, b]) => b.pregen !== false && (!wilds || b.hard > b.soft));
    if (!jobs.length) return formMsg('pn-pregen-msg', wilds ? 'No dimension has outer wilds to pregenerate (a hard border outside the soft one, with Pregen on).' : 'No dimension with borders has Pregen on.', false);
    const chunks = jobs.reduce((sum, [, b]) => {
      const area = (r) => b.shape === 'circle' ? Math.PI * (r / 16) ** 2 : (2 * r / 16) ** 2;
      const reach = b.hard > 0 ? b.hard : b.soft;
      return sum + area(reach) - (wilds ? area(b.soft) : 0);
    }, 0);
    if (!confirm(`Pregenerate about ${Math.round(chunks).toLocaleString()} chunks in ${jobs.map(([d]) => dimName(d)).join(', ')}? Large areas take hours; it only uses the server's spare time.`)) return;
    try {
      for (const [dim, b] of jobs) {
        await modPost('api/pregen/start', { dimension: dim, x: b.x, z: b.z, radius: b.hard > 0 ? b.hard : b.soft, skipRadius: wilds ? b.soft : 0, shape: b.shape, queue: true, players: $('pn-pregen-players').value,
          lods: !$('pn-pregen-lods-row').hidden && $('pn-pregen-lods').checked });
      }
      formMsg('pn-pregen-msg', jobs.length > 1 ? `Started; ${jobs.length} dimensions, one after another.` : 'Started.', true);
      loadPregen();
    } catch (err) {
      formMsg('pn-pregen-msg', err.message, false);
    }
  });
  $('pn-pregen-stop').addEventListener('click', async () => {
    try {
      await modPost('api/pregen/stop', {});
      loadPregen();
    } catch (err) {
      formMsg('pn-pregen-msg', err.message, false);
    }
  });

  function renderTrim(st) {
    $('pn-trim-log').hidden = !st.log.length;
    $('pn-trim-log').innerHTML = stepList(st.log, st.running);
    $('pn-trim-run').disabled = st.running;
    const msg = $('pn-trim-msg');
    if (st.running) {
      formMsg('pn-trim-msg', st.phase || 'Trimming…', true);
      msg.dataset.progress = '1';
    } else if (msg.dataset.progress) {
      // Done: the progress line gives way to the outcome (also shown as the last step).
      delete msg.dataset.progress;
      formMsg('pn-trim-msg', st.result || '', !/^Failed/.test(st.result || ''));
    }
  }

  $('pn-trim-preview').addEventListener('click', async () => {
    const dim = $('pn-trim-dim').value;
    if (!worldBorders[dim]) return formMsg('pn-trim-msg', 'Save borders for a dimension first.', false);
    formMsg('pn-trim-msg', 'Looking at the region files…', true);
    try {
      const { job } = await api('api/trim/preview', { dimension: dim, keepVisitedMinutes: $('pn-trim-keep').value });
      const p = await awaitJob(job, (t) => formMsg('pn-trim-msg', t || 'Looking at the region files…', true));
      const nothing = !p.regions && !p.partialRegions;
      formMsg('pn-trim-msg', nothing ? `Nothing lies outside the soft border in ${dimName(dim)}.`
        : `${dimName(dim)}: ${p.chunks.toLocaleString()} chunks would go (${p.regions} whole region file${p.regions === 1 ? '' : 's'} and parts of ${p.partialRegions} more), about ${bytes(p.bytes)}.`, !nothing);
    } catch (err) {
      formMsg('pn-trim-msg', err.message, false);
    }
  });

  $('pn-trim-run').addEventListener('click', async () => {
    const dims = Object.keys(worldBorders).map(dimName);
    if (!dims.length) return formMsg('pn-trim-msg', 'Save borders for a dimension first.', false);
    const backupFirst = $('pn-trim-backup').checked;
    if (!confirm(`Reset the outer wilds now? Everything outside the soft border in ${dims.join(', ')} is deleted${backupFirst ? ' (a backup is made first)' : ' (no backup)'}. The server must be stopped.`)) return;
    try {
      await api('api/trim/run', { keepVisitedMinutes: $('pn-trim-keep').value, backupFirst });
      $('pn-trim-run').disabled = true;
      formMsg('pn-trim-msg', 'Trimming…', true);
      $('pn-trim-msg').dataset.progress = '1';
    } catch (err) {
      formMsg('pn-trim-msg', err.message, false);
    }
  });

  // ── Home: needs attention, setup checklist ───────────────────────────────

  const SETUP_KEY = 'pn-setup-hidden';

  async function loadHome() {
    if (!can('server.view')) return;
    let d;
    try {
      d = await api('api/home');
    } catch (e) {
      return;
    }
    renderHero(d);
    // Updates aren't listed: the Updates entry in the sidebar already counts them.
    const items = [...d.attention];
    $('pn-attention').hidden = !items.length;
    setHtml($('pn-attn-list'), items.map((i) => `<li class="pn-attn ${esc(i.level)}"><i class="bi ${i.level === 'bad' ? 'bi-x-circle-fill' : i.level === 'warn' ? 'bi-exclamation-triangle-fill' : 'bi-info-circle-fill'}"></i>
      <span>${esc(i.text)}</span><button type="button" class="np-btn small" data-goto="${esc(i.tab)}">${esc(i.action)} <i class="bi bi-arrow-right"></i></button></li>`).join(''));
    let hidden = false;
    try { hidden = localStorage.getItem(SETUP_KEY) === '1'; } catch (e) { /* shown */ }
    const open = d.setup.filter((x) => !x.done).length;
    $('pn-setup').hidden = hidden || !open;
    $('pn-setup-count').textContent = `${d.setup.length - open} of ${d.setup.length} done`;
    setHtml($('pn-setup-list'), d.setup.map((x) => `<li class="${x.done ? 'done' : ''}"><i class="bi ${x.done ? 'bi-check-circle-fill' : 'bi-circle'}"></i>
      <span>${esc(x.text)}</span>${x.done ? '' : `<button type="button" class="np-btn small" data-goto="${esc(x.tab)}">Set up <i class="bi bi-arrow-right"></i></button>`}</li>`).join(''));
  }

  /** The greeting banner on Home: time of day, the server list message as players see it, a few facts. */
  function renderHero(d) {
    const h = new Date().getHours();
    const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    $('pn-hero-greet').textContent = `${part}, ${me ? me.user : ''}`;
    const icon = h < 5 || h >= 21 ? 'bi-moon-stars' : h < 8 ? 'bi-sunrise' : h < 18 ? 'bi-sun' : 'bi-sunset';
    $('pn-hero-date').innerHTML = `<i class="bi ${icon}"></i> ${esc(new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}`;
    setHtml($('pn-hero-motd'), motdHtml(d.motd));
    $('pn-hero-count').textContent = d.players != null ? `${d.players}/${d.maxPlayers}` : `–/${d.maxPlayers}`;
    // Server state and the game clock are always in the navbar, so they aren't repeated here.
    const tile = (icon, label, value) => `<span class="pn-hero-fact"><i class="bi ${icon}"></i><span><small>${label}</small><b>${value}</b></span></span>`;
    // Who's playing is in the tiles below (and the server list count), so it isn't a fact here.
    heroFacts = [];
    if (d.uptime7d != null) heroFacts.push(tile('bi-activity', 'Up this week', `${d.uptime7d.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`));
    syncHeroHealth();
  }
  let heroFacts = [];
  let serverPaused = false;

  /**
   * The mod's health banner ("The server is running smoothly", TPS line, summary, time window) shown
   * in the greeting card on Home; the frame's own banner is hidden on that page (EMBED_CSS).
   */
  function syncHeroHealth() {
    let doc = null;
    try { doc = $('pn-dashboard-frame').contentDocument; } catch (e) { /* not loaded */ }
    const on = activeTab === 'mod:overview';
    if (doc && doc.body) doc.body.classList.toggle('pn-overview', on);
    const title = on && doc && doc.getElementById('np-health-title');
    const health = !!(title && serverRunning && title.textContent.trim() && !/^Waiting/.test(title.textContent));
    $('pn-hero-health').hidden = !health;
    $('pn-hero-window').hidden = !health;
    const extra = [];
    if (health) {
      const dot = 'np-status-dot ' + doc.getElementById('np-status-dot').className.replace(/^np-status-dot\s*/, '');
      if ($('pn-hero-dot').className !== dot) $('pn-hero-dot').className = dot;
      for (const [mine, theirs] of [['pn-hero-title', 'np-health-title'], ['pn-hero-headline', 'np-health-headline'], ['pn-hero-summary', 'np-health-summary']]) {
        const text = doc.getElementById(theirs).textContent;
        if ($(mine).textContent !== text) $(mine).textContent = text;
      }
      const win = [...doc.querySelectorAll('#np-window button[data-window]')]
        .map((b) => `<button type="button" role="tab" data-window="${esc(b.dataset.window)}" class="${b.classList.contains('active') ? 'active' : ''}">${esc(b.textContent)}</button>`).join('');
      if ($('pn-hero-window').innerHTML !== win) $('pn-hero-window').innerHTML = win;
      // Version, mods and a running lag report from the banner's chips (the server name is the message above).
      doc.querySelectorAll('#np-meta .np-tag').forEach((t) => {
        if (t.querySelector('.bi-hdd-network, .bi-clock-history')) return;
        const i = t.querySelector('.bi');
        const text = t.textContent.trim();
        const lag = t.classList.contains('np-tag--lag');
        const m = text.match(/^(\d+)\s+mods?$/i);
        const [label, value] = lag ? ['Recording', text] : m ? ['Mods', m[1]] : /^\d/.test(text) ? ['Minecraft', text] : ['', text];
        extra.push(`<span class="pn-hero-fact${lag ? ' warn' : ''}">${i ? i.outerHTML : ''}<span>${label ? `<small>${esc(label)}</small>` : ''}<b>${esc(value)}</b></span></span>`);
      });
    }
    const facts = heroFacts.concat(extra).join('');
    setHtml($('pn-hero-facts'), facts);
  }
  $('pn-hero-window').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-window]');
    if (!b) return;
    try {
      const theirs = $('pn-dashboard-frame').contentDocument.querySelector(`#np-window button[data-window="${b.dataset.window}"]`);
      if (theirs) theirs.click();
    } catch (err) { /* not loaded */ }
    syncHeroHealth();
  });

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-goto]');
    if (!b || b.closest('#pn-dashboard-frame')) return;
    e.preventDefault();
    selectTab(b.dataset.goto);
  });
  $('pn-setup-hide').addEventListener('click', () => {
    try { localStorage.setItem(SETUP_KEY, '1'); } catch (e) { /* hidden for now */ }
    $('pn-setup').hidden = true;
  });

  // ── Settings → Tuning ─────────────────────────────────────────────────

  let perfSettings = null;

  /** Form fields are named "section.key"; values go back into the settings object. */
  function fillPerf(s) {
    const form = $('pn-perf-form');
    renderRules(s.rules || []);
    renderJunk((s.despawn && s.despawn.items) || []);
    renderSaveLimits((s.saveLimits && s.saveLimits.limits) || {});
    form.querySelectorAll('[name]').forEach((el) => {
      const [sec, key] = el.name.split('.');
      const v = s[sec] ? s[sec][key] : undefined;
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v ?? '';
    });
    const editable = can('settings.server');
    form.querySelectorAll('input, button').forEach((el) => { el.disabled = !editable; });
    perfNeeds();
    Dirty.reset('perf');
  }

  /** Settings that only matter while their switch is on are greyed out (the switch itself stays usable). */
  function perfNeeds() {
    const form = $('pn-perf-form');
    form.querySelectorAll('[data-needs] input').forEach((el) => {
      let on = true;
      for (let g = el.closest('[data-needs]'); g; g = g.parentElement.closest('[data-needs]')) {
        if (g.dataset.needs !== el.name && !form.elements[g.dataset.needs]?.checked) on = false;
      }
      el.closest('.np-form-row')?.classList.toggle('pn-off', !on);
    });
  }
  $('pn-perf-form').addEventListener('change', perfNeeds);

  const PROFILE_INFO = {
    off: { label: 'Off', icon: 'bi-toggle-off', text: 'Vanilla: every tuning off. Smooth saving and warm teleport targets stay on.' },
    light: { label: 'Light', icon: 'bi-feather', text: 'Only what players never notice: wider item/XP merging, collision cap 12, junk despawn after 2 min, save limits, idle hopper cooldown, still armor stands. Mobs, villagers, spawning and distances stay vanilla.' },
    balanced: { label: 'Balanced', icon: 'bi-speedometer2', text: 'Light plus lag protection (40/30 ms, view ≥ 8, simulation ≥ 5), less ticking and lighter AI far from players, villager brains in trading cells, collision cap 8, monsters and water mobs spawn every 2 ticks.' },
    farms: { label: 'Farm friendly', icon: 'bi-flower1', text: 'Balanced without what slows mob and villager farms: no activation range, no AI throttle, normal villager brains, no collision cap, normal spawning. Lag protection only steps in later (45 ms).' },
    aggressive: { label: 'Aggressive', icon: 'bi-lightning-charge', text: 'Balanced, tighter (35/25 ms, view ≥ 6, simulation ≥ 4, mob cap ≥ 40 %, smaller ranges, AI budget always on, spawning every 4 ticks) plus breeding caps and auto caps. For a server that still struggles.' },
  };

  async function loadProfiles() {
    let d;
    try {
      d = await api('api/perf/profiles');
    } catch (e) {
      return;
    }
    const manage = can('settings.server');
    $('pn-profiles').innerHTML = d.profiles.map((p) => {
      const info = PROFILE_INFO[p.name] || { label: p.name, icon: 'bi-sliders', text: '' };
      return `<div class="pn-perf-profile${p.matches ? ' active' : ''}">
        <h4><i class="bi ${info.icon}"></i> ${esc(info.label)}${p.recommended ? ' <span class="pn-badge good">Recommended</span>' : ''}${p.matches ? ' <span class="pn-badge">Your settings</span>' : ''}</h4>
        <p class="pn-hint">${esc(info.text)}</p>
        ${manage ? `<div class="pn-perf-profile-actions"><button type="button" class="np-btn small${p.recommended ? ' primary' : ''}" data-profile-apply="${esc(p.name)}"${p.matches ? ' disabled' : ''}>Apply</button></div>` : ''}
      </div>`;
    }).join('');
    const presets = d.presets || [];
    $('pn-presets').innerHTML = presets.length ? presets.map((p) => `<div class="pn-perf-profile${p.matches ? ' active' : ''}">
        <h4><i class="bi bi-bookmark-star"></i> ${esc(p.name)}${p.matches ? ' <span class="pn-badge">Your settings</span>' : ''}</h4>
        <p class="pn-hint">Saved ${esc(new Date(p.saved).toLocaleString())}${p.savedBy ? ' by ' + esc(p.savedBy) : ''}</p>
        ${manage ? `<div class="pn-perf-profile-actions">
          <button type="button" class="np-btn small" data-preset-apply="${esc(p.id)}" data-name="${esc(p.name)}"${p.matches ? ' disabled' : ''}>Apply</button>
          <button type="button" class="np-btn small" data-preset-update="${esc(p.name)}" title="Replace this preset with the settings as they are now">Update</button>
          <button type="button" class="np-btn small" data-preset-delete="${esc(p.id)}" data-name="${esc(p.name)}" title="Delete this preset"><i class="bi bi-trash"></i></button></div>` : ''}
      </div>`).join('') : '<p class="pn-hint">None yet. Set things up below, save them, then come back here and save them as a preset.</p>';
    $('pn-preset-save-row').hidden = !manage;
  }

  async function applyPreset(body, label) {
    if (!confirm(`Apply ${label}? Changed settings below are replaced; the server picks them up within a few seconds.`)) return;
    try {
      await api('api/perf/profile', body);
      formMsg('pn-profiles-msg', 'Applied ' + label + '.', true);
      loadTuning();
    } catch (err) {
      formMsg('pn-profiles-msg', err.message, false);
    }
  }

  async function savePreset(name) {
    try {
      const r = await api('api/perf/presets/save', { name });
      formMsg('pn-profiles-msg', (r.replaced ? 'Updated' : 'Saved') + ' the preset "' + name + '".', true);
      loadProfiles();
    } catch (err) {
      formMsg('pn-profiles-msg', err.message, false);
    }
  }

  $('pn-profiles-card').addEventListener('click', async (e) => {
    const builtin = e.target.closest('[data-profile-apply]');
    const apply = e.target.closest('[data-preset-apply]');
    const update = e.target.closest('[data-preset-update]');
    const del = e.target.closest('[data-preset-delete]');
    if (builtin) {
      const name = builtin.dataset.profileApply;
      applyPreset({ name }, `the ${PROFILE_INFO[name]?.label || name} preset`);
    } else if (apply) {
      applyPreset({ preset: apply.dataset.presetApply }, `the preset "${apply.dataset.name}"`);
    } else if (update) {
      if ($('pn-perf-form').classList.contains('pn-dirty') && !confirm('The form below has unsaved changes; the preset takes the saved settings. Continue?')) return;
      if (confirm(`Replace the preset "${update.dataset.presetUpdate}" with the settings as they are saved now?`)) savePreset(update.dataset.presetUpdate);
    } else if (del) {
      if (!confirm(`Delete the preset "${del.dataset.name}"? Your current settings stay as they are.`)) return;
      try {
        await api('api/perf/presets/delete', { id: del.dataset.presetDelete });
        formMsg('pn-profiles-msg', 'Deleted the preset "' + del.dataset.name + '".', true);
        loadProfiles();
      } catch (err) {
        formMsg('pn-profiles-msg', err.message, false);
      }
    } else if (e.target.closest('#pn-preset-save')) {
      if ($('pn-perf-form').classList.contains('pn-dirty') && !confirm('The form below has unsaved changes; the preset takes the saved settings. Continue?')) return;
      const name = prompt('Name for the preset (the settings as they are saved now; frozen chunks are not part of it):');
      if (name && name.trim()) savePreset(name.trim());
    }
  });

  let dimTuneDims = [];
  async function loadTuning() {
    loadProfiles();
    try {
      perfSettings = await api('api/perf/settings');
      fillPerf(perfSettings);
      try { dimTuneDims = (await api('api/tweaks')).dimensions || []; } catch (e) { /* only the tuned ones */ }
      renderDimTune();
      // The rows are drawn after the form was filled: that's the saved state too.
      Dirty.reset('perf');
    } catch (e) {
      formMsg('pn-perf-msg', e.message, false);
    }
    loadPerfLive();
    loadTypes();
  }

  /** Per-dimension tuning: one row per dimension (switches show what still happens there). */
  function renderDimTune() {
    const set = (perfSettings && perfSettings.dimensions) || {};
    // The dungeon dimension runs with its own setup (mod), so it's never listed here.
    const ids = [...new Set([...dimTuneDims.map((d) => d.id), ...Object.keys(set)])].filter((id) => id !== 'nicecontrolcenter:dungeons' && id !== 'nicecontrolcenter:rogue');
    const name = (id) => (dimTuneDims.find((d) => d.id === id) || {}).name || id;
    const editable = can('settings.server');
    $('pn-dimtune').innerHTML = ids.map((id) => {
      const d = set[id] || {};
      const on = (k, def) => (d[k] === undefined ? def : d[k]);
      const sw = (k, def) => `<td><label class="np-switch"><input type="checkbox" data-dt="${k}" ${on(k, def) ? 'checked' : ''} ${editable ? '' : 'disabled'}><span></span></label></td>`;
      return `<tr data-dim="${esc(id)}"><td class="name">${esc(name(id))}<small>${esc(id)}</small></td>${sw('naturalSpawns', true)}${sw('randomTicks', true)}${sw('freezeWhenEmpty', false)}
        <td><input type="number" data-dt="itemDespawnSeconds" min="0" max="3600" value="${d.itemDespawnSeconds || 0}" ${editable ? '' : 'disabled'}></td>${sw('clearSky', false)}${sw('noPetPerks', false)}${sw('randomLooks', false)}</tr>`;
    }).join('') || '<tr><td colspan="8">No dimensions found yet: start the server once.</td></tr>';
  }

  /** The rows back into settings: only dimensions that differ from normal are kept. */
  function readDimTune() {
    const out = {};
    $('pn-dimtune').querySelectorAll('tr[data-dim]').forEach((tr) => {
      const v = (k) => tr.querySelector(`[data-dt="${k}"]`);
      const d = { naturalSpawns: v('naturalSpawns').checked, randomTicks: v('randomTicks').checked, freezeWhenEmpty: v('freezeWhenEmpty').checked,
        itemDespawnSeconds: Math.max(0, Math.min(3600, Number(v('itemDespawnSeconds').value) || 0)), clearSky: v('clearSky').checked, noPetPerks: v('noPetPerks').checked, randomLooks: v('randomLooks').checked };
      if (!d.naturalSpawns || !d.randomTicks || d.freezeWhenEmpty || d.itemDespawnSeconds || d.clearSky || d.noPetPerks || d.randomLooks) out[tr.dataset.dim] = d;
    });
    return out;
  }

  $('pn-dimtune-fair').addEventListener('click', () => {
    const id = 'eden:flying_fair';
    perfSettings.dimensions = { ...readDimTune(), [id]: { naturalSpawns: false, randomTicks: false, freezeWhenEmpty: true, itemDespawnSeconds: 60, clearSky: true, noPetPerks: true, randomLooks: true } };
    if (!dimTuneDims.some((d) => d.id === id)) dimTuneDims.push({ id, name: 'Flying Fair' });
    renderDimTune();
    formMsg('pn-perf-msg', 'Flying Fair set as a minigame world: save to use it.', true);
    $('pn-perf-form').dispatchEvent(new Event('change'));
  });

  /** World → Chunks: the laggiest chunks (frozen ones from the Tuning settings), loaded without players, clean-ups. */
  async function loadChunks() {
    try {
      perfSettings = await api('api/perf/settings');
    } catch (e) { /* the list shows without the frozen marks */ }
    renderFrozen();
    loadHotspots();
    await loadLoaded();
    renderChunkSummary();
  }

  // Mob limits, junk items and save limits: lists the form can't hold in "section.key" fields.

  const GROUP_LABELS = { '#animals': 'All animals', '#monsters': 'All monsters', '#villagers': 'All villagers', '#water': 'All water mobs', '#ambient': 'All bats & ambient', '*': 'Any other mob' };
  const shortId = (id) => String(id || '').replace(/^minecraft:/, '');
  let typesLoaded = false;

  /** Mob, entity and item names for the pickers; typed ids work too while the server is off. */
  async function loadTypes() {
    if (typesLoaded) return;
    try {
      const [e, i] = await Promise.all([api('dashboard/api/entitytypes'), api('dashboard/api/itemtypes')]);
      const mobs = e.types.filter((t) => t.category !== 'misc' || /villager|golem|trader/.test(t.id));
      $('pn-mob-types').innerHTML = Object.entries(GROUP_LABELS).map(([id, label]) => `<option value="${esc(id)}">${esc(label)}</option>`).join('')
        + mobs.map((t) => `<option value="${esc(shortId(t.id))}">${esc(t.name)}</option>`).join('');
      $('pn-entity-types').innerHTML = e.types.map((t) => `<option value="${esc(shortId(t.id))}">${esc(t.name)}</option>`).join('');
      $('pn-item-types').innerHTML = i.items.map((t) => `<option value="${esc(shortId(t.id))}">${esc(t.name)}</option>`).join('');
      typesLoaded = true;
    } catch (err) { /* names show once the server runs */ }
  }

  const ruleRow = (r) => `<div class="pn-rule">
      <input type="text" class="pn-rule-type" list="pn-mob-types" value="${esc(r.type === '*' || r.type.startsWith('#') ? r.type : shortId(r.type))}" placeholder="cow, #animals or *" aria-label="Mob">
      <span class="pn-rule-label">${esc(GROUP_LABELS[r.type] || '')}</span>
      <span>at most</span><input type="number" class="pn-rule-n" min="1" max="500" value="${r.perChunk}" aria-label="Per chunk"><span>per chunk</span>
      <button type="button" class="np-btn small" data-rule-remove title="Remove"><i class="bi bi-x-lg"></i></button></div>`;

  function renderRules(rules) {
    $('pn-rules').innerHTML = rules.map(ruleRow).join('') || '<p class="pn-hint pn-rules-empty">No limits yet: add a mob or use a preset.</p>';
  }

  function readRules() {
    return [...$('pn-rules').querySelectorAll('.pn-rule')].map((row) => ({
      type: row.querySelector('.pn-rule-type').value.trim().toLowerCase(), perChunk: Number(row.querySelector('.pn-rule-n').value) || 1,
    })).filter((r) => r.type);
  }

  function addRule(type, perChunk) {
    $('pn-rules').querySelector('.pn-rules-empty')?.remove();
    const existing = [...$('pn-rules').querySelectorAll('.pn-rule')].find((row) => row.querySelector('.pn-rule-type').value.trim() === type && type);
    if (existing) { existing.querySelector('.pn-rule-n').value = perChunk; return; }
    $('pn-rules').insertAdjacentHTML('beforeend', ruleRow({ type, perChunk }));
    if (!type) $('pn-rules').lastElementChild.querySelector('input').focus();
  }

  $('pn-rule-add').addEventListener('click', () => addRule('', 24));
  document.querySelectorAll('[data-rule-preset]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.rulePreset === 'animals') addRule('#animals', 24); else addRule('#monsters', 32);
  }));
  $('pn-rules').addEventListener('click', (e) => { if (e.target.closest('[data-rule-remove]')) e.target.closest('.pn-rule').remove(); });
  $('pn-rules').addEventListener('input', (e) => {
    if (!e.target.classList.contains('pn-rule-type')) return;
    e.target.parentElement.querySelector('.pn-rule-label').textContent = GROUP_LABELS[e.target.value.trim()] || '';
  });

  let junk = [];
  function renderJunk(items) {
    junk = items.slice();
    $('pn-junk').innerHTML = junk.map((id, i) => `<span class="pn-chip">${esc(shortId(id))}<button type="button" data-junk-remove="${i}" aria-label="Remove"><i class="bi bi-x"></i></button></span>`).join('')
      || '<span class="pn-hint">No junk items.</span>';
  }
  function addJunk() {
    const v = $('pn-junk-new').value.trim().toLowerCase().replace(/\s+/g, '_');
    if (!v) return;
    const id = v.includes(':') ? v : 'minecraft:' + v;
    if (!junk.includes(id)) junk.push(id);
    $('pn-junk-new').value = '';
    renderJunk(junk);
  }
  $('pn-junk-add').addEventListener('click', addJunk);
  $('pn-junk-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addJunk(); } });
  $('pn-junk').addEventListener('click', (e) => {
    const b = e.target.closest('[data-junk-remove]');
    if (!b) return;
    junk.splice(Number(b.dataset.junkRemove), 1);
    renderJunk(junk);
  });

  const saveRow = (id, n) => `<div class="pn-rule">
      <input type="text" class="pn-rule-type" list="pn-entity-types" value="${esc(shortId(id))}" placeholder="arrow" aria-label="Kind">
      <span>keep at most</span><input type="number" class="pn-rule-n" min="0" max="5000" value="${n}" aria-label="Per chunk"><span>per chunk</span>
      <button type="button" class="np-btn small" data-rule-remove title="Remove"><i class="bi bi-x-lg"></i></button></div>`;
  function renderSaveLimits(limits) {
    $('pn-save-limits').innerHTML = Object.entries(limits).map(([id, n]) => saveRow(id, n)).join('');
  }
  function readSaveLimits() {
    const out = {};
    $('pn-save-limits').querySelectorAll('.pn-rule').forEach((row) => {
      const t = row.querySelector('.pn-rule-type').value.trim().toLowerCase();
      if (t) out[t.includes(':') ? t : 'minecraft:' + t] = Number(row.querySelector('.pn-rule-n').value) || 0;
    });
    return out;
  }
  $('pn-save-add').addEventListener('click', () => {
    $('pn-save-limits').insertAdjacentHTML('beforeend', saveRow('', 16));
    $('pn-save-limits').lastElementChild.querySelector('input').focus();
  });
  $('pn-save-limits').addEventListener('click', (e) => { if (e.target.closest('[data-rule-remove]')) e.target.closest('.pn-rule').remove(); });

  // Chunks kept loaded with nobody near (the first 15, the rest on request).
  let loadedAll = false;
  async function loadLoaded() {
    const table = $('pn-loaded');
    let r;
    try {
      r = await api('dashboard/api/loadedchunks');
    } catch (e) {
      $('pn-loaded-count').textContent = '';
      table.innerHTML = '<tbody><tr><td>Shows while the server runs.</td></tr></tbody>';
      return;
    }
    $('pn-loaded-count').textContent = r.count ? `${r.count}${r.ticking ? `, ${r.ticking} ticking` : ''}` : '';
    const REASONS = { forced: '/forceload', ender_pearl: 'Ender pearl', portal: 'Portal', dragon: 'Dragon fight', spawn_search: 'Spawn search', player_spawn: 'Respawn point', warm: 'Teleport target', pregen: 'Pregeneration', unknown: 'Other' };
    const shown = loadedAll ? r.chunks : r.chunks.slice(0, 15);
    const more = r.chunks.length - shown.length;
    table.innerHTML = r.chunks.length
      ? `<thead><tr><th>Where</th><th>Why</th><th>Ticks</th><th class="num" title="In the chunk and the 2 chunks around it">Mobs around</th><th class="num">Block entities</th><th></th></tr></thead><tbody>${shown.map((c) => `<tr>
          <td>${esc(dimLabel(c.dimension))} <small>x ${c.x * 16 + 8}, z ${c.z * 16 + 8} · chunk ${c.x}, ${c.z}</small></td>
          <td>${c.reasons.map((x) => `<span class="pn-tag">${esc(REASONS[x] || x)}</span>`).join(' ')}</td>
          <td>${c.ticks ? '<span class="pn-tag warn">ticks</span>' : '<span class="pn-muted">only loaded</span>'}</td>
          <td class="num">${c.entities}</td><td class="num">${c.blockEntities}</td>
          <td class="num">${can('settings.server') ? `<button type="button" class="np-btn small" data-release data-dim="${esc(c.dimension)}" data-x="${c.x}" data-z="${c.z}">Release</button>` : ''}</td></tr>`).join('')}
          ${more > 0 ? `<tr><td colspan="6"><button type="button" class="np-btn small" data-loaded-all>Show all ${r.chunks.length}${r.count > r.chunks.length ? ` (of ${r.count})` : ''}</button></td></tr>` : ''}</tbody>`
      : '<tbody><tr><td>None: every loaded chunk has a player near.</td></tr></tbody>';
  }

  $('pn-loaded').addEventListener('click', async (e) => {
    if (e.target.closest('[data-loaded-all]')) { loadedAll = true; loadLoaded(); return; }
    const b = e.target.closest('[data-release]');
    if (!b) return;
    b.disabled = true;
    try {
      await api('dashboard/api/loadedchunks/release', { dimension: b.dataset.dim, x: Number(b.dataset.x), z: Number(b.dataset.z) });
      loadLoaded();
    } catch (err) {
      b.disabled = false;
      alert(err.message);
    }
  });

  async function loadPerfLive() {
    const el = $('pn-perf-live');
    try {
      const p = await api('dashboard/api/perf');
      el.className = 'pn-perf-live' + (p.lowered ? ' lowered' : '');
      el.innerHTML = `<span><b>${p.mspt}</b> ms per tick</span><span>Simulation distance <b>${p.simulation}</b>${p.simulation !== p.simulationBase ? ` of ${p.simulationBase}` : ''}</span>
        <span>View distance <b>${p.view}</b>${p.view !== p.viewBase ? ` of ${p.viewBase}` : ''}</span><span>Mob caps <b>${p.mobCap} %</b></span>${p.rangeStep ? `<span>Far-mob ranges <b>${p.rangeStep === p.rangeSteps ? 'lowest' : `step ${p.rangeStep} of ${p.rangeSteps}`}</b></span>` : ''}${p.activationHalved ? '<span>Activation ranges <b>halved</b></span>' : ''}${p.warmTargets ? `<span>Warm teleport targets <b>${p.warmTargets}</b></span>` : ''}${p.tracking < 100 ? `<span>Mobs seen from <b>${p.tracking} %</b></span>` : ''}${p.cappedMobsHour || p.cappedItemsHour ? `<span>Auto caps, last hour: <b>${p.cappedMobsHour}</b> mobs, <b>${p.cappedItemsHour}</b> items</span>` : ''}
        ${p.lastChange ? `<small>${esc(p.lastChange)}</small>` : ''}`;
    } catch (e) {
      el.className = 'pn-perf-live off';
      el.textContent = 'Live values show while the server runs.';
    }
  }

  $('pn-perf-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const s = JSON.parse(JSON.stringify(perfSettings || {}));
    e.target.querySelectorAll('[name]').forEach((el) => {
      const [sec, key] = el.name.split('.');
      s[sec] = s[sec] || {};
      s[sec][key] = el.type === 'checkbox' ? el.checked : Number(el.value);
    });
    s.rules = readRules();
    s.despawn = { ...(s.despawn || {}), items: junk.slice() };
    s.saveLimits = { ...(s.saveLimits || {}), limits: readSaveLimits() };
    s.dimensions = readDimTune();
    try {
      await api('api/perf/settings', s);
      perfSettings = s;
      formMsg('pn-perf-msg', 'Saved.', true);
    } catch (err) {
      formMsg('pn-perf-msg', err.message, false);
    }
  });

  const dimLabel = (id) => ({ 'minecraft:overworld': 'Overworld', 'minecraft:the_nether': 'Nether', 'minecraft:the_end': 'End' }[id] || id);

  /** The laggiest chunks and the frozen ones in one list; each row has its own Frozen switch. */
  let hotspots = null;
  let blockUpdates = null;
  async function loadHotspots() {
    try {
      const w = await api('dashboard/api/window?m=15');
      hotspots = w.hotspots || [];
      blockUpdates = w.blockUpdates || [];
    } catch (e) {
      hotspots = null;
      blockUpdates = null;
    }
    renderFrozen();
    renderRedstone();
    renderChunkSummary();
  }

  /** Copy-a-teleport and open-on-the-map buttons for a spot. */
  function spotActions(dim, x, y, z) {
    const tp = `/execute in ${dim} run tp @s ${x} ${y == null ? '~' : y + 1} ${z}`;
    return `<span class="pn-spot-actions"><button type="button" class="np-btn small" data-copy="${esc(tp)}" title="Copy: ${esc(tp)}"><i class="bi bi-clipboard"></i> Teleport</button>`
      + `<a class="np-btn small" href="map/#${esc(dim.replace(':', '_').replace(/[^a-z0-9_.-]/g, '_'))}/${x}/${z}/2" target="_blank" rel="noopener" title="Show on the map"><i class="bi bi-map"></i></a></span>`;
  }

  function renderRedstone() {
    const table = $('pn-redstone');
    if (!blockUpdates || !blockUpdates.length) {
      table.innerHTML = `<tbody><tr><td>${blockUpdates ? 'Nothing busy right now. 👍' : 'Shows while the server runs.'}</td></tr></tbody>`;
      return;
    }
    table.innerHTML = `<thead><tr><th>Where</th><th>Block</th><th class="num">Updates/s</th><th class="num">Active</th><th></th></tr></thead><tbody>${blockUpdates.map((u) => `<tr>
      <td>${esc(dimLabel(u.dimension))} <small>${u.x}, ${u.y}, ${u.z}</small></td>
      <td>${u.block ? esc(shortId(u.block).replace(/_/g, ' ')) : '–'}</td>
      <td class="num">${u.perSecond >= 10 ? Math.round(u.perSecond) : Number(u.perSecond).toFixed(1)}</td>
      <td class="num"><span class="pn-bar" style="--v:${Math.min(100, u.activePercent)}%"></span>${Math.round(u.activePercent)}%</td>
      <td class="num">${spotActions(u.dimension, u.x, u.y, u.z)}</td></tr>`).join('')}</tbody>`;
  }

  function renderChunkSummary() {
    const box = $('pn-chunk-summary');
    if (!hotspots) { box.innerHTML = ''; return; }
    const top = hotspots[0];
    const frozen = ((perfSettings && perfSettings.frozen) || []).length;
    const busy = blockUpdates && blockUpdates[0];
    const tile = (icon, label, value, sub, cls) => `<div class="pn-csum ${cls || ''}"><i class="bi ${icon}"></i><span><small>${label}</small><b>${value}</b>${sub ? `<small>${sub}</small>` : ''}</span></div>`;
    box.innerHTML = tile('bi-fire', 'Laggiest chunk', top ? `${top.ms.toFixed(2)} ms` : '–', top ? `${esc(dimLabel(top.dimension))} · x ${top.blockX}, z ${top.blockZ}` : 'nothing stands out', top && top.ms > 5 ? 'warn' : '')
      + tile('bi-lightning-charge', 'Busiest redstone', busy ? `${Math.round(busy.perSecond)}/s` : '–', busy ? `${esc(busy.block ? shortId(busy.block).replace(/_/g, ' ') : '')} · ${busy.x}, ${busy.y}, ${busy.z}` : 'quiet', busy && busy.perSecond > 200 ? 'warn' : '')
      + tile('bi-snow', 'Frozen chunks', String(frozen), frozen ? 'stopped until you unfreeze them' : 'none', frozen ? 'cold' : '')
      + tile('bi-pin-map', 'Loaded without players', $('pn-loaded-count').textContent || '0', 'see below');
  }

  const chunkKey = (dim, x, z) => `${dim}|${x}|${z}`;

  function renderFrozen() {
    const table = $('pn-hotspots');
    const frozen = (perfSettings && perfSettings.frozen) || [];
    const frozenKeys = new Set(frozen.map((c) => chunkKey(c.dimension, c.x, c.z)));
    $('pn-frozen-count').textContent = frozen.length ? `${frozen.length} frozen` : '';
    const rows = (hotspots || []).map((h) => ({ dim: h.dimension, x: h.chunkX, z: h.chunkZ, h }));
    const listed = new Set(rows.map((r) => chunkKey(r.dim, r.x, r.z)));
    // Frozen chunks don't tick, so they drop out of the laggiest list: keep them here anyway.
    for (const c of frozen) if (!listed.has(chunkKey(c.dimension, c.x, c.z))) rows.push({ dim: c.dimension, x: c.x, z: c.z });
    if (!rows.length) {
      table.innerHTML = `<tbody><tr><td>${hotspots ? 'No data yet. The live monitor finds these (Performance → Live); it needs a few minutes.' : 'Shows while the server runs.'}</td></tr></tbody>`;
      return;
    }
    const typeName = (t) => (t && !t.includes('<null>') ? shortId(t).replace(/_/g, ' ') : '');
    table.innerHTML = `<thead><tr><th>Where</th><th class="num">ms per tick</th><th class="num">Mobs</th><th class="num">Block entities</th><th>Most of it</th><th></th><th class="num">Frozen</th></tr></thead><tbody>${rows.map((r) => {
      const on = frozenKeys.has(chunkKey(r.dim, r.x, r.z));
      const h = r.h;
      const where = `${esc(dimLabel(r.dim))} <small>x ${h ? h.blockX : r.x * 16 + 8}, z ${h ? h.blockZ : r.z * 16 + 8} · chunk ${r.x}, ${r.z}</small>`;
      const stats = h
        ? `<td class="num">${h.ms.toFixed(2)}</td><td class="num">${h.entities}</td><td class="num">${h.blockEntities}</td><td>${typeName(h.topType) ? `${esc(typeName(h.topType))} × ${h.topTypeCount}` : '<span class="pn-muted">mixed</span>'}</td>`
        : '<td class="num pn-muted">–</td><td class="num pn-muted">–</td><td class="num pn-muted">–</td><td class="pn-muted">not ticking</td>';
      return `<tr class="pn-chunk${on ? ' frozen' : ''}"><td>${where}</td>${stats}<td class="num">${spotActions(r.dim, h ? h.blockX : r.x * 16 + 8, null, h ? h.blockZ : r.z * 16 + 8)}</td>
        <td class="num"><label class="np-switch" title="Freeze this chunk"><input type="checkbox" data-freeze data-dim="${esc(r.dim)}" data-x="${r.x}" data-z="${r.z}"${on ? ' checked' : ''}><span></span></label></td></tr>`;
    }).join('')}</tbody>`;
  }

  $('pn-hotspots').addEventListener('change', async (e) => {
    const f = e.target.closest('[data-freeze]');
    if (!f) return;
    const on = f.checked;
    if (on && !confirm('Freeze this chunk? Everything in it stops (mobs, furnaces, hoppers, farms) until you switch it off again.')) {
      f.checked = false;
      return;
    }
    f.disabled = true;
    try {
      const res = await api('api/perf/freeze', { dimension: f.dataset.dim, x: f.dataset.x, z: f.dataset.z, on });
      perfSettings.frozen = res.frozen;
      // Only this row changes; the list keeps its order.
      f.closest('tr').classList.toggle('frozen', on);
      $('pn-frozen-count').textContent = res.frozen.length ? `${res.frozen.length} frozen` : '';
    } catch (err) {
      f.checked = !on;
      alert(err.message);
    } finally {
      f.disabled = false;
    }
  });

  // Copy buttons anywhere in the panel (teleport commands and the like).
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b || b.closest('#pn-dashboard-frame')) return;
    try {
      await navigator.clipboard.writeText(b.dataset.copy);
      const was = b.innerHTML;
      b.innerHTML = '<i class="bi bi-check2"></i> Copied';
      setTimeout(() => { b.innerHTML = was; }, 1400);
    } catch (err) { prompt('Copy this:', b.dataset.copy); }
  });

  // What's out there: every kind of entity, with Remove per kind.
  let census = null;
  async function loadCensus() {
    try {
      census = await api('dashboard/api/cleanup/census');
    } catch (err) {
      census = null;
    }
    const dims = (worldDims || []).length ? worldDims.map((d) => d.id || d) : [...new Set(((census && census.types) || []).map((t) => t.topDimension).filter(Boolean))];
    const sel = $('pn-census-dim');
    if (sel.options.length <= 1 && dims.length) sel.innerHTML = '<option value="">All dimensions</option>' + dims.map((d) => `<option value="${esc(d)}">${esc(dimLabel(d))}</option>`).join('');
    renderCensus();
  }

  function renderCensus() {
    const table = $('pn-census');
    if (!census) { table.innerHTML = '<tbody><tr><td>Shows while the server runs.</td></tr></tbody>'; $('pn-census-total').textContent = ''; return; }
    $('pn-census-total').textContent = `${num(census.total)} entities`;
    const q = $('pn-census-search').value.trim().toLowerCase();
    const rows = census.types.filter((t) => !q || t.type.includes(q));
    const max = Math.max(1, ...census.types.map((t) => t.count));
    table.innerHTML = rows.length ? `<thead><tr><th>Kind</th><th class="num">How many</th><th class="num">May go</th><th>Most in one chunk</th><th></th></tr></thead><tbody>${rows.map((t) => `<tr>
      <td class="name">${esc(shortId(t.type).replace(/_/g, ' '))}<small>${esc(t.type)}</small></td>
      <td class="num"><span class="pn-bar" style="--v:${(t.count / max) * 100}%"></span>${num(t.count)}</td>
      <td class="num">${t.removable ? num(t.removable) : '<span class="pn-muted">0</span>'}</td>
      <td>${t.topDimension ? `<span class="pn-census-top"><span><b>${t.topCount}</b><small>${esc(dimLabel(t.topDimension))} · x ${t.topX * 16 + 8}, z ${t.topZ * 16 + 8}</small></span>${spotActions(t.topDimension, t.topX * 16 + 8, null, t.topZ * 16 + 8)}</span>` : ''}</td>
      <td class="num">${t.removable && can('settings.server') ? `<button type="button" class="np-btn small danger" data-census-remove="${esc(t.type)}">Remove</button>` : ''}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td>Nothing matches.</td></tr></tbody>';
  }

  $('pn-census-search').addEventListener('input', renderCensus);
  $('pn-census-reload').addEventListener('click', loadCensus);
  $('pn-census').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-census-remove]');
    if (!b) return;
    const type = b.dataset.censusRemove;
    const dim = $('pn-census-dim').value;
    const q = `kind=type&type=${encodeURIComponent(type)}${dim ? '&dimension=' + encodeURIComponent(dim) : ''}`;
    try {
      const p = await api('dashboard/api/cleanup/preview?' + q);
      if (p.error) { alert(p.error); return; }
      if (!p.remove) { alert('None of these may go (named, tamed, leashed, ridden or persistent).'); return; }
      if (!confirm(`Remove ${p.remove} × ${shortId(type)}${dim ? ' in ' + dimLabel(dim) : ''}?${p.kept ? ` ${p.kept} stay (named, tamed, leashed…).` : ''}`)) return;
      const r = await api('dashboard/api/cleanup/run?' + q, {});
      b.closest('td').innerHTML = `<span class="good">Removed ${r.remove}</span>`;
      setTimeout(loadCensus, 1500);
    } catch (err) {
      alert(err.message);
    }
  });

  document.querySelector('.np-tab-panel[data-tab="cleanup"]').addEventListener('click', async (e) => {
    const c = e.target.closest('[data-cleanup]');
    if (!c) return;
    const kind = c.dataset.cleanup;
    const run = c.dataset.run === '1';
    const note = $(kind === 'items' ? 'pn-cl-items-note' : 'pn-cl-excess-note');
    const per = Math.max(1, Math.min(500, parseInt($('pn-cl-per').value, 10) || 24));
    $('pn-cl-per').value = per;
    if (run && !confirm(kind === 'items' ? 'Remove all dropped items and XP orbs in loaded chunks?' : `Remove mobs over ${per} of one kind per chunk?`)) return;
    const q = kind === 'items' ? 'kind=items' : `kind=excess&perChunk=${per}`;
    try {
      const r = run ? await api('dashboard/api/cleanup/run?' + q, {}) : await api('dashboard/api/cleanup/preview?' + q);
      if (kind === 'items') {
        note.textContent = `${run ? 'Removed' : 'Lying around'}: ${r.items} items, ${r.xp} XP orbs`;
        $('pn-cl-table-wrap').hidden = true;
      } else {
        if (r.error) { note.textContent = r.error; return; }
        note.textContent = r.remove ? `${run ? 'Removed' : 'Would remove'} ${r.remove} mobs in ${r.chunkCount} chunks` : `No chunk has more than ${per} of one kind.`;
        $('pn-cl-table-wrap').hidden = !r.chunks.length || run;
        $('pn-cl-table').innerHTML = `<thead><tr><th>Where</th><th>Kind</th><th class="num">There</th><th class="num">Limit</th><th class="num">Would go</th></tr></thead><tbody>${r.chunks.map((x) =>
          `<tr><td>${esc(dimLabel(x.dimension))} <small>x ${x.x * 16}, z ${x.z * 16}</small></td><td>${esc(x.type.replace('minecraft:', ''))}</td><td class="num">${x.count}</td><td class="num">${x.limit ?? ''}</td><td class="num">${x.remove}</td></tr>`).join('')}</tbody>`;
      }
    } catch (err) {
      note.textContent = err.message;
    }
  });

  // ── Settings → Maintenance ──────────────────────────────────────────────

  /** A MOTD with § codes as it looks in the server list (MC_COLORS at the top). */
  function motdHtml(text) {
    let out = '';
    let style = { color: '#AAAAAA', b: false, i: false, u: false, s: false };
    const parts = String(text || '').replace(/\\n/g, '\n').split(/(§[0-9a-fk-or])/i);
    for (const part of parts) {
      const m = part.match(/^§([0-9a-fk-or])$/i);
      if (m) {
        const c = m[1].toLowerCase();
        if (MC_COLORS[c]) style = { color: MC_COLORS[c], b: false, i: false, u: false, s: false };
        else if (c === 'l') style.b = true;
        else if (c === 'o') style.i = true;
        else if (c === 'n') style.u = true;
        else if (c === 'm') style.s = true;
        else if (c === 'r') style = { color: '#AAAAAA', b: false, i: false, u: false, s: false };
        continue;
      }
      if (!part) continue;
      const deco = [style.u && 'underline', style.s && 'line-through'].filter(Boolean).join(' ');
      out += `<span style="color:${style.color};${style.b ? 'font-weight:700;' : ''}${style.i ? 'font-style:italic;' : ''}${deco ? `text-decoration:${deco};` : ''}">${esc(part).replace(/\n/g, '<br>')}</span>`;
    }
    return out || '&nbsp;';
  }

  let mtData = null;
  let mtStaff = new Set();
  let mtTicks = 0;

  /** Operators change in game and in the console: the list follows, keeping ticks not saved yet. */
  async function refreshStaffList() {
    if (!mtData || document.activeElement === $('pn-mt-add')) return;
    try {
      const fresh = await api('api/maintenance');
      if (JSON.stringify(fresh.players) !== JSON.stringify(mtData.players)) {
        mtData.players = fresh.players;
        renderStaff();
      }
    } catch (e) { /* next time */ }
  }

  /** Known players as checkboxes; ticked ones may join during maintenance. Operators are always ticked. */
  function renderStaff() {
    const q = $('pn-mt-filter').value.trim().toLowerCase();
    const players = [...(mtData ? mtData.players : [])];
    for (const n of mtStaff) if (!players.some((p) => p.name.toLowerCase() === n)) players.push({ name: n, op: false });
    players.sort((a, b) => (b.op - a.op) || (mtStaff.has(b.name.toLowerCase()) - mtStaff.has(a.name.toLowerCase())) || a.name.localeCompare(b.name));
    const shown = players.filter((p) => !q || p.name.toLowerCase().includes(q));
    const editable = can('players.manage');
    setHtml($('pn-mt-staff'), shown.map((p) => `<label class="pn-staff-item${p.op ? ' op' : ''}">
        <input type="checkbox" data-staff="${esc(p.name.toLowerCase())}" ${p.op || mtStaff.has(p.name.toLowerCase()) ? 'checked' : ''} ${p.op || !editable ? 'disabled' : ''}>
        <img src="https://mc-heads.net/avatar/${encodeURIComponent(p.name)}/20" alt="" width="20" height="20" loading="lazy"><span>${esc(p.name)}</span>${p.op ? '<small>operator</small>' : ''}</label>`).join('')
      || `<p class="pn-hint">${q ? 'Nobody by that name yet: add it above.' : 'Nobody has joined yet: add names above.'}</p>`);
  }

  $('pn-mt-filter').addEventListener('input', renderStaff);
  $('pn-mt-filter').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  $('pn-mt-staff').addEventListener('change', (e) => {
    const n = e.target.dataset.staff;
    if (!n) return;
    if (e.target.checked) mtStaff.add(n); else mtStaff.delete(n);
  });
  const addStaff = () => {
    const name = $('pn-mt-add').value.trim();
    if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) return formMsg('pn-mt-msg', 'Minecraft names are 1–16 letters, digits or _.', false);
    mtStaff.add(name.toLowerCase());
    $('pn-mt-add').value = '';
    renderStaff();
  };
  $('pn-mt-add-btn').addEventListener('click', addStaff);
  $('pn-mt-add').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addStaff(); } });

  async function loadMaintenance() {
    try {
      mtData = await api('api/maintenance');
    } catch (e) {
      formMsg('pn-mt-msg', e.message, false);
      return;
    }
    const s = mtData.settings;
    const form = $('pn-mt-form');
    form.enabled.checked = s.enabled;
    form.countdown.value = s.countdown;
    form.motd.value = s.motd;
    form.kickMessage.value = s.kickMessage;
    mtStaff = new Set((s.staff || []).map((n) => n.toLowerCase()));
    renderStaff();
    $('pn-mt-preview').innerHTML = motdHtml(s.motd);
    const editable = can('players.manage');
    form.querySelectorAll('input, textarea, button').forEach((el) => { el.disabled = !editable; });
    Dirty.reset('maintenance');
  }

  $('pn-mt-form').motd.addEventListener('input', (e) => { $('pn-mt-preview').innerHTML = motdHtml(e.target.value); });
  $('pn-mt-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const turningOn = f.enabled.checked && !(mtData && mtData.settings.enabled);
    if (turningOn && !confirm('Switch maintenance on? Everyone but operators and staff is warned and then kicked.')) return;
    try {
      const res = await api('api/maintenance', { enabled: f.enabled.checked, countdown: Number(f.countdown.value) || 0, motd: f.motd.value,
        kickMessage: f.kickMessage.value, staff: [...mtStaff] });
      formMsg('pn-mt-msg', res.running ? 'Saved, applies within a few seconds.' : 'Saved; applies when the server starts.', true);
      loadMaintenance();
      pollServer();
    } catch (err) {
      formMsg('pn-mt-msg', err.message, false);
    }
  });

  // ── Settings → Server list ───────────────────────────────────────────────

  async function loadServerList() {
    let d;
    try {
      d = await api('api/serverlist');
    } catch (e) {
      formMsg('pn-sl-msg', e.message, false);
      return;
    }
    const form = $('pn-sl-form');
    form.motd.value = d.motd.replace(/\\n/g, '\n');
    motdState = d.motds || { rotate: false, list: [] };
    renderMotds();
    $('pn-sl-preview').innerHTML = motdHtml(form.motd.value);
    $('pn-sl-players').textContent = `0/${d.maxPlayers}`;
    const editable = can('settings.server');
    form.querySelectorAll('textarea, button').forEach((el) => { el.disabled = !editable; });
    document.querySelectorAll('.pn-icon-slot').forEach((slot) => {
      const img = slot.querySelector('img');
      const empty = slot.querySelector('.pn-logo-preview span');
      img.onload = () => { img.hidden = false; empty.hidden = true; };
      img.onerror = () => { img.hidden = true; empty.hidden = false; };
      img.src = `api/serverlist/icon/${slot.dataset.icon}?t=${Date.now()}`;
      slot.querySelectorAll('input, button').forEach((el) => { el.disabled = !editable; });
    });
    const icon = $('pn-sl-preview-icon');
    icon.onerror = () => { icon.src = 'img/apple-touch-icon.png'; icon.onerror = null; };
    icon.src = `api/serverlist/icon/normal?t=${Date.now()}`;
  }

  let motdState = { rotate: false, list: [] };

  function renderMotds() {
    $('pn-motd-rotate').checked = !!motdState.rotate;
    const editable = can('settings.server');
    $('pn-motd-rotate').disabled = !editable;
    $('pn-motd-list').innerHTML = motdState.list.map((m, i) => `<div class="pn-motd-item${m.on ? '' : ' off'}" data-i="${i}">
        <label class="np-check" title="Can be picked"><input type="checkbox" data-motd-on ${m.on ? 'checked' : ''} ${editable ? '' : 'disabled'}></label>
        <div class="pn-motd-preview">${motdHtml(m.text)}</div>
        ${editable ? `<div class="pn-row-actions"><button type="button" class="np-btn small" data-motd-edit title="Edit"><i class="bi bi-pencil"></i></button>
        <button type="button" class="np-btn small danger" data-motd-del title="Remove"><i class="bi bi-trash3"></i></button></div>` : ''}</div>`).join('')
      || '<p class="pn-hint">No messages yet: write one above and press <b>Add to the collection</b>.</p>';
  }

  async function saveMotds(note) {
    try {
      await api('api/serverlist/motds', motdState);
      if (note) formMsg('pn-sl-msg', note, true);
    } catch (err) {
      formMsg('pn-sl-msg', err.message, false);
    }
    renderMotds();
  }

  /** Index of the message being edited, so "Add" saves it in place. */
  let motdEditing = -1;
  $('pn-motd-add').addEventListener('click', () => {
    const text = $('pn-sl-form').motd.value;
    if (!text.trim()) return formMsg('pn-sl-msg', 'Write a message first.', false);
    if (motdEditing >= 0 && motdState.list[motdEditing]) motdState.list[motdEditing].text = text;
    else motdState.list.push({ text, on: true });
    const note = motdEditing >= 0 ? 'Changed in the collection.' : 'Added to the collection.';
    motdEditing = -1;
    $('pn-motd-add').innerHTML = '<i class="bi bi-plus-lg"></i> Add to the collection';
    saveMotds(note);
  });
  $('pn-motd-rotate').addEventListener('change', (e) => {
    motdState.rotate = e.target.checked;
    saveMotds(e.target.checked ? 'A random ticked message is used from the next start.' : 'The message stays as it is.');
  });
  $('pn-motd-list').addEventListener('click', (e) => {
    const row = e.target.closest('[data-i]');
    if (!row) return;
    const i = Number(row.dataset.i);
    if (e.target.closest('[data-motd-del]')) {
      if (!confirm('Remove this message from the collection?')) return;
      motdState.list.splice(i, 1);
      if (motdEditing === i) motdEditing = -1;
      saveMotds('Removed.');
    } else if (e.target.closest('[data-motd-edit]')) {
      const t = $('pn-sl-form').motd;
      t.value = motdState.list[i].text;
      $('pn-sl-preview').innerHTML = motdHtml(t.value);
      motdEditing = i;
      $('pn-motd-add').innerHTML = '<i class="bi bi-check2"></i> Save in the collection';
      t.focus();
      t.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  });
  $('pn-motd-list').addEventListener('change', (e) => {
    if (!e.target.matches('[data-motd-on]')) return;
    motdState.list[Number(e.target.closest('[data-i]').dataset.i)].on = e.target.checked;
    saveMotds();
  });

  $('pn-sl-colors').innerHTML = Object.entries(MC_COLORS).map(([c, hex]) => `<button type="button" class="pn-color" data-code="§${c}" title="§${c}" style="background:${hex}"></button>`).join('')
    + ['l', 'o', 'n', 'm', 'r'].map((c) => `<button type="button" class="pn-color pn-fmt" data-code="§${c}" title="§${c}">${{ l: '<b>B</b>', o: '<i>I</i>', n: '<u>U</u>', m: '<s>S</s>', r: '↺' }[c]}</button>`).join('');
  $('pn-sl-colors').addEventListener('click', (e) => {
    const b = e.target.closest('[data-code]');
    if (!b) return;
    const t = $('pn-sl-form').motd;
    const at = t.selectionStart ?? t.value.length;
    t.value = t.value.slice(0, at) + b.dataset.code + t.value.slice(t.selectionEnd ?? at);
    t.focus();
    t.selectionStart = t.selectionEnd = at + 2;
    $('pn-sl-preview').innerHTML = motdHtml(t.value);
  });
  $('pn-sl-form').motd.addEventListener('input', (e) => { $('pn-sl-preview').innerHTML = motdHtml(e.target.value); });
  $('pn-sl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('api/serverlist/motd', { motd: e.target.motd.value });
      formMsg('pn-sl-msg', res.running ? 'Saved; shows after the next restart.' : 'Saved.', true);
    } catch (err) {
      formMsg('pn-sl-msg', err.message, false);
    }
  });
  document.querySelectorAll('.pn-icon-slot').forEach((slot) => {
    const which = slot.dataset.icon;
    slot.querySelector('input[type="file"]').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const form = new FormData();
      form.append('icon', file);
      try {
        const res = await fetch('api/serverlist/icon/' + which, { method: 'POST', headers: { 'X-NCC': '1' }, body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || res.statusText);
        formMsg('pn-icon-msg', which === 'maintenance' ? 'Saved; used while maintenance is on.' : 'Saved; shows after the next restart.', true);
        loadServerList();
      } catch (err) {
        formMsg('pn-icon-msg', err.message, false);
      }
    });
    slot.querySelector('[data-icon-remove]').addEventListener('click', async () => {
      try {
        await api('api/serverlist/icon/' + which + '/remove', {});
        formMsg('pn-icon-msg', 'Removed.', true);
        loadServerList();
      } catch (err) {
        formMsg('pn-icon-msg', err.message, false);
      }
    });
  });

  // ── Public pages → Info page ──────────────────────────────────────────────

  let infoData = null;
  let infoFiles = [];

  async function loadInfo() {
    try {
      [infoData, infoFiles] = await Promise.all([api('api/info'), api('api/configs').then((d) => d.files.map((f) => f.path)).catch(() => [])]);
    } catch (err) {
      return formMsg('pn-info-msg', err.message, false);
    }
    const s = infoData.settings;
    const f = $('pn-info-form');
    for (const k of ['enabled', 'properties', 'gamerules', 'packs', 'performance', 'commands', 'restart', 'claims', 'borders', 'tweaks', 'market', 'waypoints']) f.elements[k].checked = !!s[k];
    f.title.value = s.title || '';
    f.intro.value = s.intro || '';
    f.infoText.value = s.infoText || '';
    f.infoLabel.value = s.infoLabel || '';
    f.infoAddress.value = s.infoAddress || '';
    f.infoAddress.placeholder = infoData.autoAddress || 'https://info.example.com';
    $('pn-info-auto').textContent = infoData.autoAddress ? `Empty: ${infoData.autoAddress}` : 'Set this, INFO_HOST or PANEL_PUBLIC_URL, or /info has no link';
    // While it's off, the button opens an admin preview here (the public address shows "switched off").
    const url = !s.enabled ? new URL('info/?preview=1', location.href).href : infoData.host ? `https://${infoData.host}/` : new URL('info/', location.href).href;
    $('pn-info-open').href = url;
    $('pn-info-open').innerHTML = s.enabled ? '<i class="bi bi-box-arrow-up-right"></i> Open the page' : '<i class="bi bi-eye"></i> Preview the page';
    // Same wording as the map's card.
    $('pn-info-link').innerHTML = infoData.host
      ? `Public address: <a href="https://${esc(infoData.host)}/" target="_blank" rel="noopener">${esc(infoData.host)}</a>`
      : 'Set <code>INFO_HOST</code> (e.g. info.example.com) to give the page its own address.';
    $('pn-info-status').textContent = s.enabled ? 'It\'s public.' : 'It\'s off: nobody can open it; you can preview it from here.';
    $('pn-info-props').innerHTML = infoData.propertyKeys.map((k) => `<label class="np-check"><input type="checkbox" value="${esc(k)}" ${s.hiddenProperties.includes(k) ? 'checked' : ''}> ${esc(k)}</label>`).join('')
      || '<p class="pn-hint">Shows after the server has run once with the mod.</p>';
    renderInfoFiles();
    Dirty.reset('info');
  }

  function renderInfoFiles() {
    const q = $('pn-info-filter').value.trim().toLowerCase();
    const chosen = new Set(infoData ? infoData.settings.configs : []);
    const list = infoFiles.filter((p) => !q || p.toLowerCase().includes(q));
    $('pn-info-configs').innerHTML = list.map((p) => `<label class="np-check"><input type="checkbox" value="${esc(p)}" ${chosen.has(p) ? 'checked' : ''}> ${esc(p.replace(/^config\//, ''))}</label>`).join('')
      || '<p class="pn-hint">No config files found.</p>';
  }

  // ── Own commands: links, texts and aliases ──

  const own = { list: [], dirty: false };
  const OWN_TYPES = { link: ['bi-link-45deg', 'Link'], text: ['bi-card-text', 'Text'], alias: ['bi-arrow-return-right', 'Alias'] };
  const OWN_LEVELS = ['Everyone', 'Level 1 (moderators)', 'Level 2 (game masters)', 'Level 3 (admins)', 'Level 4 (owners)'];

  async function loadOwnCommands() {
    if (own.dirty) return;
    try {
      own.list = (await api('api/links')).links;
      renderOwn();
      Dirty.reset('owncommands');
    } catch (err) {
      formMsg('pn-own-msg', err.message, false);
    }
  }

  function renderOwn() {
    const edit = can('settings.server');
    $('pn-own').innerHTML = own.list.map((c, i) => {
      const t = c.type || 'link';
      const fields = t === 'link' ? `
          <label class="pn-field"><span>Text before the link</span><input type="text" data-k="text" value="${esc(c.text)}" placeholder="Join our Discord:" maxlength="200"></label>
          <label class="pn-field"><span>Link text</span><input type="text" data-k="label" value="${esc(c.label)}" placeholder="the address" maxlength="80"></label>
          <label class="pn-field pn-own-wide"><span>Address</span><input type="text" data-k="url" value="${esc(c.url)}" placeholder="https://discord.gg/…" maxlength="300"></label>`
        : t === 'text' ? `
          <label class="pn-field pn-own-wide"><span>Text (§ colour codes; each line is a chat line)</span><textarea data-k="body" rows="${Math.max(3, (c.body || '').split('\n').length + 1)}" maxlength="4000" placeholder="§6Server rules§r&#10;1. Be kind&#10;2. No griefing">${esc(c.body || '')}</textarea></label>`
        : `
          <label class="pn-field pn-own-wide"><span>Runs (one command per line, without /; <code>{player}</code> who typed it, <code>{args}</code> what came after)</span><textarea data-k="run" rows="${Math.max(2, (c.run || []).length + 1)}" spellcheck="false" placeholder="warp spawn">${esc((c.run || []).join('\n'))}</textarea></label>
          <label class="np-check"><input type="checkbox" data-k="asServer" ${c.asServer ? 'checked' : ''}> Run with the server's rights (lets players use commands they couldn't themselves; aim them at <code>{player}</code>)</label>`;
      return `<section class="pn-own-card" data-own="${i}">
        <div class="pn-own-head">
          <span class="pn-own-type"><i class="bi ${OWN_TYPES[t][0]}"></i></span>
          <span class="pn-own-slash">/</span><input type="text" class="pn-own-name" data-k="command" value="${esc(c.command)}" placeholder="name" maxlength="32">
          <select data-k="type" aria-label="Kind">${Object.entries(OWN_TYPES).map(([k, [, l]]) => `<option value="${k}" ${k === t ? 'selected' : ''}>${l}</option>`).join('')}</select>
          <button type="button" class="np-btn small danger" data-own-remove title="Remove"><i class="bi bi-trash"></i></button>
        </div>
        <div class="pn-own-grid">
          <label class="pn-field"><span>More names</span><input type="text" data-k="aliases" value="${esc((c.aliases || []).join(', '))}" placeholder="dc, chat"></label>
          <label class="pn-field"><span>Who may use it</span><select data-k="level">${OWN_LEVELS.map((l, n) => `<option value="${n}" ${n === (c.level || 0) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="pn-field"><span>Permission node (permissions mods)</span><input type="text" data-k="permission" value="${esc(c.permission || '')}" placeholder="nicecontrolcenter.command.${esc(c.command || 'name')}" maxlength="100"></label>
          ${fields}
        </div>
      </section>`;
    }).join('') || '<p class="np-empty">No own commands yet. Add a link (like /discord), a text (like /rules) or an alias (like /spawn).</p>';
    $('pn-own').querySelectorAll('input, select, textarea, button').forEach((el) => { el.disabled = !edit; });
    $('pn-own-save').disabled = !edit;
  }

  function ownChanged(rerender) {
    own.dirty = true;
    $('pn-own-save').disabled = false;
    formMsg('pn-own-msg', 'Not saved yet.', true);
    if (rerender) renderOwn();
  }

  $('pn-own').addEventListener('input', (e) => {
    const card = e.target.closest('[data-own]');
    const k = e.target.dataset.k;
    if (!card || !k) return;
    const c = own.list[+card.dataset.own];
    if (k === 'aliases') c.aliases = e.target.value.split(',').map((a) => a.trim()).filter(Boolean);
    else if (k === 'run') c.run = e.target.value.split('\n');
    else if (k === 'level') c.level = Number(e.target.value);
    else if (e.target.type === 'checkbox') c[k] = e.target.checked;
    else c[k] = e.target.value;
    ownChanged(k === 'type');
  });
  $('pn-own').addEventListener('click', (e) => {
    const b = e.target.closest('[data-own-remove]');
    if (!b) return;
    const i = +b.closest('[data-own]').dataset.own;
    if (!confirm(`Remove /${own.list[i].command || 'this command'}?`)) return;
    own.list.splice(i, 1);
    ownChanged(true);
  });
  $('pn-own-add').addEventListener('change', (e) => {
    const t = e.target.value;
    e.target.value = '';
    if (!t) return;
    const base = { type: t, command: '', aliases: [], text: '', label: '', url: '', run: [], asServer: false, body: '', level: 0, permission: '', description: '' };
    const ex = { link: { command: 'discord', text: 'Join our Discord:', url: '' }, text: { command: 'rules', body: '§6§lServer rules\n§71. Be kind to each other\n§72. No griefing or stealing' }, alias: { command: 'spawn', run: ['execute in minecraft:overworld run tp {player} 0 100 0'], asServer: true } }[t];
    own.list.push({ ...base, ...ex });
    ownChanged(true);
    $('pn-own').lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
  $('pn-own-save').addEventListener('click', async () => {
    const list = own.list.map((c) => ({ ...c, run: (c.run || []).map((r) => r.trim()).filter(Boolean) }));
    try {
      own.list = (await api('api/links', { links: list })).links;
      own.dirty = false;
      renderOwn();
      formMsg('pn-own-msg', serverRunning ? 'Saved. The commands change in game within a few seconds.' : 'Saved.', true);
    } catch (err) {
      formMsg('pn-own-msg', err.message, false);
    }
  });

  $('pn-info-filter').addEventListener('input', renderInfoFiles);
  $('pn-info-filter').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
  $('pn-info-configs').addEventListener('change', (e) => {
    const set = new Set(infoData.settings.configs);
    if (e.target.checked) set.add(e.target.value); else set.delete(e.target.value);
    infoData.settings.configs = [...set];
  });
  $('pn-info-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = {
      enabled: f.enabled.checked, title: f.title.value.trim() || 'Server info', intro: f.intro.value,
      properties: f.properties.checked, gamerules: f.gamerules.checked, packs: f.packs.checked, performance: f.performance.checked, commands: f.commands.checked, restart: f.restart.checked,
      claims: f.claims.checked, borders: f.borders.checked, tweaks: f.tweaks.checked, market: f.market.checked, waypoints: f.waypoints.checked,
      hiddenProperties: [...$('pn-info-props').querySelectorAll('input:checked')].map((i) => i.value),
      configs: infoData.settings.configs,
      infoAddress: f.infoAddress.value.trim(), infoText: f.infoText.value.trim(), infoLabel: f.infoLabel.value.trim(),
    };
    try {
      await api('api/info', body);
      infoData.settings = body;
      formMsg('pn-info-msg', body.enabled ? 'Saved; the page is public.' : 'Saved; the page is off.', true);
    } catch (err) {
      formMsg('pn-info-msg', err.message, false);
    }
  });

  // ── Quick search (Ctrl/⌘ K) ─────────────────────────────────────────────
  // Pages and sub-pages, plus every setting on the panel's own pages (by its label).

  let searchItems = [];
  let searchPick = 0;

  function buildSearch() {
    const items = [];
    NAV.forEach((g) => g.items.forEach((e) => subsOf(e).forEach((x) => {
      const multi = subsOf(e).length > 1;
      items.push({ tab: x.tab, title: multi ? `${e.label} › ${x.label}` : e.label, sub: x.desc, icon: e.icon, kind: 'page' });
    })));
    const pages = new Set(items.map((i) => i.tab));
    document.querySelectorAll('#pn-app .np-tab-panel[data-tab]').forEach((panel) => {
      const tab = panel.dataset.tab;
      if (!pages.has(tab)) return;
      const where = items.find((i) => i.tab === tab).title;
      panel.querySelectorAll('.np-card-title, .np-form-row, .pn-field > span, label.pn-field').forEach((el) => {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('input, select, textarea, .pn-comment, .pn-count, button').forEach((x) => x.remove());
        const text = clone.textContent.replace(/\s+/g, ' ').trim();
        if (text && text.length < 90 && !items.some((i) => i.tab === tab && i.title === text)) items.push({ tab, title: text, sub: where, el, icon: 'bi-sliders', kind: 'setting' });
      });
    });
    return items;
  }

  function renderSearch() {
    const q = $('pn-search-q').value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const hits = searchItems.filter((i) => words.every((w) => (i.title + ' ' + (i.sub || '')).toLowerCase().includes(w)))
      .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'page' ? -1 : 1)).slice(0, 12);
    searchPick = Math.min(searchPick, Math.max(0, hits.length - 1));
    $('pn-search-results').innerHTML = hits.length ? hits.map((h, i) => `<button type="button" role="option" class="pn-search-hit${i === searchPick ? ' active' : ''}" data-i="${searchItems.indexOf(h)}">
      <i class="bi ${h.icon}"></i><span><b>${esc(h.title)}</b><small>${esc(h.sub || '')}</small></span></button>`).join('')
      : '<p class="pn-search-none">Nothing found.</p>';
  }

  function openSearch() {
    if (!loggedIn) return;
    searchItems = buildSearch();
    searchPick = 0;
    $('pn-search').hidden = false;
    $('pn-search-q').value = '';
    renderSearch();
    $('pn-search-q').focus();
  }

  function closeSearch() {
    $('pn-search').hidden = true;
  }

  function goSearch(item) {
    closeSearch();
    selectTab(item.tab);
    if (!item.el) return;
    // Open folded sections around the setting, then point at it.
    for (let p = item.el.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true;
    setTimeout(() => {
      item.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      item.el.classList.add('pn-found');
      setTimeout(() => item.el.classList.remove('pn-found'), 1800);
    }, 60);
  }

  $('pn-search-key').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';
  $('pn-search-open').addEventListener('click', openSearch);
  $('pn-search').addEventListener('click', (e) => {
    if (e.target === $('pn-search')) return closeSearch();
    const hit = e.target.closest('[data-i]');
    if (hit) goSearch(searchItems[Number(hit.dataset.i)]);
  });
  $('pn-search-q').addEventListener('input', () => { searchPick = 0; renderSearch(); });
  $('pn-search-q').addEventListener('keydown', (e) => {
    const hits = [...$('pn-search-results').querySelectorAll('[data-i]')];
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      searchPick = (searchPick + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % Math.max(1, hits.length);
      renderSearch();
    } else if (e.key === 'Enter' && hits[searchPick]) {
      goSearch(searchItems[Number(hits[searchPick].dataset.i)]);
    } else if (e.key === 'Escape') {
      closeSearch();
    }
  });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('pn-search').hidden) openSearch(); else closeSearch();
    }
  });

  // ── Commands: grouped by the mod that adds them ───────────────────────────────

  const LEVELS = { 0: 'Everyone', 1: 'Op level 1', 2: 'Op level 2', 3: 'Op level 3', 4: 'Op level 4' };
  const LEVEL_HELP = { 0: 'Every player', 1: 'Operators (level 1: moderators, can bypass spawn protection)', 2: 'Operators (level 2: game masters, most cheats and command blocks)',
    3: 'Operators (level 3: admins, kick, ban and op)', 4: 'Operators (level 4: owners, everything incl. stop)' };
  let cmdData = null;

  async function loadCommands() {
    try {
      cmdData = await api('api/commands');
    } catch (e) {
      $('pn-cmd-groups').innerHTML = `<section class="np-card"><p class="pn-hint">${esc(e.message)}</p></section>`;
      return;
    }
    renderCommands();
  }

  function whoPill(c) {
    if (c.level === -1) return `<span class="pn-who special" title="No operator level passes the check: it needs a player, or a permission from a permissions mod">${c.permission ? 'Permission' : 'Special'}</span>`;
    return `<span class="pn-who l${c.level}" title="${esc(LEVEL_HELP[c.level] || '')}">${c.level === 0 ? '<i class="bi bi-people"></i> ' : '<i class="bi bi-shield-lock"></i> '}${LEVELS[c.level] || 'Level ' + c.level}</span>`;
  }

  function cmdRow(c, sub) {
    const desc = c.description ? esc(c.description) : (sub ? '' : '<span class="pn-muted">No description yet.</span>');
    const usage = (c.usage || []).filter((u) => u !== '/' + c.name || c.usage.length === 1);
    const edit = cmdData.canEdit ? `<button type="button" class="pn-cmd-edit" data-cmd-edit="${esc(c.name)}" title="Write a description"><i class="bi bi-pencil"></i></button>` : '';
    const search = [c.name, c.description, c.permission, c.aliasOf, ...(c.usage || [])].join(' ').toLowerCase();
    return `<div class="pn-cmd${sub ? ' sub' : ''}" data-search="${esc(search)}" data-level="${c.level}">
      <div class="pn-cmd-main">
        <code class="pn-cmd-name">/${esc(c.name)}</code>${c.aliasOf ? `<span class="pn-muted">same as /${esc(c.aliasOf)}</span>` : ''}
        <span class="pn-cmd-who">${whoPill(c)}${c.permission ? `<code class="pn-perm" title="Permission node (LuckPerms and other permissions mods)">${esc(c.permission)}</code>` : ''}</span>
      </div>
      <div class="pn-cmd-desc" data-cmd-desc="${esc(c.name)}">${desc}${c.custom ? ' <span class="pn-tag">yours</span>' : ''}${edit}</div>
      ${usage.length ? `<details class="pn-cmd-usage"><summary>How to use</summary>${usage.map((u) => `<code>${esc(u)}</code>`).join('')}</details>` : ''}
    </div>`;
  }

  function renderCommands() {
    const list = cmdData.commands || [];
    $('pn-cmd-note').textContent = !list.length
      ? (cmdData.running ? 'Loading… (needs the Nice Control Center mod 1.7.3 or newer)' : 'Shows after the server has run once with the mod.')
      : `${list.length} commands${cmdData.updated ? ` · read ${new Date(cmdData.updated).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}${cmdData.running ? '' : ' · the server is off, this is the last known list'}.`
        + ' Who may use a command is the lowest operator level that passes its check; a permissions mod like LuckPerms can change that with the permission nodes.';
    const groups = new Map();
    for (const c of list) {
      const key = c.mod || 'unknown';
      if (!groups.has(key)) groups.set(key, { name: c.modName || key, list: [] });
      groups.get(key).list.push(c);
    }
    // Minecraft first, the mods by name, unknown last.
    const order = [...groups].sort(([a, ga], [b, gb]) => (a === 'minecraft' ? -1 : b === 'minecraft' ? 1 : a === 'unknown' ? 1 : b === 'unknown' ? -1 : ga.name.localeCompare(gb.name)));
    $('pn-cmd-groups').innerHTML = order.map(([id, g]) => `<section class="np-card pn-cmd-group" id="cmd-${esc(id)}"${id === 'minecraft' ? ' data-folded' : ''}>
        <h3 class="np-card-title"><i class="bi ${id === 'minecraft' ? 'bi-box' : id === 'unknown' ? 'bi-question-circle' : 'bi-puzzle'}"></i> ${esc(g.name)} <span class="pn-count">${g.list.length}</span></h3>
        <div class="pn-cmd-list">${g.list.map((c) => cmdRow(c, false) + (c.subs || []).map((sc) => cmdRow(sc, true)).join('')).join('')}</div>
      </section>`).join('');
    setupFolding($('pn-cmd-groups'));
    filterCommands();
  }

  function filterCommands() {
    const words = $('pn-cmd-q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const who = document.querySelector('#pn-cmd-who .active').dataset.who;
    document.querySelectorAll('#pn-cmd-groups .pn-cmd-group').forEach((g) => {
      let shown = 0;
      g.querySelectorAll('.pn-cmd').forEach((row) => {
        const level = Number(row.dataset.level);
        const ok = words.every((w) => row.dataset.search.includes(w)) && (who === 'all' || (who === 'everyone' ? level === 0 : level !== 0));
        row.hidden = !ok;
        if (ok) shown++;
      });
      g.hidden = shown === 0;
      // While searching, matches show even in folded boxes.
      g.classList.toggle('pn-cmd-searching', words.length > 0);
    });
  }

  $('pn-cmd-q').addEventListener('input', filterCommands);
  $('pn-cmd-who').addEventListener('click', (e) => {
    const b = e.target.closest('[data-who]');
    if (!b) return;
    $('pn-cmd-who').querySelectorAll('.np-filter').forEach((x) => x.classList.toggle('active', x === b));
    filterCommands();
  });

  $('pn-cmd-groups').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cmd-edit]');
    if (!b) return;
    const name = b.dataset.cmdEdit;
    const c = cmdData.commands.flatMap((x) => [x, ...(x.subs || [])]).find((x) => x.name === name);
    const box = b.closest('.pn-cmd-desc');
    box.innerHTML = `<form class="pn-cmd-form"><input class="np-input" maxlength="300" value="${esc(c.custom ? c.description : '')}" placeholder="${esc(c.description || 'What does it do?')}">
      <button class="np-btn small primary">Save</button><button type="button" class="np-btn small" data-cancel>Cancel</button></form>`;
    const form = box.querySelector('form');
    form.querySelector('input').focus();
    form.querySelector('[data-cancel]').onclick = () => renderCommands();
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        await api('api/commands/describe', { name, description: form.querySelector('input').value });
        loadCommands();
      } catch (err) {
        alert(err.message);
      }
    };
  });

  // ── Folding cards (like the dashboard's): click a card's title ───────────────

  const FOLD_KEY = 'pn-folded';
  let folded = {};
  try { folded = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}') || {}; } catch (e) { /* none folded */ }

  function setupFolding(root) {
    root.querySelectorAll('.np-card').forEach((card) => {
      const title = card.querySelector(':scope > .np-card-title');
      if (!title || title.dataset.fold || card.closest('#pn-login')) return;
      title.dataset.fold = '1';
      const page = card.closest('.np-tab-panel');
      const id = card.id || (page ? page.dataset.tab : '') + ':' + title.textContent.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
      title.setAttribute('role', 'button');
      title.setAttribute('tabindex', '0');
      title.insertAdjacentHTML('beforeend', '<i class="bi bi-chevron-down np-collapse-caret"></i>');
      const apply = (on) => {
        card.classList.toggle('collapsed', on);
        title.setAttribute('aria-expanded', String(!on));
      };
      apply(id in folded ? folded[id] : card.hasAttribute('data-folded'));
      const toggle = (e) => {
        // Buttons and fields inside a title keep working.
        if (e.target.closest('button, a, input, select, label') && e.target.closest('button, a, input, select, label') !== title) return;
        const on = !card.classList.contains('collapsed');
        apply(on);
        folded[id] = on;
        try { localStorage.setItem(FOLD_KEY, JSON.stringify(folded)); } catch (err) { /* this visit only */ }
        if (!on && card.id === 'pn-stats-days' && statsData) renderStats(statsData);
      };
      title.addEventListener('click', toggle);
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle(e);
        }
      });
    });
  }
  setupFolding($('pn-app'));

  // ── Help for technical terms ─────────────────────────────────────────────

  const HELP = {
    mspt: 'Milliseconds per tick: how long the server needs for one game step. Under 50 is fine; above 50 the game slows down.',
    tps: 'Ticks per second: 20 means the game runs at full speed.',
    sim: 'Simulation distance: how far around players crops grow, mobs move and redstone runs (in chunks of 16 blocks).',
    view: 'View distance: how far players can see (in chunks). Costs memory and bandwidth, less so tick time.',
    soft: 'Soft border: the permanent area. Nothing inside it is ever reset.',
    hard: 'Hard border: the edge of the world. Nobody gets past it.',
  };
  function addHelp(root) {
    root.querySelectorAll('[data-help]:not([data-help-done])').forEach((el) => {
      el.dataset.helpDone = '1';
      const tip = HELP[el.dataset.help];
      if (!tip) return;
      const q = document.createElement('i');
      q.className = 'bi bi-question-circle pn-help';
      q.tabIndex = 0;
      q.title = tip;
      q.setAttribute('aria-label', tip);
      el.after(q);
    });
  }
  addHelp(document);

  // ── Themes and profile pictures ───────────────────────────────────────────

  const THEMES = [
    { id: 'dark', name: 'Dark', colors: ['#0b1018', '#121825', '#b6c8ff'] },
    { id: 'light', name: 'Light', colors: ['#f3f5f9', '#ffffff', '#3550c8'] },
    { id: 'midnight', name: 'Midnight', colors: ['#05070c', '#0c1019', '#8fb1ff'] },
    { id: 'forest', name: 'Forest', colors: ['#0b130e', '#122019', '#8fe3a8'] },
    { id: 'nether', name: 'Nether', colors: ['#150a09', '#22110e', '#ff9d6b'] },
    { id: 'end', name: 'The End', colors: ['#0d0a16', '#171225', '#d0a6ff'] },
    { id: 'ocean', name: 'Ocean', colors: ['#071217', '#0d1f27', '#7fdcf0'] },
    { id: 'sakura', name: 'Sakura', colors: ['#fbf3f6', '#ffffff', '#c2417a'] },
  ];
  const LIGHT_THEMES = ['light', 'sakura'];

  /** Applies a theme here and in the dashboard frame; saved in this browser and (save) with the account. */
  function setTheme(id, save) {
    document.documentElement.dataset.theme = id;
    try { localStorage.setItem('np-theme', id); } catch (e) { /* not remembered */ }
    try { $('pn-dashboard-frame').contentDocument.documentElement.dataset.theme = id; } catch (e) { /* not loaded */ }
    renderTheme();
    renderThemes();
    if (save && loggedIn) api('api/me/theme', { theme: id }).catch(() => {});
  }

  function renderThemes() {
    const box = $('pn-themes');
    if (!box) return;
    const now = document.documentElement.dataset.theme;
    box.innerHTML = THEMES.map((t) => `<button type="button" class="pn-theme-card${t.id === now ? ' active' : ''}" data-theme-pick="${t.id}" aria-pressed="${t.id === now}">
      <span class="pn-theme-swatch" style="background:${t.colors[0]}"><span style="background:${t.colors[1]}"></span><i style="background:${t.colors[2]}"></i></span>${esc(t.name)}</button>`).join('');
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-pick]');
    if (b) setTheme(b.dataset.themePick, true);
  });

  /** The account's picture in the navbar and on the Account page, or its first letter. */
  function showAvatar(fresh) {
    const url = me && me.avatar ? `api/avatar/${encodeURIComponent(me.user)}${fresh ? '?t=' + Date.now() : ''}` : null;
    for (const el of [$('pn-avatar'), $('pn-profile-avatar')]) {
      if (!el) continue;
      el.textContent = url ? '' : (me ? me.user : '?').slice(0, 1).toUpperCase();
      el.style.backgroundImage = url ? `url("${url}")` : '';
      el.classList.toggle('pic', !!url);
    }
    $('pn-avatar-remove').hidden = !(me && me.avatar);
    // No picture of its own: the face of the player with the account's name, when there is one.
    if (me && !me.avatar) {
      const img = new Image();
      img.onload = () => {
        for (const el of [$('pn-avatar'), $('pn-profile-avatar')]) {
          if (!el) continue;
          el.textContent = '';
          el.style.backgroundImage = `url("${img.src}")`;
          el.classList.add('pic');
        }
      };
      img.src = `api/avatar/${encodeURIComponent(me.user)}`;
    }
  }

  $('pn-avatar-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const form = new FormData();
    form.append('avatar', file);
    try {
      const res = await fetch('api/me/avatar', { method: 'POST', headers: { 'X-NCC': '1' }, body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      me.avatar = true;
      showAvatar(true);
      formMsg('pn-avatar-msg', 'Saved.', true);
    } catch (err) {
      formMsg('pn-avatar-msg', err.message, false);
    }
  });
  $('pn-avatar-remove').addEventListener('click', async () => {
    try {
      await api('api/me/avatar/remove', {});
      me.avatar = false;
      showAvatar(true);
    } catch (err) {
      formMsg('pn-avatar-msg', err.message, false);
    }
  });

  // ── Theme ──────────────────────────────────────────────────────────────

  function renderTheme() {
    const light = LIGHT_THEMES.includes(document.documentElement.dataset.theme);
    $('pn-theme').innerHTML = light ? '<i class="bi bi-moon-stars"></i>' : '<i class="bi bi-sun"></i>';
    $('pn-theme').title = light ? 'Switch to dark mode' : 'Switch to light mode';
  }
  // Quick switch between light and dark; the other themes are under your account.
  $('pn-theme').addEventListener('click', () => setTheme(LIGHT_THEMES.includes(document.documentElement.dataset.theme) ? 'dark' : 'light', true));
  renderTheme();

  // ── Claims ─────────────────────────────────────────────────────────────

  let clData = null;
  /** The claim open in the editor; {} for a new server claim. */
  let clOpen = null;
  /** Members as edited (uuid → {name, role}); saved with the claim. */
  let clMembers = [];

  const dimShort = (d) => { const n = dimName(d); return n === d ? d.replace(/^minecraft:/, '').replace(/_/g, ' ') : n; };
  const roleLabel = (id) => (clData && clData.roles.find((r) => r.id === id) || { label: id }).label;

  function clNotice(d) {
    const notes = [];
    if (!d.enabled) notes.push('Claims are <b>off</b>: nothing is protected and players can\'t claim. Switch them on under Settings.');
    if (!d.running) notes.push(d.hasWorld ? 'The server is off: you\'re editing the world file.' : 'There\'s no world yet.');
    if (d.busy) notes.push(esc(d.busy));
    const db = d.database;
    if (!db.configured) notes.push('No database: claims work, but aren\'t copied for a website.');
    else if (!db.ready || db.problem) notes.push('Database: ' + esc(db.problem || 'not ready'));
    else if (db.syncedAt) notes.push('Copied to the database ' + esc(dateTime(db.syncedAt)) + '.');
    return notes.join(' ');
  }

  async function loadClaims() {
    try {
      clData = await api('api/claims');
    } catch (e) {
      $('pn-cl-intro').textContent = e.message;
      return;
    }
    $('pn-cl-intro').innerHTML = 'Land players protect with the claim tool. ' + clNotice(clData);
    const dims = [...new Set(clData.claims.map((c) => c.dim))].sort();
    const sel = $('pn-cl-dim');
    const keep = sel.value;
    sel.innerHTML = '<option value="">All dimensions</option>' + dims.map((d) => `<option value="${esc(d)}">${esc(dimShort(d))}</option>`).join('');
    sel.value = dims.includes(keep) ? keep : '';
    $('pn-cl-add-role').innerHTML = clData.roles.map((r) => `<option value="${r.id}" ${r.id === 'BUILD' ? 'selected' : ''}>${esc(r.label)}</option>`).join('');
    renderClaims();
  }

  const DAY = 86400000;
  /** Expires within 30 days (or is due): the claim is highlighted. */
  const clSoon = (c) => c.expires > 0 && c.expires - Date.now() <= 30 * DAY;
  const clWhen = (expires) => { const days = Math.ceil((expires - Date.now()) / DAY); return days <= 0 ? 'due now' : days === 1 ? 'in 1 day' : `in ${days} days`; };

  /** The Expires cell: a date with how long until then, or why it never expires. */
  function clExpiry(c) {
    if (c.parent) return '<span class="pn-hint">with its claim</span>';
    if (!c.owner) return '<span class="pn-hint">never · server claim</span>';
    if (!clData.inactiveDays) return '<span class="pn-hint">never</span>';
    if (!c.expires) return '<span class="pn-hint" title="The owner hasn\'t been seen since claims started counting">–</span>';
    const kept = c.keepUntil && c.keepUntil >= c.expires ? ' <i class="bi bi-calendar-plus pn-hint" title="Extended by an admin"></i>' : '';
    const days = Math.ceil((c.expires - Date.now()) / DAY);
    return clSoon(c) ? `<span class="np-level ${days <= 7 ? 'poor' : 'warn'}" title="${esc(dateTime(c.expires))}">${clWhen(c.expires)}</span>${kept}`
      : `${esc(new Date(c.expires).toLocaleDateString(undefined, { dateStyle: 'medium' }))} <small class="pn-hint">${clWhen(c.expires)}</small>${kept}`;
  }

  function renderClaims() {
    if (!clData) return;
    const q = $('pn-cl-search').value.trim().toLowerCase();
    const dim = $('pn-cl-dim').value;
    const soon = $('pn-cl-soon').checked;
    const soonCount = clData.claims.filter(clSoon).length;
    $('pn-cl-soon-count').textContent = soonCount ? String(soonCount) : '';
    const byId = Object.fromEntries(clData.claims.map((c) => [c.id, c]));
    const rows = clData.claims.filter((c) => (!dim || c.dim === dim) && (!soon || clSoon(c)) && (!q || [c.displayName, c.ownerName || 'server', ...c.members.map((m) => m.name)]
      .some((t) => String(t).toLowerCase().includes(q))))
      .sort((a, b) => (a.parent ? byId[a.parent]?.displayName || '' : a.displayName).localeCompare(b.parent ? byId[b.parent]?.displayName || '' : b.displayName)
        || (a.parent ? 1 : 0) - (b.parent ? 1 : 0) || a.displayName.localeCompare(b.displayName));
    $('pn-claims-table').innerHTML = rows.length ? `<thead><tr><th>Claim</th><th>Owner</th><th>Where</th><th>Size</th><th>Members</th><th>Expires</th><th>Changed</th></tr></thead><tbody>${rows.map((c) => `
      <tr data-id="${esc(c.id)}" class="pn-cl-row${clSoon(c) ? ' pn-cl-soon' : ''}">
        <td>${c.parent ? '<span class="pn-hint">↳</span> ' : ''}<span class="pn-cl-dot" style="background:${esc(c.color)}"></span>${esc(c.displayName)}${c.subclaims ? ` <small class="pn-hint">${c.subclaims} sub</small>` : ''}</td>
        <td>${esc(c.ownerName || 'Server')}</td>
        <td>${esc(dimShort(c.dim))} ${Math.round((c.minX + c.maxX) / 2)}, ${Math.round((c.minZ + c.maxZ) / 2)}</td>
        <td>${c.width} × ${c.length} <small class="pn-hint">${c.area.toLocaleString()}</small></td>
        <td>${c.members.length ? esc(c.members.map((m) => m.name).join(', ')) : '<span class="pn-hint">–</span>'}</td>
        <td>${clExpiry(c)}</td>
        <td>${esc(dateTime(c.updated))}</td></tr>`).join('')}</tbody>`
      : `<tbody><tr><td class="pn-hint">${clData.claims.length ? (soon ? 'No claims expire within 30 days.' : 'Nothing matches.') : 'No claims yet.'}</td></tr></tbody>`;
  }

  function openClaim(c) {
    clOpen = c || {};
    const isNew = !c;
    const f = $('pn-cl-form');
    $('pn-cl-detail').hidden = false;
    $('pn-cl-title').textContent = isNew ? 'New claim' : c.displayName;
    $('pn-cl-sub').textContent = isNew ? 'A claim the server owns: no claim blocks needed, members as you like. Leave the owner empty, or give it to a player.'
      : `${c.parent ? 'Subclaim · ' : ''}${dimShort(c.dim)} · ${c.width} × ${c.length} (${c.area.toLocaleString()} blocks) · made ${dateTime(c.created)}`;
    f.querySelectorAll('[data-new]').forEach((el) => { el.hidden = !isNew; });
    f.querySelectorAll('[data-old]').forEach((el) => { el.hidden = isNew; });
    f.name.value = c ? c.name : '';
    f.description.value = c ? c.description || '' : '';
    f.announce.checked = !!(c && c.announce);
    f.color.value = c ? c.color.toLowerCase() : '#f2b233';
    f.ownerName.value = c ? c.ownerName || '' : '';
    f.ownerName.disabled = !!(c && c.parent);
    for (const k of ['minX', 'minZ', 'maxX', 'maxZ']) f[k].value = c ? c[k] : '';
    $('pn-cl-flags').innerHTML = clData.flags.map((fl) => `<label class="np-check"><input type="checkbox" name="flag-${fl.id}" ${c && c.flags[fl.id] ? 'checked' : ''}> ${esc(fl.label)}</label>`).join('');
    clMembers = c ? c.members.map((m) => ({ ...m })) : [];
    renderClMembers();
    if (c) renderClExpiry(c);
    renderClAdmin(c);
    const editable = can('claims.manage');
    f.querySelectorAll('input, select, button[type=submit], #pn-cl-delete, #pn-cl-add-btn').forEach((el) => { if (el.id !== 'pn-cl-close') el.disabled = !editable || (el === f.ownerName && c && c.parent); });
    Dirty.reset('claim');
    $('pn-cl-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /** Game-area options: on server claims and their subclaims (saved at once, apart from the form). */
  function renderClAdmin(c) {
    const parent = c && c.parent ? clData.claims.find((x) => x.id === c.parent) : null;
    const server = c && c.id && !(parent ? parent.owner : c.owner);
    $('pn-cl-admin').hidden = !server;
    if (!server) return;
    const a = c.admin || {};
    $('pn-cl-admin').querySelectorAll('[data-admin]').forEach((el) => { el.checked = el.dataset.admin in a ? !!a[el.dataset.admin] : el.dataset.admin === 'fightMobs'; el.disabled = !can('claims.manage'); });
    const noSlots = (c.kitItems || []).some((it) => it.slot < 0);
    $('pn-cl-kit-text').textContent = a.kit ? `Kit: ${a.kit} stack${a.kit === 1 ? '' : 's'} handed out on entering${a.moreKits ? ` (+${a.moreKits} more kit${a.moreKits === 1 ? '' : 's'}: each player gets one at random; add more with /claim admin kit add)` : ''}${noSlots ? '. Set before kits kept their slots: set it again to have every item land where it was' : ', each in its own slot (when that slot is free)'}.` : 'No kit: be in game with the items in your inventory, then:';
    $('pn-cl-kit-clear').hidden = !a.kit;
    $('pn-cl-kit-grid').hidden = !(c.kitItems && c.kitItems.length);
    $('pn-cl-kit-grid').innerHTML = c.kitItems && c.kitItems.length ? kitGrid(c.kitItems) : '';
    $('pn-cl-gamemode').value = a.gameMode || '';
    $('pn-cl-gamemode').disabled = !can('claims.manage');
    $('pn-cl-deaths').value = a.deaths || 0;
    $('pn-cl-deaths').disabled = !can('claims.manage');
    $('pn-cl-respawn-text').textContent = a.respawn
      ? `Respawn point: ${a.respawn} (set in game with /claim admin respawn set while standing there).`
      : 'Respawn point: where they entered. Set one in game with /claim admin respawn set while standing there.';
    $('pn-cl-respawn-clear').hidden = !a.respawn;
    if (!$('pn-cl-kit-from').value && me) $('pn-cl-kit-from').value = me.user;
  }

  /**
   * A kit drawn like the game's inventory: armour (head to feet) and off hand on top, the three inventory rows, then
   * the hotbar. Items without a slot (older kits) fill free slots the way the game does, hotbar first.
   */
  function kitGrid(items) {
    const at = new Map();
    for (const it of items) if (it.slot >= 0 && it.slot <= 40 && !at.has(it.slot)) at.set(it.slot, it);
    const order = [...Array(36).keys()];
    for (const it of items) {
      if (it.slot >= 0 && at.get(it.slot) === it) continue;
      const free = order.find((s) => !at.has(s));
      if (free !== undefined) at.set(free, it);
    }
    const cell = (s, hint) => {
      const it = at.get(s);
      if (!it) return `<span class="pn-kit-slot${hint ? ' pn-kit-' + hint : ''}"></span>`;
      const tip = JSON.stringify({ n: it.name + (it.count > 1 ? ` ×${it.count}` : ''), e: it.enchantments || [], id: it.id });
      const pic = it.icon ? `<img src="info/items/${esc(it.icon)}" alt="" width="32" height="32">` : `<b>${esc(it.name.slice(0, 3))}</b>`;
      return `<span class="pn-kit-slot filled${(it.enchantments || []).length ? ' ench' : ''}" data-itemtip="${esc(tip)}">${pic}${it.count > 1 ? `<small>${it.count}</small>` : ''}</span>`;
    };
    const row = (from, to) => `<div class="pn-kit-row">${Array.from({ length: to - from }, (_, i) => cell(from + i)).join('')}</div>`;
    return `<div class="pn-kit-row pn-kit-gear">${cell(39, 'head')}${cell(38, 'chest')}${cell(37, 'legs')}${cell(36, 'feet')}<span class="pn-kit-gap"></span>${cell(40, 'offhand')}</div>`
      + row(9, 18) + row(18, 27) + row(27, 36) + `<div class="pn-kit-hotbar">${row(0, 9)}</div>`;
  }

  // Item tooltips like the game's (name, enchantments, id), right away and following the cursor.
  (() => {
    const box = document.createElement('div');
    box.className = 'pn-itemtip';
    box.hidden = true;
    document.body.appendChild(box);
    let cur = null;
    const move = (e) => {
      const el = e.target.closest && e.target.closest('[data-itemtip]');
      if (!el) { cur = null; box.hidden = true; return; }
      if (el.dataset.itemtip !== cur) {
        cur = el.dataset.itemtip;
        let t;
        try { t = JSON.parse(cur); } catch (err) { t = { n: cur, e: [] }; }
        box.innerHTML = `<b>${esc(t.n)}</b>${(t.e || []).map((l) => `<span class="ench">${esc(l)}</span>`).join('')}${t.id ? `<span class="id">${esc(t.id)}</span>` : ''}`;
        box.hidden = false;
      }
      const pad = 14;
      let x = e.clientX + pad, y = e.clientY + pad;
      if (x + box.offsetWidth > innerWidth - 4) x = Math.max(4, e.clientX - pad - box.offsetWidth);
      if (y + box.offsetHeight > innerHeight - 4) y = Math.max(4, e.clientY - pad - box.offsetHeight);
      box.style.left = x + 'px';
      box.style.top = y + 'px';
    };
    document.addEventListener('mouseover', move);
    document.addEventListener('mousemove', (e) => { if (cur) move(e); });
    document.addEventListener('scroll', () => { cur = null; box.hidden = true; }, true);
  })();

  async function clAdminSend(body, done) {
    try {
      await api('api/claims/action', { claim: clOpen.id, ...body });
      formMsg('pn-cl-msg', done, true);
      await loadClaims();
      const fresh = clData.claims.find((x) => x.id === clOpen.id);
      if (fresh) { clOpen = fresh; renderClAdmin(fresh); }
    } catch (err) {
      formMsg('pn-cl-msg', err.message, false);
      renderClAdmin(clOpen);
    }
  }
  $('pn-cl-admin').addEventListener('change', (e) => {
    if (e.target.id === 'pn-cl-gamemode') {
      if (clOpen && clOpen.id) clAdminSend({ action: 'admin', gameMode: e.target.value }, 'Saved.');
      return;
    }
    if (e.target.id === 'pn-cl-deaths') {
      if (clOpen && clOpen.id) clAdminSend({ action: 'admin', deaths: Math.max(0, parseInt(e.target.value, 10) || 0) }, 'Saved.');
      return;
    }
    const k = e.target.dataset.admin;
    if (k && clOpen && clOpen.id) clAdminSend({ action: 'admin', [k]: e.target.checked }, 'Saved.');
  });
  $('pn-cl-kit-set').addEventListener('click', () => {
    if (clOpen && clOpen.id) clAdminSend({ action: 'kit', from: $('pn-cl-kit-from').value.trim() }, 'Kit saved from your inventory.');
  });
  $('pn-cl-respawn-clear').addEventListener('click', () => {
    if (clOpen && clOpen.id) clAdminSend({ action: 'admin', clearRespawn: true }, 'Respawn point cleared.');
  });
  $('pn-cl-kit-clear').addEventListener('click', () => {
    if (clOpen && clOpen.id && confirm('Clear the kit?')) clAdminSend({ action: 'admin', clearKit: true }, 'Kit cleared.');
  });

  /** The editor's Expiry line and the extend buttons (owned claims, with a limit set). */
  function renderClExpiry(c) {
    let text;
    if (c.parent) text = 'Goes with the claim around it.';
    else if (!c.owner) text = 'Server claims never expire.';
    else if (!clData.inactiveDays) text = 'Never: claims don\'t expire (Claims → Settings → "Claims of players away … days" is 0).';
    else if (!c.expires) text = `${esc(c.ownerName || 'The owner')} hasn't been seen yet, so it doesn't expire for now.`;
    else {
      const why = c.keepUntil && c.keepUntil >= c.expires ? 'extended by an admin'
        : `${clData.inactiveDays} days after ${esc(c.ownerName)} was last seen (${esc(dateTime(c.ownerLastSeen))})`;
      text = `<b class="${clSoon(c) ? 'pn-cl-expiry--soon' : ''}">${esc(new Date(c.expires).toLocaleDateString(undefined, { dateStyle: 'long' }))}</b> (${clWhen(c.expires)}), ${why}. `
        + 'Then it goes to a co-owner who still plays, or is removed. Playing again pushes it back.';
    }
    $('pn-cl-expiry').innerHTML = text;
    $('pn-cl-keep').hidden = !!c.parent || !c.owner || !clData.inactiveDays || !can('claims.manage');
    $('pn-cl-keep-clear').hidden = !c.keepUntil;
  }

  $('pn-cl-keep').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-keep]');
    if (!b || !clOpen || !clOpen.id) return;
    const days = Number(b.dataset.keep);
    // From the later of today and the current expiry, so +30 days is always 30 more.
    const from = Math.max(Date.now(), clOpen.expires || 0);
    try {
      await api('api/claims/action', { action: 'keep', claim: clOpen.id, until: days ? from + days * DAY : 0 });
      formMsg('pn-cl-msg', days ? `Kept ${days === 365 ? 'a year' : days + ' days'} longer.` : 'Extension removed.', true);
      await loadClaims();
      const fresh = clData.claims.find((x) => x.id === clOpen.id);
      if (fresh) { clOpen = fresh; renderClExpiry(fresh); }
    } catch (err) {
      formMsg('pn-cl-msg', err.message, false);
    }
  });

  function renderClMembers() {
    $('pn-cl-members').innerHTML = clMembers.length ? clMembers.map((m, i) => `<div class="pn-cl-member">
      <span>${esc(m.name)}</span>
      <select data-i="${i}" aria-label="Role of ${esc(m.name)}">${clData.roles.map((r) => `<option value="${r.id}" ${r.id === m.role ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}</select>
      <button type="button" class="np-btn small" data-remove="${i}" title="Remove"><i class="bi bi-x-lg"></i></button></div>`).join('')
      : '<p class="pn-hint">No members: only the owner can do anything here.</p>';
  }

  $('pn-cl-members').addEventListener('change', (e) => {
    const i = e.target.dataset.i;
    if (i != null) clMembers[i].role = e.target.value;
  });
  $('pn-cl-members').addEventListener('click', (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b) return;
    clMembers.splice(Number(b.dataset.remove), 1);
    renderClMembers();
  });
  $('pn-cl-add-btn').addEventListener('click', () => {
    const name = $('pn-cl-add-name').value.trim();
    if (!name) return;
    if (!clMembers.some((m) => m.name.toLowerCase() === name.toLowerCase())) clMembers.push({ name, role: $('pn-cl-add-role').value, added: true });
    $('pn-cl-add-name').value = '';
    renderClMembers();
  });
  $('pn-cl-search').addEventListener('input', renderClaims);
  $('pn-cl-dim').addEventListener('change', renderClaims);
  $('pn-cl-soon').addEventListener('change', renderClaims);
  $('pn-claims-table').addEventListener('click', (e) => {
    const row = e.target.closest('.pn-cl-row');
    if (row) openClaim(clData.claims.find((c) => c.id === row.dataset.id));
  });
  $('pn-cl-new').addEventListener('click', () => openClaim(null));
  $('pn-cl-close').addEventListener('click', () => { $('pn-cl-detail').hidden = true; clOpen = null; Dirty.reset('claim'); });
  $('pn-cl-delete').addEventListener('click', async () => {
    if (!clOpen || !clOpen.id) return;
    if (!confirm(`Delete ${clOpen.displayName}${clOpen.subclaims ? ' and its subclaims' : ''}? The land is free to build on again.`)) return;
    try {
      await api('api/claims/action', { action: 'delete', claim: clOpen.id });
      $('pn-cl-detail').hidden = true;
      clOpen = null;
      Dirty.reset('claim');
      loadClaims();
    } catch (err) {
      formMsg('pn-cl-msg', err.message, false);
    }
  });

  $('pn-cl-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const c = clOpen;
    const box = Object.fromEntries(['minX', 'minZ', 'maxX', 'maxZ'].map((k) => [k, Number(f[k].value)]));
    if (['minX', 'minZ', 'maxX', 'maxZ'].some((k) => f[k].value === '')) return formMsg('pn-cl-msg', 'Fill in both corners.', false);
    const owner = f.ownerName.value.trim();
    try {
      if (!c.id) {
        await api('api/claims/action', { action: 'create', dim: f.dim.value.trim(), name: f.name.value, description: f.description.value, ownerName: owner, ...box });
      } else {
        const steps = [];
        const flags = Object.fromEntries(clData.flags.map((fl) => [fl.id, f['flag-' + fl.id].checked]));
        steps.push({ action: 'update', name: f.name.value, description: f.description.value, announce: f.announce.checked, color: f.color.value, flags });
        if (['minX', 'minZ', 'maxX', 'maxZ'].some((k) => box[k] !== c[k])) steps.push({ action: 'resize', ...box });
        if (!c.parent && owner.toLowerCase() !== (c.ownerName || '').toLowerCase()) steps.push(owner ? { action: 'transfer', ownerName: owner } : { action: 'transfer', owner: '' });
        for (const m of c.members) if (!clMembers.some((x) => x.uuid === m.uuid)) steps.push({ action: 'member_remove', uuid: m.uuid });
        for (const m of clMembers) {
          const was = c.members.find((x) => x.uuid && x.uuid === m.uuid);
          if (!was || was.role !== m.role) steps.push(m.uuid ? { action: 'member_set', uuid: m.uuid, name: m.name, role: m.role } : { action: 'member_set', playerName: m.name, role: m.role });
        }
        for (const s of steps) await api('api/claims/action', { claim: c.id, ...s });
      }
      formMsg('pn-cl-msg', 'Saved.', true);
      await loadClaims();
      const fresh = c.id ? clData.claims.find((x) => x.id === c.id) : null;
      if (fresh) openClaim(fresh);
      else { $('pn-cl-detail').hidden = true; Dirty.reset('claim'); }
    } catch (err) {
      formMsg('pn-cl-msg', err.message, false);
      if (c.id) loadClaims();
    }
  });

  // ── Claims → Waypoint hubs ─────────────────────────────────────────────

  let hbData = null;
  let hbOpen = null;

  async function loadHubs() {
    try {
      hbData = await api('api/hubs');
      formMsg('pn-hb-load-msg', '', true);
    } catch (e) {
      hbData = null;
      $('pn-hb-table').innerHTML = '';
      return formMsg('pn-hb-load-msg', e.message, false);
    }
    const dims = [...new Set(hbData.hubs.map((h) => h.dimension))].sort();
    const was = $('pn-hb-dim').value;
    $('pn-hb-dim').innerHTML = '<option value="">All dimensions</option>' + dims.map((d) => `<option value="${esc(d)}">${esc(dimShort(d))}</option>`).join('');
    if (dims.includes(was)) $('pn-hb-dim').value = was;
    $('pn-hb-form').color.innerHTML = Object.keys(hbData.colors).map((k) => `<option value="${esc(k)}">${esc(k.replace(/_/g, ' '))}</option>`).join('');
    renderHubs();
  }

  function renderHubs() {
    const q = $('pn-hb-search').value.trim().toLowerCase();
    const dim = $('pn-hb-dim').value;
    const rows = hbData.hubs.filter((h) => (!dim || h.dimension === dim)
      && (!q || [h.name, h.description, h.ownerName, ...h.trusted].some((x) => String(x || '').toLowerCase().includes(q))))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    $('pn-hb-table').innerHTML = rows.length ? `<thead><tr><th>Hub</th><th>Owner</th><th>Where</th><th>Access</th><th>Trusted</th><th>Description</th></tr></thead><tbody>${rows.map((h) => `
      <tr data-hub="${h.id}" class="pn-cl-row">
        <td><span class="pn-cl-dot" style="background:${esc(hbData.colors[h.color] || '#ffffff')}"></span>${esc(h.name)}</td>
        <td>${esc(h.ownerName || '–')}</td>
        <td>${esc(dimShort(h.dimension))} ${h.x}, ${h.y}, ${h.z}</td>
        <td>${h.public ? 'public' : '<i class="bi bi-lock"></i> private'}</td>
        <td>${h.trusted.length ? esc(h.trusted.join(', ')) : '<span class="pn-hint">–</span>'}</td>
        <td>${h.description ? esc(h.description) : '<span class="pn-hint">–</span>'}</td></tr>`).join('')}</tbody>`
      : `<tbody><tr><td class="pn-hint">${hbData.hubs.length ? 'Nothing matches.' : 'No waypoint hubs yet.'}</td></tr></tbody>`;
  }

  function openHub(h) {
    hbOpen = h;
    const f = $('pn-hb-form');
    $('pn-hb-detail').hidden = false;
    $('pn-hb-title').textContent = h.name;
    $('pn-hb-sub').textContent = `Hub ${h.id} · ${h.ownerName || 'no owner'} · ${dimShort(h.dimension)} ${h.x}, ${h.y}, ${h.z}`;
    f.name.value = h.name;
    f.description.value = h.description || '';
    f.color.value = h.color;
    f.public.checked = !!h.public;
    f.trusted.value = h.trusted.join(', ');
    const editable = can('claims.manage');
    f.querySelectorAll('input, select, button[type=submit]').forEach((el) => { el.disabled = !editable; });
    Dirty.reset('hub');
    $('pn-hb-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('pn-hb-search').addEventListener('input', () => hbData && renderHubs());
  $('pn-hb-dim').addEventListener('change', () => hbData && renderHubs());
  $('pn-hb-table').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-hub]');
    if (!tr || !hbData) return;
    const h = hbData.hubs.find((x) => String(x.id) === tr.dataset.hub);
    if (h) openHub(h);
  });
  $('pn-hb-close').addEventListener('click', () => { $('pn-hb-detail').hidden = true; hbOpen = null; Dirty.reset('hub'); });
  $('pn-hb-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const h = hbOpen;
    if (!h) return;
    if (!f.name.value.trim()) return formMsg('pn-hb-msg', 'Give the hub a name.', false);
    try {
      await api('api/hubs/edit', { id: String(h.id), name: f.name.value, description: f.description.value, color: f.color.value, public: f.public.checked,
        trusted: f.trusted.value.split(',').map((x) => x.trim()).filter(Boolean) });
      formMsg('pn-hb-msg', 'Saved.', true);
      await loadHubs();
      const fresh = hbData && hbData.hubs.find((x) => x.id === h.id);
      if (fresh) openHub(fresh);
      else { $('pn-hb-detail').hidden = true; Dirty.reset('hub'); }
    } catch (err) {
      formMsg('pn-hb-msg', err.message, false);
    }
  });

  // ── Claims → Claim blocks ──────────────────────────────────────────────

  async function loadClaimBlocks() {
    try {
      clData = await api('api/claims');
    } catch (e) {
      return formMsg('pn-cb-msg', e.message, false);
    }
    renderClaimBlocks();
  }

  function renderClaimBlocks() {
    const q = $('pn-cb-search').value.trim().toLowerCase();
    const rows = clData.players.filter((p) => !q || String(p.name || p.uuid).toLowerCase().includes(q)).sort((a, b) => b.used - a.used || String(a.name).localeCompare(String(b.name)));
    const edit = can('claims.manage');
    $('pn-cb-table').innerHTML = rows.length ? `<thead><tr><th>Player</th><th>Available</th><th>From playing</th><th>Bought</th><th>Bonus</th><th>Used</th><th>Claims</th><th>Played</th><th>Last seen</th></tr></thead><tbody>${rows.map((p) => `
      <tr><td>${esc(p.name || p.uuid)}</td><td><b>${p.available.toLocaleString()}</b></td><td>${p.accrued.toLocaleString()}</td><td>${p.bought.toLocaleString()}</td>
      <td>${edit ? `<input type="number" class="pn-cb-bonus" data-uuid="${esc(p.uuid)}" data-name="${esc(p.name || '')}" value="${p.bonus}" aria-label="Bonus for ${esc(p.name)}">` : p.bonus.toLocaleString()}</td>
      <td>${p.used.toLocaleString()}</td><td>${p.claims}</td><td>${duration2(p.playMinutes * 60)}</td><td>${p.lastSeen ? esc(dateTime(p.lastSeen)) : '–'}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">Nobody has earned claim blocks yet.</td></tr></tbody>';
  }

  $('pn-cb-search').addEventListener('input', () => clData && renderClaimBlocks());
  $('pn-cb-table').addEventListener('change', async (e) => {
    const input = e.target.closest('.pn-cb-bonus');
    if (!input) return;
    try {
      await api('api/claims/action', { action: 'blocks', uuid: input.dataset.uuid, name: input.dataset.name, bonus: Number(input.value) || 0 });
      formMsg('pn-cb-msg', `Bonus for ${input.dataset.name || 'the player'} saved.`, true);
      loadClaimBlocks();
    } catch (err) {
      formMsg('pn-cb-msg', err.message, false);
    }
  });

  // ── Claims → Settings ──────────────────────────────────────────────────

  let csData = null;
  const CS_NUM = ['startingBlocks', 'blocksPerHour', 'maxAccruedBlocks', 'afkMinutes', 'minWidth', 'minArea', 'maxClaims', 'inactiveDays',
    'visualSpacing', 'visualRange', 'visualSeconds'];
  const CS_TEXT = ['toolItem', 'visualCorner', 'visualEdge', 'visualSubCorner', 'visualSubEdge', 'visualSelection'];
  const CS_BOOL = ['enabled', 'accrueWhileDisabled', 'onlyPermanentArea', 'hubsOnlyPermanentArea', 'hubsOwnerMenu'];
  const CS_FLAGS = [['access', 'Use doors, buttons and levers'], ['containers', 'Open chests and interact with entities'], ['pvp', 'Fight (PvP)'],
    ['explosions', 'Explosions break blocks'], ['fireSpread', 'Fire spreads'], ['mobGriefing', 'Mobs change blocks']];

  async function loadClaimSettings() {
    try {
      csData = await api('api/claims/settings');
    } catch (e) {
      return formMsg('pn-cs-msg', e.message, false);
    }
    const s = csData.settings;
    const f = $('pn-cs-form');
    CS_BOOL.forEach((k) => { f[k].checked = !!s[k]; });
    CS_NUM.forEach((k) => { f[k].value = s[k]; });
    CS_TEXT.forEach((k) => { f[k].value = s[k]; });
    $('pn-cs-dims').innerHTML = csData.dimensions.map((d) => `<label class="np-check"><input type="checkbox" name="dim" value="${esc(d.id)}" ${s.dimensions.includes(d.id) ? 'checked' : ''}>
      ${esc(d.name)}${d.missing ? ' <small class="pn-hint">(not in this world)</small>' : ''}</label>`).join('');
    // Allowed list; older settings only had a "not allowed" list, so until saved once that's turned around.
    const hubAllowed = (id) => (s.hubsDimensions ? s.hubsDimensions.includes(id) : !(s.hubsDeniedDimensions || []).includes(id));
    $('pn-cs-hubdims').innerHTML = csData.dimensions.map((d) => `<label class="np-check"><input type="checkbox" name="hubdim" value="${esc(d.id)}" ${hubAllowed(d.id) ? 'checked' : ''}>
      ${esc(d.name)}${d.missing ? ' <small class="pn-hint">(not in this world)</small>' : ''}</label>`).join('');
    $('pn-cs-flags').innerHTML = CS_FLAGS.map(([k, l]) => `<label class="np-check"><input type="checkbox" name="df-${k}" ${s.defaultFlags[k] ? 'checked' : ''}> ${esc(l)}</label>`).join('');
    // The usual palette plus colours added in the file by hand.
    const colors = { ...csData.defaults.colors, ...s.colors };
    $('pn-cs-colors').innerHTML = Object.entries(colors).map(([n, c]) => `<label class="np-check"><input type="checkbox" name="color" value="${esc(n)}" data-hex="${esc(c)}" ${n in s.colors ? 'checked' : ''}>
      <span class="pn-cl-dot" style="background:${esc(c)}"></span>${esc(n)}</label>`).join('');
    const areas = Object.entries(csData.permanentAreas);
    $('pn-cs-areas').innerHTML = areas.length ? 'Permanent areas: ' + areas.map(([d, a]) => `${esc(dimShort(d))} ${a.shape === 'circle' ? 'radius' : '±'} ${a.radius.toLocaleString()} around ${a.x}, ${a.z}`).join(' · ')
      + ' (set under <a href="#world/borders-reset">World → Borders &amp; reset</a>). Dimensions without one have no limit.'
      : 'No permanent area is set (World → Borders & reset), so players can claim anywhere in the dimensions below.';
    const editable = can('claims.manage');
    f.querySelectorAll('input, textarea, button').forEach((el) => { el.disabled = !editable; });
    Dirty.reset('claimsettings');
  }

  $('pn-cs-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const body = {};
    CS_BOOL.forEach((k) => { body[k] = f[k].checked; });
    CS_NUM.forEach((k) => { body[k] = Number(f[k].value) || 0; });
    CS_TEXT.forEach((k) => { body[k] = f[k].value.trim(); });
    body.dimensions = [...f.querySelectorAll('input[name=dim]:checked')].map((i) => i.value);
    body.hubsDimensions = [...f.querySelectorAll('input[name=hubdim]:checked')].map((i) => i.value);
    body.hubsDeniedDimensions = [];
    body.defaultFlags = Object.fromEntries(CS_FLAGS.map(([k]) => [k, f['df-' + k].checked]));
    body.colors = Object.fromEntries([...f.querySelectorAll('input[name=color]:checked')].map((i) => [i.value, i.dataset.hex]));
    if (!Object.keys(body.colors).length) return formMsg('pn-cs-msg', 'Pick at least one colour.', false);
    if (body.enabled && !body.dimensions.length) return formMsg('pn-cs-msg', 'Pick at least one dimension, or nobody can claim.', false);
    if (body.enabled && !csData.settings.enabled && !confirm('Switch claims on? Players can claim land and claimed land is protected right away.')) return;
    try {
      const res = await api('api/claims/settings', body);
      formMsg('pn-cs-msg', res.running ? 'Saved, applies within a few seconds.' : 'Saved; applies when the server starts.', true);
      loadClaimSettings();
    } catch (err) {
      formMsg('pn-cs-msg', err.message, false);
    }
  });

  // ── Claims → GOML import ───────────────────────────────────────────────

  function renderGoml(d) {
    const list = d.claims || [];
    $('pn-gi-run').disabled = !list.some((c) => !c.problem && !c.imported);
    $('pn-gi-table').innerHTML = list.length ? `<thead><tr><th>Owner</th><th>Where</th><th>Size</th><th>Members</th><th></th></tr></thead><tbody>${list.map((c) => `
      <tr><td>${esc(c.owner)}</td><td>${esc(dimShort(c.dim))} ${c.x}, ${c.z}</td><td>${c.size} × ${c.size}</td><td>${esc(c.members.join(', ')) || '–'}</td>
      <td>${c.imported ? '<b>imported</b>' : c.problem ? `<span class="pn-hint">${esc(c.problem)}</span>` : 'ready'}</td></tr>`).join('')}</tbody>`
      : `<tbody><tr><td class="pn-hint">${d.installed === false ? 'GOML isn\'t installed on the server.' : 'GOML has no claims.'}</td></tr></tbody>`;
  }

  $('pn-gi-preview').addEventListener('click', async () => {
    try {
      const d = await api('api/claims/goml');
      renderGoml(d);
      const ready = (d.claims || []).filter((c) => !c.problem).length;
      formMsg('pn-gi-msg', `${(d.claims || []).length} GOML claims, ${ready} can be imported.`, true);
    } catch (err) {
      formMsg('pn-gi-msg', err.message, false);
    }
  });
  $('pn-gi-run').addEventListener('click', async () => {
    if (!confirm('Import the GOML claims marked "ready"? Their owners get claim blocks for them.')) return;
    try {
      const d = await api('api/claims/goml/import', {});
      renderGoml(d);
      formMsg('pn-gi-msg', `${d.imported} claims imported.`, true);
    } catch (err) {
      formMsg('pn-gi-msg', err.message, false);
    }
  });

  // ── Tweaks ─────────────────────────────────────────────────────────────

  let twData = null;
  /** Fields named "section.key" in a tweaks form. */
  const twGet = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
  const twSet = (o, path, value) => { const ks = path.split('.'); const last = ks.pop(); ks.reduce((v, k) => v[k], o)[last] = value; };

  function twFill(form) {
    for (const el of form.elements) {
      if (!el.name || !el.name.includes('.')) continue;
      const v = twGet(twData.settings, el.name);
      if (el.type === 'checkbox') el.checked = !!v;
      else if (Array.isArray(v)) el.value = v.join(', ');
      else el.value = v ?? '';
    }
    const editable = can('settings.server');
    form.querySelectorAll('input, select, textarea, button').forEach((el) => { el.disabled = !editable; });
  }

  async function loadTweaks() {
    try {
      twData = await api('api/tweaks');
    } catch (e) {
      formMsg('pn-tw-msg', e.message, false);
      formMsg('pn-tf-msg', e.message, false);
      formMsg('pn-tc-msg', e.message, false);
      return;
    }
    twFill($('pn-tw-form'));
    twFill($('pn-tf-form'));
    twFill($('pn-tc-form'));
    twDims();
    twSaplingWarning();
    Dirty.reset('tweaks');
    Dirty.reset('felling');
    Dirty.reset('chattweaks');
  }

  /** Performance → quick despawn removes saplings before they could plant themselves. */
  function twSaplingWarning() {
    const q = twData.quickDespawn || {};
    const s = twData.settings.saplings;
    const hits = q.enabled && (q.items || []).some((i) => /sapling|propagule/.test(i));
    const warn = $('pn-sap-warn');
    warn.hidden = !(s.replant && hits && q.seconds <= s.delaySeconds);
    warn.textContent = `Tuning → item despawn removes saplings after ${q.seconds} seconds, before they plant themselves; set the delay below that or take saplings off that list.`;
  }

  /** The tab list's dimension names and colours: one row per dimension of the world. */
  function twDims() {
    // Nice Actions homes: a box per dimension (none ticked = everywhere).
    const homes = (twData.settings.homes && twData.settings.homes.dimensions) || [];
    $('pn-home-dims').innerHTML = (twData.dimensions || []).map((d) => `<label class="np-check"><input type="checkbox" value="${esc(d.id)}" ${homes.includes(d.id) ? 'checked' : ''} ${can('settings.server') ? '' : 'disabled'}> ${esc(d.name)} <small><code>${esc(d.id)}</code></small></label>`).join('')
      || '<p class="pn-hint">No dimensions found yet: start the server once.</p>';
    const set = twData.settings.tabList.dimensions || {};
    const pretty = (id) => { const p = id.replace(/^[^:]*:/, '').replace(/^the_/, '').replace(/_/g, ' '); return p.charAt(0).toUpperCase() + p.slice(1); };
    const editable = can('settings.server');
    $('pn-tw-dims').innerHTML = (twData.dimensions || []).map((d) => {
      const v = set[d.id] || {};
      const color = /^#[0-9a-fA-F]{6}$/.test(v.color || '') ? v.color : '#AAAAAA';
      return `<tr data-dim="${esc(d.id)}"><td><code>${esc(d.id)}</code></td>
        <td><input type="text" data-f="name" maxlength="32" value="${esc(v.name || '')}" placeholder="${esc(pretty(d.id))}" ${editable ? '' : 'disabled'}></td>
        <td><input type="color" data-f="color" value="${esc(color)}" ${editable ? '' : 'disabled'}></td>
        <td><span class="pn-tw-dim-preview"><span data-f="preview" style="color:${esc(color)}">${esc(v.name || pretty(d.id))}</span> Steve</span></td></tr>`;
    }).join('') || '<tr><td colspan="4">No dimensions found yet: start the server once.</td></tr>';
    $('pn-tw-dims').querySelectorAll('tr[data-dim]').forEach((tr) => {
      const upd = () => {
        const pv = tr.querySelector('[data-f=preview]');
        pv.textContent = tr.querySelector('[data-f=name]').value || tr.querySelector('[data-f=name]').placeholder;
        pv.style.color = tr.querySelector('[data-f=color]').value;
      };
      tr.addEventListener('input', upd);
    });
  }

  async function saveTweaks(e, msgId) {
    e.preventDefault();
    const next = JSON.parse(JSON.stringify(twData.settings));
    if (e.target.contains($('pn-tw-dims'))) {
      const dims = {};
      $('pn-tw-dims').querySelectorAll('tr[data-dim]').forEach((tr) => {
        dims[tr.dataset.dim] = { name: tr.querySelector('[data-f=name]').value.trim(), color: tr.querySelector('[data-f=color]').value.toUpperCase() };
      });
      next.tabList.dimensions = dims;
    }
    if (e.target.contains($('pn-home-dims'))) {
      next.homes = next.homes || {};
      next.homes.dimensions = [...$('pn-home-dims').querySelectorAll('input:checked')].map((i) => i.value);
    }
    for (const el of e.target.elements) {
      if (!el.name || !el.name.includes('.')) continue;
      const before = twGet(twData.settings, el.name);
      if (el.type === 'number' && el.step && el.step !== '1') { twSet(next, el.name, Number(el.value) || 0); continue; }
      let v = el.type === 'checkbox' ? el.checked : el.value;
      if (Array.isArray(before)) v = String(v).split(',').map((x) => x.trim()).filter(Boolean);
      else if (typeof before === 'number') v = Number(v) || 0;
      twSet(next, el.name, v);
    }
    try {
      const res = await api('api/tweaks', next);
      formMsg(msgId, res.running ? 'Saved, applies within a few seconds.' : 'Saved; applies when the server starts.', true);
      loadTweaks();
    } catch (err) {
      formMsg(msgId, err.message, false);
    }
  }

  $('pn-tw-form').addEventListener('submit', (e) => saveTweaks(e, 'pn-tw-msg'));
  $('pn-tf-form').addEventListener('submit', (e) => saveTweaks(e, 'pn-tf-msg'));
  $('pn-tc-form').addEventListener('submit', (e) => saveTweaks(e, 'pn-tc-msg'));

  // ── Community → Market (player market and server shop) ──────────────────

  /** When a listing (pet, claim blocks, command) is sold: always, until a day, or ended. */
  const ptSale = (p) => !p.saleEnds ? 'always' : (p.saleEnds < Date.now() ? '<span class="pn-warn">ended</span> ' : 'until ') + esc(new Date(p.saleEnds).toLocaleDateString([], { dateStyle: 'medium' }));
  /** The yyyy-mm-dd of a time, in local time (for the date field). */
  const ptDay = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  let mkData = null;
  let mkSettings = null;
  let ptData = null;
  let ptEditing = null;
  let ssClaimEditing = null;
  let ssCmdEditing = null;

  async function loadMarket() {
    try {
      [mkData, mkSettings] = await Promise.all([api('api/market'), api('api/market/settings')]);
    } catch (e) {
      formMsg('pn-mk-msg', e.message, false);
      return formMsg('pn-ss-claim-msg', e.message, false);
    }
    const s = mkSettings.settings;
    const f = $('pn-mk-form');
    f.enabled.checked = s.enabled;
    f.currency.value = s.currency;
    f.listingDays.value = s.listingDays;
    f.maxListings.value = s.maxListings;
    f.maxPrice.value = s.maxPrice;
    f.bannedItems.value = s.bannedItems.join(', ');
    const edit = can('settings.server');
    f.querySelectorAll('input, button').forEach((el) => { el.disabled = !edit; });
    $('pn-mk-intro').textContent = (mkData.enabled ? '' : 'The market is closed. ') + (mkData.running ? '' : 'The server is off: this is the last saved state. ')
      + (mkData.icons ? 'Icons: ' + mkData.icons : '');
    $('pn-ss-max').claimBlocksMax.value = s.claimBlocksMax || 0;
    $('pn-ss-max').querySelectorAll('input, button').forEach((el) => { el.disabled = !edit; });
    $('pn-ss-claim-new').hidden = !edit;
    $('pn-ss-cmd-new').hidden = !edit || !mkSettings.canCommands;
    if (!edit) ssClaimOpen(null);
    if (!edit || !mkSettings.canCommands) ssCmdOpen(null);
    const cur = s.currency.replace(/^[^:]+:/, '').replace(/_/g, ' ');
    document.querySelectorAll('.pn-ss-cur').forEach((el) => setHelp(el, `In ${cur}s (the market's currency)`));
    $('pn-ss-closed').hidden = s.enabled;
    $('pn-ss-form').serverName.value = s.serverName || 'the server';
    $('pn-ss-form').querySelectorAll('input, button').forEach((el) => { el.disabled = !edit; });
    $('pn-mk-vars').innerHTML = 'Use ' + (mkSettings.variables || []).map((v) => `<code>${esc(v)}</code>`).join(' ') + ' for the buyer (name, UUID, block position, dimension).';
    renderMarket();
    renderServerShop();
    Dirty.reset('market');
    Dirty.reset('servershop');
    Dirty.reset('ssmax');
  }

  function renderMarket() {
    if (!mkData) return;
    const q = $('pn-mk-search').value.trim().toLowerCase();
    const rows = mkData.listings.filter((l) => !q || [l.name, l.seller, l.item].some((t) => String(t).toLowerCase().includes(q)));
    const remove = can('players.manage');
    $('pn-mk-table').innerHTML = rows.length ? `<thead><tr><th>Item</th><th>Seller</th><th>Left</th><th>Price</th><th>Ends</th><th></th></tr></thead><tbody>${rows.map((l) => `
      <tr><td><div class="pn-mk-item">${l.icon ? `<img src="info/items/${esc(l.icon)}" alt="" width="24" height="24">` : ''}<span>${mcHtml(l.name)}<small class="pn-hint">${[...(l.enchantments || []), ...(l.lore || [])].map(mcHtml).join(' · ')}</small></span></div></td>
      <td>${esc(l.seller)}</td><td>${Number(l.amount).toLocaleString()}</td><td>${Number(l.price).toLocaleString()}${l.per > 1 ? ` per ${Number(l.per).toLocaleString()}` : ' each'}</td><td>${esc(dateTime(l.expires))}</td>
      <td>${remove ? `<button type="button" class="np-btn small" data-remove="${esc(l.id)}" title="Back to the seller's inbox"><i class="bi bi-x-lg"></i> Take off</button>` : ''}</td></tr>`).join('')}</tbody>`
      : `<tbody><tr><td class="pn-hint">${mkData.listings.length ? 'Nothing matches.' : 'Nothing for sale.'}</td></tr></tbody>`;
    const sales = mkData.sales.filter((s) => s.seller);
    $('pn-mk-sales').innerHTML = sales.length ? `<thead><tr><th>When</th><th>Item</th><th>Amount</th><th>Total</th><th>Seller</th><th>Buyer</th></tr></thead><tbody>${sales.map((s) => `
      <tr><td>${esc(dateTime(s.time))}</td><td>${esc(s.itemName)}</td><td>${s.amount}</td><td>${Number(s.total).toLocaleString()}</td><td>${esc(s.sellerName)}</td><td>${esc(s.buyerName)}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">No sales yet.</td></tr></tbody>';
    renderServerSales();
  }

  /** Server shop purchases: claim blocks and commands (market sales without a seller) and pets, newest first. */
  function renderServerSales() {
    const rows = [...(mkData ? mkData.sales.filter((s) => !s.seller).map((s) => ({ time: s.time, what: s.amount > 1 ? `${s.amount} × ${s.itemName}` : s.itemName, who: s.buyerName, paid: s.total })) : []),
      ...(ptData ? (ptData.state.purchases || []).map((b) => ({ time: b.time, what: 'Pet: ' + b.petName, who: b.buyerName, paid: b.price })) : [])]
      .sort((a, b) => b.time - a.time).slice(0, 200);
    $('pn-ss-sales').innerHTML = rows.length ? `<thead><tr><th>When</th><th>What</th><th>Player</th><th>Paid</th></tr></thead><tbody>${rows.map((r) => `
      <tr><td>${esc(dateTime(r.time))}</td><td>${esc(r.what)}</td><td>${esc(r.who)}</td><td>${r.paid ? Number(r.paid).toLocaleString() : 'free'}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">Nothing bought from the server yet.</td></tr></tbody>';
  }

  const ssIcon = (hash, head) => (head ? `<img src="info/heads/${esc(head)}" alt="" width="24" height="24">`
    : hash ? `<img src="info/items/${esc(hash)}" alt="" width="24" height="24">` : '<span class="pn-ss-noicon"></span>');
  const ssActions = (i) => (can('settings.server') ? `<button type="button" class="np-btn small" data-edit="${i}"><i class="bi bi-pencil"></i> Edit</button>
    <button type="button" class="np-btn small" data-delete="${i}" title="Delete this listing"><i class="bi bi-trash"></i></button>` : '');

  function renderServerShop() {
    const s = mkSettings.settings;
    $('pn-ss-claims').innerHTML = s.claimBlocks.length ? `<thead><tr><th>Listing</th><th>Price</th><th>On sale</th><th>For sale</th><th></th></tr></thead><tbody>${s.claimBlocks.map((o, i) => `
      <tr><td><div class="pn-mk-item">${dragGrip(`${o.blocks} claim blocks`, can('settings.server') && s.claimBlocks.length > 1)}${ssIcon((mkSettings.claimIcons || [])[i], (mkSettings.claimHeads || [])[i])}<span>${Number(o.blocks).toLocaleString()} claim blocks</span></div></td>
      <td>${Number(o.price).toLocaleString()}</td><td>${ptSale(o)}</td><td>${o.forSale === false ? 'no' : 'yes'}</td><td>${ssActions(i)}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">No claim blocks for sale. Add a listing below.</td></tr></tbody>';
    const cmdEdit = mkSettings.canCommands;
    $('pn-ss-cmds').innerHTML = s.commandOffers.length ? `<thead><tr><th>Listing</th><th>Price</th><th>On sale</th><th>Per player</th><th>For sale</th><th></th></tr></thead><tbody>${s.commandOffers.map((o, i) => `
      <tr><td><div class="pn-mk-item">${dragGrip(o.name, can('settings.server') && cmdEdit && s.commandOffers.length > 1)}${ssIcon((mkSettings.commandIcons || [])[i], (mkSettings.commandHeads || [])[i])}<span>${esc(o.name)}<small class="pn-hint">${esc(o.description || '')}</small></span></div></td>
      <td>${Number(o.price).toLocaleString()}</td><td>${ptSale(o)}</td><td>${o.perPlayer ? Number(o.perPlayer).toLocaleString() : 'no limit'}</td><td>${o.forSale === false ? 'no' : 'yes'}</td>
      <td>${cmdEdit ? ssActions(i) : ''}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">No command listings. Add one below.</td></tr></tbody>';
  }

  /** Saves the market settings with some fields changed (the rest as loaded). */
  async function mkSave(changes, msgId, done) {
    try {
      const res = await api('api/market/settings', { ...mkSettings.settings, ...changes });
      await loadMarket();
      formMsg(msgId, done + (res.running ? ' Applies within a few seconds.' : ''), true);
      return true;
    } catch (err) {
      formMsg(msgId, err.message, false);
      return false;
    }
  }

  /** The "Always on sale" and "No limit" pairs: the field is only used while its switch is off. */
  function ssPairs(f) {
    f.saleEnd.disabled = f.always.checked;
    if (f.unlimited) f.perPlayer.disabled = f.unlimited.checked;
  }

  /** The end of sale from an editor (keeps the old time while its day isn't changed), or an error text. */
  function ssSaleEnds(f, before) {
    if (f.always.checked) return 0;
    if (!f.saleEnd.value) return 'Pick a day, or switch on Always on sale.';
    if (before && before.saleEnds && ptDay(before.saleEnds) === f.saleEnd.value) return before.saleEnds;
    const t = new Date(f.saleEnd.value + 'T23:59:59').getTime();
    return t < Date.now() ? 'Pick a day from today on, or switch on Always on sale.' : t;
  }

  function ssIconPreview(f, hash, head) {
    const img = f.querySelector('.pn-ss-icon');
    img.hidden = !hash && !head;
    if (head) img.src = 'info/heads/' + head;
    else if (hash) img.src = 'info/items/' + hash;
    ssHeadRow(f);
  }

  /** The head texture field only shows while the icon is a player head. */
  function ssIsHead(f) {
    return /^(minecraft:)?player_head$/.test(f.icon.value.trim().toLowerCase());
  }
  function ssHeadRow(f) {
    f.querySelector('.pn-ss-head').hidden = !ssIsHead(f);
  }

  /** Checks a pasted head texture and shows its face as the icon preview. */
  async function ssHeadCheck(f, msgId) {
    const v = f.iconTexture.value.trim();
    if (!v || !ssIsHead(f)) return;
    try {
      const res = await api('api/pets/texture', { texture: v });
      f.iconTexture.value = res.texture;
      const img = f.querySelector('.pn-ss-icon');
      img.src = 'api/pets/head/' + res.head;
      img.hidden = false;
      formMsg(msgId, '', true);
    } catch (err) {
      formMsg(msgId, err.message, false);
    }
  }

  function ssClaimOpen(i) {
    ssClaimEditing = i;
    const o = i === null ? null : mkSettings.settings.claimBlocks[i];
    const f = $('pn-ss-claim-edit');
    f.blocks.value = o ? o.blocks : 100;
    f.price.value = o ? o.price : '';
    f.icon.value = o ? o.icon : 'minecraft:grass_block';
    f.iconModel.value = o ? o.iconModel || '' : '';
    f.iconTexture.value = o ? o.iconTexture || '' : '';
    f.always.checked = o ? !o.saleEnds : true;
    f.saleEnd.value = ptDay(o && o.saleEnds ? o.saleEnds : Date.now() + 30 * 86400000);
    f.forSale.checked = o ? o.forSale !== false : true;
    $('pn-ss-claim-title').textContent = o ? `Edit ${Number(o.blocks).toLocaleString()} claim blocks` : 'Add a listing';
    $('pn-ss-claim-add').innerHTML = o ? '<i class="bi bi-check2"></i> Save listing' : '<i class="bi bi-plus-lg"></i> Add listing';
    f.hidden = !o;
    ssIconPreview(f, o ? (mkSettings.claimIcons || [])[i] : null, o ? (mkSettings.claimHeads || [])[i] : null);
    formMsg('pn-ss-claim-msg', '', true);
    ssPairs(f);
  }

  function ssCmdOpen(i) {
    ssCmdEditing = i;
    const o = i === null ? null : mkSettings.settings.commandOffers[i];
    const f = $('pn-ss-cmd-edit');
    f.name.value = o ? o.name : '';
    f.description.value = o ? o.description || '' : '';
    f.commands.value = o ? o.commands.join('\n') : '';
    f.price.value = o ? o.price : '';
    f.icon.value = o ? o.icon : 'minecraft:paper';
    f.iconModel.value = o ? o.iconModel || '' : '';
    f.iconTexture.value = o ? o.iconTexture || '' : '';
    f.always.checked = o ? !o.saleEnds : true;
    f.saleEnd.value = ptDay(o && o.saleEnds ? o.saleEnds : Date.now() + 30 * 86400000);
    f.unlimited.checked = o ? !o.perPlayer : true;
    f.perPlayer.value = o && o.perPlayer ? o.perPlayer : 1;
    f.forSale.checked = o ? o.forSale !== false : true;
    $('pn-ss-cmd-title').textContent = o ? 'Edit ' + o.name : 'Add a listing';
    $('pn-ss-cmd-add').innerHTML = o ? '<i class="bi bi-check2"></i> Save listing' : '<i class="bi bi-plus-lg"></i> Add listing';
    f.hidden = !o;
    ssIconPreview(f, o ? (mkSettings.commandIcons || [])[i] : null, o ? (mkSettings.commandHeads || [])[i] : null);
    formMsg('pn-ss-cmd-msg', '', true);
    ssPairs(f);
  }

  for (const id of ['pn-ss-claim-edit', 'pn-ss-cmd-edit']) {
    const f = $(id);
    f.always.addEventListener('change', () => ssPairs(f));
    f.icon.addEventListener('input', () => ssHeadRow(f));
    f.iconTexture.addEventListener('change', () => ssHeadCheck(f, id === 'pn-ss-claim-edit' ? 'pn-ss-claim-msg' : 'pn-ss-cmd-msg'));
    if (f.unlimited) f.unlimited.addEventListener('change', () => ssPairs(f));
  }
  $('pn-ss-claim-cancel').addEventListener('click', () => ssClaimOpen(null));
  $('pn-ss-cmd-cancel').addEventListener('click', () => ssCmdOpen(null));
  /** "Add …" opens an empty editor. */
  function ssNew(open, formId, first) {
    open(null);
    const f = $(formId);
    f.hidden = false;
    f[first].focus();
  }
  $('pn-ss-claim-new').addEventListener('click', () => ssNew(ssClaimOpen, 'pn-ss-claim-edit', 'blocks'));
  $('pn-ss-cmd-new').addEventListener('click', () => ssNew(ssCmdOpen, 'pn-ss-cmd-edit', 'name'));

  $('pn-ss-claim-edit').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const list = mkSettings.settings.claimBlocks.slice();
    const before = ssClaimEditing === null ? null : list[ssClaimEditing];
    const saleEnds = ssSaleEnds(f, before);
    if (typeof saleEnds === 'string') return formMsg('pn-ss-claim-msg', saleEnds, false);
    const o = { id: before ? before.id : undefined, blocks: Number(f.blocks.value) || 0, price: Number(f.price.value) || 0,
      icon: f.icon.value.trim() || 'minecraft:grass_block', iconModel: f.iconModel.value.trim(), iconTexture: ssIsHead(f) ? f.iconTexture.value.trim() : '', saleEnds, forSale: f.forSale.checked };
    if (before) list[ssClaimEditing] = o; else list.push(o);
    if (await mkSave({ claimBlocks: list }, 'pn-ss-claim-msg', before ? 'Saved.' : 'Added.')) {
      formMsg('pn-ss-claim-note', $('pn-ss-claim-msg').textContent, true);
      ssClaimOpen(null);
    }
  });

  $('pn-ss-cmd-edit').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const list = mkSettings.settings.commandOffers.slice();
    const before = ssCmdEditing === null ? null : list[ssCmdEditing];
    const saleEnds = ssSaleEnds(f, before);
    if (typeof saleEnds === 'string') return formMsg('pn-ss-cmd-msg', saleEnds, false);
    const commands = f.commands.value.split('\n').map((c) => c.trim()).filter(Boolean);
    if (!commands.length) return formMsg('pn-ss-cmd-msg', 'Add at least one command.', false);
    if (!f.unlimited.checked && !(Number(f.perPlayer.value) >= 1)) return formMsg('pn-ss-cmd-msg', 'Type how many each player can buy, or switch on No limit.', false);
    const o = { id: before ? before.id : undefined, name: f.name.value.trim(), description: f.description.value.trim(), commands, price: Number(f.price.value) || 0,
      icon: f.icon.value.trim() || 'minecraft:paper', iconModel: f.iconModel.value.trim(), iconTexture: ssIsHead(f) ? f.iconTexture.value.trim() : '', saleEnds, perPlayer: f.unlimited.checked ? 0 : Number(f.perPlayer.value), forSale: f.forSale.checked };
    if (before) list[ssCmdEditing] = o; else list.push(o);
    if (await mkSave({ commandOffers: list }, 'pn-ss-cmd-msg', before ? 'Saved.' : 'Added.')) {
      formMsg('pn-ss-cmd-note', $('pn-ss-cmd-msg').textContent, true);
      ssCmdOpen(null);
    }
  });

  /** Edit and delete buttons in a server shop table. */
  function ssTableClick(key, open, msgId, label) {
    return async (e) => {
      const ed = e.target.closest('[data-edit]');
      if (ed) {
        open(Number(ed.dataset.edit));
        e.currentTarget.closest('section').querySelector('.pn-pt-edit').scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      const del = e.target.closest('[data-delete]');
      if (!del) return;
      const i = Number(del.dataset.delete);
      const list = mkSettings.settings[key];
      if (!confirm(`Delete ${label(list[i])}? Players who bought it keep what they got.`)) return;
      open(null);
      await mkSave({ [key]: list.filter((_, j) => j !== i) }, msgId, 'Deleted.');
    };
  }
  $('pn-ss-claims').addEventListener('click', ssTableClick('claimBlocks', ssClaimOpen, 'pn-ss-claim-note', (o) => `the listing of ${Number(o.blocks).toLocaleString()} claim blocks`));
  $('pn-ss-cmds').addEventListener('click', ssTableClick('commandOffers', ssCmdOpen, 'pn-ss-cmd-note', (o) => o.name));

  orderRows($('pn-ss-claims'), async (order) => {
    // An open editor stays with its listing.
    const at = ssClaimEditing;
    if (await mkSave({ claimBlocks: reordered(mkSettings.settings.claimBlocks, order) }, 'pn-ss-claim-note', 'Order saved.')) {
      if (at !== null) ssClaimEditing = order.indexOf(at);
    } else renderServerShop();
  });
  orderRows($('pn-ss-cmds'), async (order) => {
    const at = ssCmdEditing;
    if (await mkSave({ commandOffers: reordered(mkSettings.settings.commandOffers, order) }, 'pn-ss-cmd-note', 'Order saved.')) {
      if (at !== null) ssCmdEditing = order.indexOf(at);
    } else renderServerShop();
  });

  $('pn-ss-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (await mkSave({ serverName: e.target.serverName.value.trim() }, 'pn-ss-msg', 'Saved.')) Dirty.reset('servershop');
  });

  $('pn-ss-max').addEventListener('submit', (e) => {
    e.preventDefault();
    mkSave({ claimBlocksMax: Number(e.target.claimBlocksMax.value) || 0 }, 'pn-ss-max-msg', 'Saved.');
  });

  $('pn-mk-search').addEventListener('input', renderMarket);
  $('pn-mk-table').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-remove]');
    if (!b || !confirm('Take this listing off the market? The items go back to the seller\'s inbox.')) return;
    try {
      await api('api/market/remove', { id: b.dataset.remove });
      loadMarket();
    } catch (err) {
      alert(err.message);
    }
  });
  $('pn-mk-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const changes = { enabled: f.enabled.checked, currency: f.currency.value.trim(), listingDays: Number(f.listingDays.value) || 7,
      maxListings: Number(f.maxListings.value) || 10, maxPrice: Number(f.maxPrice.value) || 100000,
      bannedItems: f.bannedItems.value.split(',').map((x) => x.trim()).filter(Boolean) };
    if (changes.enabled && !mkSettings.settings.enabled && !confirm('Open the market? Players can sell and buy with /market right away.')) return;
    if (await mkSave(changes, 'pn-mk-msg', 'Saved.')) Dirty.reset('market');
  });
  ssClaimOpen(null);
  ssCmdOpen(null);

  // ── Community → Pets, and Market → Server shop → Pet listings ─────────────
  // One settings file: a pet (name, head, size, description) is made on the Pets page; its listing
  // (price, last day, how many, forSale) is set in the Server shop. Unlisted pets can still be granted.

  const ptFace = (hash) => hash ? `<img class="pn-pt-face" src="info/heads/${esc(hash)}" alt="" loading="lazy">` : '<span class="pn-pt-face"></span>';
  /** In the Server shop: listed and not taken out. */
  const ptListed = (p) => p.forSale && !p.retired;
  let ptlEditing = null;

  async function loadPets() {
    try {
      ptData = await api('api/pets');
    } catch (e) {
      return formMsg('pn-pt-msg', e.message, false);
    }
    const s = ptData.settings;
    const f = $('pn-pt-form');
    f.enabled.checked = s.enabled;
    f.particles.checked = s.particles;
    const edit = can('settings.server');
    f.querySelectorAll('input, button').forEach((el) => { el.disabled = !edit; });
    $('pn-pt-new').hidden = !edit;
    $('pn-ptl-new').hidden = !edit;
    if (!edit) { ptOpen(null); ptlOpen(null); }
    const cur = ptData.currency.replace(/^minecraft:/, '').replace(/_/g, ' ');
    setHelp(document.querySelector('.pn-pt-currency'), `In ${cur}s (the market's currency); 0 makes it free`);
    ptPerkOptions();
    renderPets();
    Dirty.reset('pets');
    pkFill();
    $('pn-pk-form').querySelectorAll('input, button, select').forEach((el) => { el.disabled = !edit; });
    Dirty.reset('petperks');
  }

  function ptInShop(p, sold) {
    if (!ptListed(p)) return 'not listed';
    if (p.stock > 0 && (sold[p.id] || 0) >= p.stock) return '<span class="pn-warn">sold out</span>';
    if (p.saleEnds && p.saleEnds < Date.now()) return '<span class="pn-warn">sale ended</span>';
    return p.price ? Number(p.price).toLocaleString() : 'free';
  }

  function renderPets() {
    const s = ptData.settings;
    const sold = ptData.state.sold || {};
    const owners = ptData.state.owners || {};
    const edit = can('settings.server');
    const pets = s.pets.filter((p) => !p.retired);
    const retired = s.pets.filter((p) => p.retired);
    const listed = pets.filter(ptListed);
    // The Pets page: every pet.
    $('pn-pt-intro').textContent = (s.enabled ? '' : 'Pets are off: switch them on above. ') + (ptData.running ? '' : 'The server is off: counts are from the last save. ')
      + `${pets.length} pet${pets.length === 1 ? '' : 's'}, ${listed.length} listed in the Server shop${retired.length ? `, ${retired.length} removed but still owned` : ''}.`;
    $('pn-pt-table').innerHTML = pets.length ? `<thead><tr><th>Pet</th><th>Description</th><th>Size</th><th>Perks</th><th>Players with it</th><th>Server shop</th><th></th></tr></thead><tbody>${pets.map((p) => `
      <tr><td><div class="pn-mk-item">${ptFace(ptData.heads[p.id])}<span>${esc(p.name)}</span></div></td>
      <td>${esc(p.description || '')}</td><td>${Number(p.size || 0.8)}</td><td>${ptPerkNames(p)}</td>
      <td>${Number(owners[p.id] || 0).toLocaleString()}</td><td>${ptInShop(p, sold)}</td>
      <td>${edit ? `<button type="button" class="np-btn small" data-edit="${esc(p.id)}"><i class="bi bi-pencil"></i> Edit</button>
        <button type="button" class="np-btn small" data-delete="${esc(p.id)}" title="Remove"><i class="bi bi-trash"></i></button>` : ''}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">No pets yet. Add one below.</td></tr></tbody>';
    $('pn-pt-retired-box').hidden = !retired.length;
    $('pn-pt-retired').innerHTML = retired.length ? `<thead><tr><th>Pet</th><th>Players with it</th><th></th></tr></thead><tbody>${retired.map((p) => `
      <tr><td><div class="pn-mk-item">${ptFace(ptData.heads[p.id])}<span>${esc(p.name)}</span></div></td><td>${Number(owners[p.id] || 0).toLocaleString()}</td>
      <td>${edit ? `<button type="button" class="np-btn small" data-edit="${esc(p.id)}"><i class="bi bi-pencil"></i> Name &amp; head</button>
        <button type="button" class="np-btn small" data-revive="${esc(p.id)}"><i class="bi bi-arrow-counterclockwise"></i> Restore</button>` : ''}</td></tr>`).join('')}</tbody>` : '';
    // The Server shop: only the listings.
    $('pn-ptl-intro').textContent = (s.enabled ? '' : 'Pets are off (Community → Pets), so none are sold right now. ')
      + (pets.length ? `${listed.length} of ${pets.length} pet${pets.length === 1 ? '' : 's'} listed.` : 'Add pets under Community → Pets first.');
    $('pn-ptl-table').innerHTML = listed.length ? `<thead><tr><th>Pet</th><th>Price</th><th>On sale</th><th>Sold</th><th>Players with it</th><th></th></tr></thead><tbody>${listed.map((p) => `
      <tr><td><div class="pn-mk-item">${dragGrip(p.name, edit && listed.length > 1)}${ptFace(ptData.heads[p.id])}<span>${esc(p.name)}</span></div></td>
      <td>${p.price ? Number(p.price).toLocaleString() : 'free'}</td><td>${ptSale(p)}</td>
      <td>${Number(sold[p.id] || 0).toLocaleString()}${p.stock > 0 ? ' of ' + Number(p.stock).toLocaleString() : ''}${p.stock > 0 && (sold[p.id] || 0) >= p.stock ? ' <span class="pn-warn">sold out</span>' : ''}</td>
      <td>${Number(owners[p.id] || 0).toLocaleString()}</td>
      <td>${edit ? `<button type="button" class="np-btn small" data-edit="${esc(p.id)}"><i class="bi bi-pencil"></i> Edit</button>
        <button type="button" class="np-btn small" data-unlist="${esc(p.id)}" title="Remove the listing (the pet stays)"><i class="bi bi-trash"></i></button>` : ''}</td></tr>`).join('')}</tbody>`
      : '<tbody><tr><td class="pn-hint">No pets listed. Add a listing below.</td></tr></tbody>';
    $('pn-ptl-new').disabled = !pets.some((p) => !ptListed(p));
    renderServerSales();
  }

  // ── The Pets page: a pet's name, head, size and description ──

  function ptOpen(pet) {
    ptEditing = pet ? pet.id : null;
    const f = $('pn-pt-edit');
    f.name.value = pet ? pet.name : '';
    f.description.value = pet ? pet.description || '' : '';
    f.size.value = pet && pet.size ? pet.size : 0.8;
    f.texture.value = pet ? pet.texture : '';
    const perks = pet && pet.perks ? pet.perks : [];
    f.perk1.value = perks[0] || '';
    f.perk2.value = perks[1] || '';
    ptPerkDesc();
    $('pn-pt-edit-title').textContent = pet ? (pet.retired ? 'Name and head of ' : 'Edit ') + pet.name : 'Add a pet';
    $('pn-pt-add').innerHTML = pet ? '<i class="bi bi-check2"></i> Save pet' : '<i class="bi bi-plus-lg"></i> Add pet';
    f.hidden = !pet;
    const face = $('pn-pt-face');
    face.hidden = !(pet && ptData && ptData.heads[pet.id]);
    if (!face.hidden) face.src = 'info/heads/' + ptData.heads[pet.id];
    formMsg('pn-pt-edit-msg', '', true);
  }

  async function ptSave(pets, msgId, done) {
    const body = { enabled: ptData.settings.enabled, size: ptData.settings.size, particles: ptData.settings.particles, pets };
    try {
      const res = await api('api/pets/settings', body);
      ptData.settings.pets = pets;
      ptData.heads = res.heads;
      renderPets();
      formMsg(msgId, done + (res.running ? ' Players see it within a few seconds.' : ''), true);
      return true;
    } catch (err) {
      formMsg(msgId, err.message, false);
      return false;
    }
  }

  $('pn-pt-edit').texture.addEventListener('change', async (e) => {
    const face = $('pn-pt-face');
    try {
      const res = await api('api/pets/texture', { texture: e.target.value });
      face.src = 'api/pets/head/' + res.head;
      face.hidden = false;
      formMsg('pn-pt-edit-msg', '', true);
    } catch (err) {
      face.hidden = true;
      formMsg('pn-pt-edit-msg', err.message, false);
    }
  });
  $('pn-pt-cancel').addEventListener('click', () => ptOpen(null));
  $('pn-pt-new').addEventListener('click', () => ssNew(ptOpen, 'pn-pt-edit', 'name'));
  $('pn-pt-edit').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const before = ptData.settings.pets.find((p) => p.id === ptEditing);
    // The listing stays as it was; a new pet isn't for sale until it's listed in the Server shop.
    const pet = { ...(before || { price: 0, saleEnds: 0, stock: 0, forSale: false }), id: ptEditing || undefined, name: f.name.value.trim(),
      description: f.description.value.trim(), size: Number(f.size.value) || 0.8, texture: f.texture.value.trim(),
      perks: [f.perk1.value, f.perk2.value].filter(Boolean) };
    const pets = ptData.settings.pets.map((p) => (p.id === ptEditing ? pet : p));
    if (!ptEditing) pets.push(pet);
    const wasEditing = ptEditing;
    if (await ptSave(pets, 'pn-pt-edit-msg', wasEditing ? 'Saved.' : 'Added. List it under Market → Server shop to sell it.')) {
      const fresh = await api('api/pets').catch(() => null);
      if (fresh) { ptData = fresh; renderPets(); }
      formMsg('pn-pt-note', $('pn-pt-edit-msg').textContent, true);
      ptOpen(null);
    }
  });
  async function ptClick(e) {
    const ed = e.target.closest('[data-edit]');
    if (ed) {
      ptOpen(ptData.settings.pets.find((p) => p.id === ed.dataset.edit));
      $('pn-pt-edit').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const revive = e.target.closest('[data-revive]');
    if (revive) {
      const pets = ptData.settings.pets.map((p) => (p.id === revive.dataset.revive ? { ...p, retired: false, forSale: false } : p));
      await ptSave(pets, 'pn-pt-note', 'Restored (not listed in the Server shop).');
      return;
    }
    const del = e.target.closest('[data-delete]');
    if (!del) return;
    const pet = ptData.settings.pets.find((p) => p.id === del.dataset.delete);
    if (!pet) return;
    const have = Number((ptData.state.owners || {})[pet.id] || 0);
    if (have > 0) {
      if (!confirm(`Remove ${pet.name}? ${have} player${have === 1 ? ' has' : 's have'} it and keep${have === 1 ? 's' : ''} it; its listing goes. It moves to "Removed, still owned", where you can still change its name and head.`)) return;
      if (ptEditing === pet.id) ptOpen(null);
      if (ptlEditing === pet.id) ptlOpen(null);
      await ptSave(ptData.settings.pets.map((p) => (p.id === pet.id ? { ...p, retired: true, forSale: false } : p)), 'pn-pt-note', 'Removed.');
      return;
    }
    if (!confirm(`Delete ${pet.name}? Nobody has it${ptListed(pet) ? ', and its Server shop listing goes too' : ''}.`)) return;
    if (ptEditing === pet.id) ptOpen(null);
    if (ptlEditing === pet.id) ptlOpen(null);
    await ptSave(ptData.settings.pets.filter((p) => p.id !== pet.id), 'pn-pt-note', 'Deleted.');
  }
  $('pn-pt-table').addEventListener('click', ptClick);
  $('pn-pt-retired').addEventListener('click', ptClick);
  $('pn-pt-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const enabled = f.enabled.checked;
    if (enabled && !ptData.settings.enabled && !confirm('Switch pets on? Players can use /pets and buy listed pets right away.')) return;
    try {
      const res = await api('api/pets/settings', { enabled, size: ptData.settings.size, particles: f.particles.checked, pets: ptData.settings.pets });
      formMsg('pn-pt-msg', res.running ? 'Saved, applies within a few seconds.' : 'Saved; applies when the server starts.', true);
      loadPets();
    } catch (err) {
      formMsg('pn-pt-msg', err.message, false);
    }
  });
  ptOpen(null);

  // ── Pet perks (two per pet), bond levels, names and reactions ──

  /** The pet's perks by name for the table, each with what it does on hover (HTML). */
  function ptPerkNames(p) {
    const all = (ptData && ptData.perks) || [];
    return (p.perks || []).map((id) => {
      const k = all.find((x) => x.id === id) || { label: id, description: '' };
      return `<span class="pn-pk-name" title="${esc(k.description)}">${esc(k.label)}</span>`;
    }).join(', ');
  }

  /** The perk lists in the pet editor, grouped. */
  function ptPerkOptions() {
    const all = ptData.perks || [];
    const group = (g, label) => `<optgroup label="${label}">${all.filter((k) => k.group === g).map((k) => `<option value="${esc(k.id)}" title="${esc(k.description)}">${esc(k.label)}</option>`).join('')}</optgroup>`;
    const html = '<option value="">None</option>' + group('HELPER', 'Helpers') + group('STRONG', 'Stronger');
    const f = $('pn-pt-edit');
    for (const sel of [f.perk1, f.perk2]) {
      const v = sel.value;
      sel.innerHTML = html;
      sel.value = v;
    }
    const k = ptData.settings.perks;
    const jump = '<a href="#" class="pn-pk-jump">Bond &amp; perks</a>';
    $('pn-pt-perk1-note').innerHTML = `Unlocks at bond level ${k.slot1Level}, for every pet (set under ${jump})`;
    $('pn-pt-perk2-note').innerHTML = `Unlocks at bond level ${k.slot2Level}, for every pet (set under ${jump})`;
    const list = (g) => all.filter((x) => x.group === g).map((x) => `<li><b>${esc(x.label)}</b>: ${esc(x.description)}</li>`).join('');
    $('pn-pk-list').innerHTML = `<h5>Helpers</h5><ul>${list('HELPER')}</ul><h5>Stronger</h5><ul>${list('STRONG')}</ul>`;
  }

  function ptPerkDesc() {
    const f = $('pn-pt-edit');
    const all = (ptData && ptData.perks) || [];
    const lines = [f.perk1.value, f.perk2.value].filter(Boolean).map((id) => all.find((k) => k.id === id)).filter(Boolean).map((k) => `${k.label}: ${k.description}.`);
    const clash = f.perk1.value && f.perk2.value && f.perk1.value === f.perk2.value ? ' Pick two different perks.' : '';
    const lamp = [f.perk1.value, f.perk2.value].includes('LANTERN') && [f.perk1.value, f.perk2.value].includes('NIGHT_EYES') ? ' Night Eyes already is a lantern: pick one of the two.' : '';
    $('pn-pt-perk-desc').textContent = lines.join(' ') + clash + lamp;
  }
  $('pn-pt-edit').addEventListener('click', (e) => {
    if (!e.target.closest('.pn-pk-jump')) return;
    e.preventDefault();
    $('pn-pk-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('pn-pt-edit').perk1.addEventListener('change', ptPerkDesc);
  $('pn-pt-edit').perk2.addEventListener('change', ptPerkDesc);

  /** The perks' strength fields: name, label, comment, min, max, step. */
  const PK_FIELDS = [
    ['lanternLevel', 'Lantern light', 'Light level around the pet (a torch is 14)', 1, 15, 1],
    ['nightEyesLevel', 'Night Eyes light deep down', 'Night Eyes is as bright as Lantern, and this bright where no daylight reaches', 1, 15, 1],
    ['fetchRadius', 'Fetch reaches (blocks)', '', 1, 10, 1],
    ['truffleRadius', 'Truffle Nose sniffs (blocks)', '', 1, 16, 1],
    ['fishingMinutes', 'Fishing every (minutes)', 'Of being out together, near water', 1, 1440, 1],
    ['gardenerSeconds', 'Gardener every (seconds)', 'One growth step for a crop', 5, 86400, 1],
    ['torchSeconds', 'Torch Bearer waits (seconds)', 'Between two torches', 1, 3600, 1],
    ['minerSeconds', 'Miner waits (seconds)', 'Between two blocks', 1, 3600, 1],
    ['chopperSeconds', 'Wood Chopper waits (seconds)', 'Between two logs', 1, 3600, 1],
    ['giftMinutes', 'Small Gifts every (minutes)', 'Of being out together, not AFK', 1, 10080, 1],
    ['secondWindMinutes', 'Second Wind waits (minutes)', 'Regeneration for 5 seconds at 2 hearts or less', 1, 10080, 1],
    ['nipperDamage', 'Nipper damage', '2 is one heart; a wolf does 4', 0.5, 20, 0.5],
    ['nipperSeconds', 'Nipper bites every (seconds)', '', 0.5, 60, 0.5],
    ['shieldSeconds', 'Shield pushes every (seconds)', '', 1, 600, 1],
    ['xpRadius', 'XP Magnet reaches (blocks)', 'Orbs come by themselves from 8 blocks', 8, 32, 1],
    ['cookMinutes', 'Cook every (minutes)', 'One raw food from the inventory', 1, 1440, 1],
    ['snackFood', 'Snack Sharer feeds at food level', '20 is full, 6 is when sprinting stops', 1, 19, 1],
    ['snackSeconds', 'Snack Sharer waits (seconds)', 'Between two snacks', 5, 3600, 1],
    ['tinkerMinutes', 'Tinkerer every (minutes)', 'Of being out together, not AFK', 1, 1440, 1],
    ['tinkerPoints', 'Tinkerer mends (durability)', 'An iron pickaxe has 250', 1, 1000, 1],
    ['lureLevels', 'Lure adds (levels)', 'Rod and pet together never go past Lure III', 1, 3, 1],
    ['eyeRadius', 'Watchful Eye sees (blocks)', '', 4, 48, 1],
    ['bagRows', 'Pack Mule bag (rows of 9)', 'Fewer rows later: what doesn\'t fit goes back to the player', 1, 6, 1],
    ['luckyPercent', 'Lucky Paw chance (%)', 'Per natural ore or grown crop broken', 1, 100, 1],
    ['fireSeconds', 'Fire Watch waits (seconds)', '', 1, 3600, 1],
    ['softPercent', 'Soft Paws takes (% of a fall)', 'Only falls that hurt more than a heart', 1, 100, 1],
    ['softMinutes', 'Soft Paws waits (minutes)', '0: every fall', 0, 1440, 1],
    ['roarCount', 'Guardian Roar needs (monsters)', 'Within 5 blocks', 1, 20, 1],
    ['roarMinutes', 'Guardian Roar waits (minutes)', '', 1, 1440, 1],
  ];
  $('pn-pk-tuning').innerHTML = PK_FIELDS.map(([name, label, comment, min, max, step]) => `<label class="np-form-row"><span>${esc(label)}${comment ? `<small class="pn-comment">${esc(comment)}</small>` : ''}</span><input type="number" name="${name}" min="${min}" max="${max}" step="${step}" required></label>`).join('');

  /** "Level 1 after 30 min, level 2 after 1 h 30 min…" for the levels that matter. */
  function pkLevels() {
    const f = $('pn-pk-form');
    const per = Number(f.levelMinutes.value) || 0;
    const max = Number(f.maxLevel.value) || 0;
    if (per < 1 || max < 1) return;
    const time = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
    const at = (n) => time(per * n * (n + 1) / 2);
    const s1 = Number(f.slot1Level.value);
    const s2 = Number(f.slot2Level.value);
    $('pn-pk-levels').textContent = `Out together: level 1 after ${at(1)}, the first perk (level ${s1}) after ${s1 > 0 ? at(s1) : 'no time'}, the second (level ${s2}) after ${s2 > 0 ? at(s2) : 'no time'}, the highest (level ${max}) after ${at(max)}.`;
  }
  ['levelMinutes', 'maxLevel', 'slot1Level', 'slot2Level'].forEach((n) => $('pn-pk-form')[n].addEventListener('input', pkLevels));

  function pkGiftRow(g) {
    return `<tr data-gift><td><input type="text" data-g="item" value="${esc(g.item || '')}" placeholder="minecraft:bone_meal" required></td>
      <td><input type="number" data-g="min" min="1" max="64" value="${Number(g.min) || 1}" required></td>
      <td><input type="number" data-g="max" min="1" max="64" value="${Number(g.max) || 1}" required></td>
      <td><input type="number" data-g="weight" min="1" max="1000" value="${Number(g.weight) || 1}" required></td>
      <td><button type="button" class="np-btn small" data-gift-del title="Remove"><i class="bi bi-trash"></i></button></td></tr>`;
  }

  function pkFill() {
    const s = ptData.settings;
    const k = s.perks;
    const f = $('pn-pk-form');
    f.enabled.checked = k.enabled;
    for (const n of ['slot1Level', 'slot2Level', 'levelMinutes', 'maxLevel', ...PK_FIELDS.map((x) => x[0])]) f[n].value = k[n];
    pkLevels();
    $('pn-pk-gifts').innerHTML = `<thead><tr><th>Item</th><th>Fewest</th><th>Most</th><th>Weight</th><th></th></tr></thead><tbody>${k.gifts.map(pkGiftRow).join('')}</tbody>`;
    f.names.checked = s.names;
    const colors = { ...ptData.defaults.nameColors, ...s.nameColors };
    $('pn-pk-colors').innerHTML = Object.entries(colors).map(([n, c]) => `<label class="np-check"><input type="checkbox" name="nameColor" value="${esc(n)}" data-hex="${esc(c)}" ${n in s.nameColors ? 'checked' : ''}>
      <span class="pn-cl-dot" style="background:${esc(c)}"></span>${esc(n)}</label>`).join('');
    f.reactionsOn.checked = s.reactions.enabled;
    f.gapSeconds.value = s.reactions.gapSeconds;
    $('pn-pk-reactions').innerHTML = `<thead><tr><th>Reaction</th><th>On</th><th>Bubble lines (one per line, up to 10, 32 characters each; a random one is said)</th></tr></thead><tbody>${(ptData.reactions || []).map((r) => {
      const e = s.reactions.list[r.id] || { on: true, lines: r.lines };
      return `<tr data-reaction="${esc(r.id)}"><td>${esc(r.label)}${r.warning ? ' <span class="np-tag">warning</span>' : ''}</td>
        <td><label class="np-switch"><input type="checkbox" data-r="on" ${e.on ? 'checked' : ''}><span></span></label></td>
        <td><div class="pn-pk-lines"><textarea data-r="lines" rows="${Math.max(2, Math.min(10, e.lines.length))}" spellcheck="false" placeholder="${esc(r.lines.join('\n'))}">${esc(e.lines.join('\n'))}</textarea><small data-r-count>${e.lines.length}/10</small></div></td></tr>`;
    }).join('')}</tbody>`;
  }

  // The line count next to each reaction's lines (the server takes at most 10 of up to 32 characters).
  $('pn-pk-reactions').addEventListener('input', (e) => {
    if (e.target.dataset.r !== 'lines') return;
    const lines = e.target.value.split('\n').map((l) => l.trim()).filter(Boolean);
    const c = e.target.parentElement.querySelector('[data-r-count]');
    c.textContent = `${lines.length}/10`;
    c.classList.toggle('pn-dg-warn', lines.length > 10 || lines.some((l) => l.length > 32));
  });

  $('pn-pk-gift-add').addEventListener('click', () => {
    $('pn-pk-gifts').querySelector('tbody').insertAdjacentHTML('beforeend', pkGiftRow({ item: '', min: 1, max: 1, weight: 1 }));
  });
  $('pn-pk-gifts').addEventListener('click', (e) => {
    const del = e.target.closest('[data-gift-del]');
    if (del) del.closest('tr').remove();
  });

  $('pn-pk-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const perks = { ...ptData.settings.perks, enabled: f.enabled.checked };
    for (const n of ['slot1Level', 'slot2Level', 'levelMinutes', 'maxLevel', ...PK_FIELDS.map((x) => x[0])]) perks[n] = Number(f[n].value);
    perks.gifts = [...$('pn-pk-gifts').querySelectorAll('tr[data-gift]')].map((tr) => ({
      item: tr.querySelector('[data-g=item]').value.trim(), min: Number(tr.querySelector('[data-g=min]').value),
      max: Number(tr.querySelector('[data-g=max]').value), weight: Number(tr.querySelector('[data-g=weight]').value) }));
    const nameColors = Object.fromEntries([...f.querySelectorAll('input[name=nameColor]:checked')].map((i) => [i.value, i.dataset.hex]));
    if (!Object.keys(nameColors).length) return formMsg('pn-pk-msg', 'Pick at least one name colour.', false);
    const list = {};
    $('pn-pk-reactions').querySelectorAll('tr[data-reaction]').forEach((tr) => {
      list[tr.dataset.reaction] = { on: tr.querySelector('[data-r=on]').checked, lines: tr.querySelector('[data-r=lines]').value.split(/\n|\|/).map((l) => l.trim()).filter(Boolean) };
    });
    const body = { perks, names: f.names.checked, nameColors, reactions: { enabled: f.reactionsOn.checked, gapSeconds: Number(f.gapSeconds.value), list } };
    try {
      const res = await api('api/pets/settings', body);
      formMsg('pn-pk-msg', res.running ? 'Saved, applies within a few seconds.' : 'Saved; applies when the server starts.', true);
      loadPets();
    } catch (err) {
      formMsg('pn-pk-msg', err.message, false);
    }
  });

  // ── Server shop → Pet listings: price, last day and how many ──

  function ptlPairs() {
    const f = $('pn-ptl-edit');
    f.saleEnd.disabled = f.always.checked;
    f.stock.disabled = f.unlimited.checked;
  }

  /** pet: the listed pet to edit, or null for a new listing (or to close the form). */
  function ptlOpen(pet) {
    ptlEditing = pet ? pet.id : null;
    const f = $('pn-ptl-edit');
    const choices = ptData ? ptData.settings.pets.filter((p) => !p.retired && (!ptListed(p) || (pet && p.id === pet.id))) : [];
    f.pet.innerHTML = choices.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    f.pet.disabled = !!pet;
    if (pet) f.pet.value = pet.id;
    const shown = pet || (ptData && ptData.settings.pets.find((p) => p.id === f.pet.value)) || null;
    // An unlisted pet keeps what it was last sold for, as a start.
    f.price.value = shown ? shown.price : '';
    f.always.checked = shown ? !shown.saleEnds || shown.saleEnds < Date.now() && !pet : true;
    f.saleEnd.value = ptDay(shown && shown.saleEnds && shown.saleEnds > Date.now() ? shown.saleEnds : Date.now() + 30 * 86400000);
    f.unlimited.checked = shown ? shown.stock === 0 : true;
    f.stock.value = shown && shown.stock > 0 ? shown.stock : 10;
    $('pn-ptl-edit-title').textContent = pet ? 'Listing of ' + pet.name : 'List a pet';
    $('pn-ptl-save').innerHTML = pet ? '<i class="bi bi-check2"></i> Save listing' : '<i class="bi bi-plus-lg"></i> Add listing';
    f.hidden = !pet;
    formMsg('pn-ptl-msg', '', true);
    ptlPairs();
  }

  $('pn-ptl-edit').always.addEventListener('change', ptlPairs);
  $('pn-ptl-edit').unlimited.addEventListener('change', ptlPairs);
  $('pn-ptl-edit').pet.addEventListener('change', () => {
    const f = $('pn-ptl-edit');
    const chosen = f.pet.value;
    ptlOpen(null);
    f.pet.value = chosen;
    const p = ptData.settings.pets.find((x) => x.id === chosen);
    if (p) { f.price.value = p.price; f.unlimited.checked = p.stock === 0; f.stock.value = p.stock > 0 ? p.stock : 10; ptlPairs(); }
    f.hidden = false;
  });
  $('pn-ptl-cancel').addEventListener('click', () => ptlOpen(null));
  $('pn-ptl-new').addEventListener('click', () => ssNew(ptlOpen, 'pn-ptl-edit', 'pet'));
  $('pn-ptl-edit').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const id = ptlEditing || f.pet.value;
    const before = ptData.settings.pets.find((p) => p.id === id);
    if (!before) return formMsg('pn-ptl-msg', 'Pick a pet.', false);
    const saleEnds = f.always.checked || !f.saleEnd.value ? 0 : new Date(f.saleEnd.value + 'T23:59:59').getTime();
    // A day in the past only matters when it was just picked (an ended sale can stay as it is).
    const sameDay = ptlEditing && before.saleEnds && saleEnds && ptDay(before.saleEnds) === f.saleEnd.value;
    if (!f.always.checked && !sameDay && (!f.saleEnd.value || saleEnds < Date.now())) return formMsg('pn-ptl-msg', 'Pick a day from today on, or switch on Always on sale.', false);
    const stock = f.unlimited.checked ? 0 : Number(f.stock.value) || 0;
    if (!f.unlimited.checked && stock < 1) return formMsg('pn-ptl-msg', 'Type how many can be sold, or switch on No limit.', false);
    const listing = { price: Number(f.price.value) || 0, saleEnds: sameDay ? before.saleEnds : saleEnds, stock, forSale: true };
    const pets = ptData.settings.pets.map((p) => (p.id === id ? { ...p, ...listing } : p));
    if (await ptSave(pets, 'pn-ptl-msg', ptlEditing ? 'Saved.' : 'Listed.')) {
      formMsg('pn-ptl-note', $('pn-ptl-msg').textContent, true);
      ptlOpen(null);
    }
  });
  $('pn-ptl-table').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) {
      ptlOpen(ptData.settings.pets.find((p) => p.id === ed.dataset.edit));
      $('pn-ptl-edit').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const un = e.target.closest('[data-unlist]');
    if (!un) return;
    const pet = ptData.settings.pets.find((p) => p.id === un.dataset.unlist);
    if (!pet || !confirm(`Stop selling ${pet.name}? The pet stays (Community → Pets), and players who have it keep it.`)) return;
    if (ptlEditing === pet.id) ptlOpen(null);
    await ptSave(ptData.settings.pets.map((p) => (p.id === pet.id ? { ...p, forSale: false } : p)), 'pn-ptl-note', 'Listing removed.');
  });
  orderRows($('pn-ptl-table'), async (order) => {
    // Only the listed pets change places; the others stay where they are in the list.
    const next = reordered(ptData.settings.pets.filter(ptListed), order);
    if (!await ptSave(ptData.settings.pets.map((p) => (ptListed(p) ? next.shift() : p)), 'pn-ptl-note', 'Order saved.')) renderPets();
  });
  ptlOpen(null);

  // ── Support: tickets + setup (Admin → Tickets), tags (Admin → Tags) ────────────────────

  const sp = { list: [], open: null, openId: null, filters: { status: 'open', category: '', claimed: '', q: '' }, setup: null, tags: null, guild: null, lastSig: '' };

  /** Discord's markdown, made safe: bold, italics, code, links, mentions. */
  function discordText(s, highlight) {
    let t = esc(s || '');
    if (highlight) t = t.replace(/\[\[\[/g, '<mark>').replace(/\]\]\]/g, '</mark>');
    t = t.replace(/```(?:[a-z0-9]+\n)?([\s\S]*?)```/g, (m, code) => `<pre class="pn-tk-pre">${code}</pre>`)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/__([^_\n]+)__/g, '<u>$1</u>')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>')
      .replace(/~~([^~\n]+)~~/g, '<s>$1</s>')
      .replace(/&lt;@!?(\d+)&gt;/g, '<span class="pn-tk-mention">@user</span>')
      .replace(/&lt;@&amp;(\d+)&gt;/g, '<span class="pn-tk-mention">@role</span>')
      .replace(/&lt;#(\d+)&gt;/g, '<span class="pn-tk-mention">#channel</span>')
      .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
    return t;
  }

  /** Select of the server's text channels (or categories). */
  function chanSelect(attr, value, list, empty) {
    const known = list.some((c) => c.id === value);
    return `<select ${attr}><option value="">${esc(empty)}</option>${list.map((c) => `<option value="${c.id}" ${c.id === value ? 'selected' : ''}>${c.parent !== undefined ? '#' : ''}${esc(c.name)}${c.parent ? ` (${esc(c.parent)})` : ''}</option>`).join('')}${value && !known ? `<option value="${esc(value)}" selected>${esc(value)} (not found)</option>` : ''}</select>`;
  }

  /** Checkboxes for roles (data-roles groups them). */
  function roleBox(group, selected, roles) {
    if (!roles.length) return '<p class="pn-hint">No roles to pick (the bot isn\'t connected).</p>';
    const sel = new Set(selected || []);
    return `<div class="pn-role-box" data-roles="${esc(group)}">${roles.map((r) => `<label class="pn-role-pick"><input type="checkbox" value="${r.id}" ${sel.has(r.id) ? 'checked' : ''}><span style="--role:${r.color || 'var(--faint)'}">${esc(r.name)}</span></label>`).join('')}${[...sel].filter((id) => !roles.some((r) => r.id === id)).map((id) => `<label class="pn-role-pick"><input type="checkbox" value="${esc(id)}" checked><span>${esc(id)} (gone)</span></label>`).join('')}</div>`;
  }
  const rolesOf = (root, group) => [...root.querySelectorAll(`[data-roles="${group}"] input:checked`)].map((i) => i.value);

  function chanBox(group, selected, channels) {
    const sel = new Set(selected || []);
    return `<div class="pn-role-box" data-roles="${esc(group)}">${channels.map((c) => `<label class="pn-role-pick"><input type="checkbox" value="${c.id}" ${sel.has(c.id) ? 'checked' : ''}><span>#${esc(c.name)}</span></label>`).join('')}</div>`;
  }

  // Tickets

  async function loadTickets(keepOpen) {
    const f = sp.filters;
    const qs = new URLSearchParams({ status: f.status, category: f.category, claimed: f.claimed, q: f.q });
    try {
      const data = await api('api/support/tickets?' + qs);
      sp.list = data.tickets;
      const sel = $('pn-tk-category');
      const cur = sel.value;
      sel.innerHTML = '<option value="">All categories</option>' + data.categories.map((c) => `<option value="${c.id}">${esc((c.emoji ? c.emoji + ' ' : '') + c.name)}</option>`).join('');
      sel.value = cur;
      $('pn-tk-off').hidden = data.enabled;
      renderTicketList();
      if (keepOpen && sp.openId) openTicket(sp.openId, true);
    } catch (err) {
      $('pn-tk-list').innerHTML = `<p class="pn-hint">${esc(err.message)}</p>`;
    }
  }

  function renderTicketList() {
    if (!sp.list.length) {
      $('pn-tk-list').innerHTML = `<p class="pn-hint pn-tk-empty">${sp.filters.q ? 'Nothing found.' : 'No tickets here.'}</p>`;
      return;
    }
    $('pn-tk-list').innerHTML = sp.list.map((t) => `<button type="button" class="pn-tk-item ${t.id === sp.openId ? 'on' : ''} ${t.status}" data-ticket="${t.id}">
      <span class="pn-tk-top"><b>#${t.number}</b> ${esc(t.openerName)}<span class="pn-tk-when" title="${esc(dateTime(t.lastActivity))}">${esc(new Date(t.lastActivity).toLocaleDateString())}</span></span>
      <span class="pn-tk-meta">${esc(t.categoryName || 'No category')}${t.claimedByName ? ` · 🙋 ${esc(t.claimedByName)}` : ''} · ${t.messages} message${t.messages === 1 ? '' : 's'}${t.status === 'open' ? ' · <span class="pn-tk-open">open</span>' : ''}${t.source !== 'panel' ? ' · imported' : ''}</span>
      ${t.topic ? `<span class="pn-tk-topic">${esc(t.topic)}</span>` : ''}
      ${t.snippet ? `<span class="pn-tk-snippet">${discordText(t.snippet, true)}</span>` : ''}
    </button>`).join('');
  }

  async function openTicket(id, quiet) {
    sp.openId = id;
    document.querySelectorAll('#pn-tk-list .pn-tk-item').forEach((b) => b.classList.toggle('on', +b.dataset.ticket === id));
    let data;
    try {
      data = await api('api/support/tickets/' + id);
    } catch (err) {
      if (!quiet) $('pn-tk-view').innerHTML = `<p class="pn-hint">${esc(err.message)}</p>`;
      return;
    }
    if (sp.openId !== id) return;
    const sig = JSON.stringify([data.ticket, data.messages.length, data.messages.map((m) => [m.content, m.deleted, m.edited])]);
    if (quiet && sig === sp.lastSig) return;
    sp.lastSig = sig;
    sp.open = data;
    const t = data.ticket;
    const open = t.status === 'open';
    const reply = can('support.reply');
    const draft = $('pn-tk-text') ? $('pn-tk-text').value : '';
    const log = $('pn-tk-msgs');
    const atBottom = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    const file = (a) => a.stored ? `api/support/tickets/${t.id}/files/${encodeURIComponent(a.stored)}` : a.url;
    const isImage = (a) => /^image\//.test(a.contentType || '') || /\.(png|jpe?g|gif|webp)$/i.test(a.name || '');
    $('pn-tk-view').innerHTML = `<div class="pn-tk-head">
        <div><h4>#${t.number} · ${esc(t.categoryName || 'No category')}</h4>
        <p class="pn-hint">Opened by <b>${esc(t.openerName)}</b> <code>${esc(t.openerId)}</code> · ${esc(dateTime(t.openedAt))}${t.claimedByName ? ` · claimed by <b>${esc(t.claimedByName)}</b>` : ''}${t.closedAt ? ` · closed ${esc(dateTime(t.closedAt))}${t.closedBy ? ' by ' + esc(t.closedBy) : ''}${t.closeReason ? ': ' + esc(t.closeReason) : ''}` : ''}${t.topic ? `<br>Topic: ${esc(t.topic)}` : ''}</p></div>
        <div class="pn-tk-actions">
          ${data.channelUrl ? `<a class="np-btn small" href="${esc(data.channelUrl)}" target="_blank" rel="noopener"><i class="bi bi-discord"></i> Open in Discord</a>` : ''}
          <a class="np-btn small" href="api/support/tickets/${t.id}/transcript"><i class="bi bi-download"></i> Transcript</a>
          ${reply && open ? (t.claimedByName ? '<button type="button" class="np-btn small" data-tk="release"><i class="bi bi-arrow-return-left"></i> Release</button>' : '<button type="button" class="np-btn small" data-tk="claim"><i class="bi bi-hand-index"></i> Claim</button>') : ''}
          ${reply && open ? '<button type="button" class="np-btn small danger" data-tk="close"><i class="bi bi-lock"></i> Close</button>' : ''}
          ${reply && !open ? '<button type="button" class="np-btn small" data-tk="reopen"><i class="bi bi-unlock"></i> Reopen</button>' : ''}
        </div></div>
      ${data.answers && data.answers.length ? `<dl class="pn-tk-answers">${data.answers.map((a) => `<dt>${esc(a.question)}</dt><dd>${discordText(a.answer || '—')}</dd>`).join('')}</dl>` : ''}
      <div class="pn-tk-msgs" id="pn-tk-msgs">${data.messages.length ? data.messages.map((m) => `<div class="pn-tk-msg ${m.staff ? 'staff' : ''} ${m.bot ? 'bot' : ''} ${m.deleted ? 'deleted' : ''}">
          ${m.avatar ? `<img class="pn-tk-av" src="${esc(m.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : '<span class="pn-tk-av"></span>'}
          <div class="pn-tk-body"><span class="pn-tk-who">${esc(m.author)}${m.panelUser ? ' <span class="pn-tk-tag">panel</span>' : m.staff ? ' <span class="pn-tk-tag">staff</span>' : ''}${m.bot ? ' <span class="pn-tk-tag">bot</span>' : ''}<span class="pn-tk-when" title="${esc(dateTime(m.at))}">${esc(new Date(m.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }))}${m.edited ? ' · edited' : ''}${m.deleted ? ' · deleted' : ''}</span></span>
          ${m.content ? `<div class="pn-tk-text">${discordText(m.content)}</div>` : ''}
          ${(m.embeds || []).map((e) => `<div class="pn-tk-embed">${e.title ? `<b>${esc(e.title)}</b>` : ''}${e.description ? `<div>${discordText(e.description)}</div>` : ''}${(e.fields || []).map((fl) => `<div><b>${esc(fl.name)}</b><div>${discordText(fl.value)}</div></div>`).join('')}</div>`).join('')}
          ${(m.attachments || []).map((a) => `<div class="pn-tk-att">${isImage(a) && file(a) ? `<a href="${esc(file(a))}" target="_blank" rel="noopener"><img src="${esc(file(a))}" alt="${esc(a.name)}" loading="lazy" referrerpolicy="no-referrer"></a>` : ''}<a href="${esc(file(a) || '#')}" target="_blank" rel="noopener"><i class="bi bi-paperclip"></i> ${esc(a.name)}</a>${a.stored ? '' : ' <span class="pn-hint">(Discord link, may have expired)</span>'}</div>`).join('')}
          </div></div>`).join('') : '<p class="pn-hint">No messages yet.</p>'}</div>
      ${reply && open ? `<form class="pn-tk-reply" id="pn-tk-reply">
          <textarea id="pn-tk-text" rows="3" maxlength="2000" placeholder="Write to the ticket (Enter sends, Shift+Enter for a new line)"></textarea>
          <div class="pn-tk-reply-row">
            <select id="pn-tk-tag" aria-label="Insert a tag"><option value="">Insert tag…</option>${(data.tags || []).map((tg, i) => `<option value="${i}">${esc(tg.name)}</option>`).join('')}</select>
            <span class="np-form-msg" id="pn-tk-msg"></span>
            <button type="submit" class="np-btn primary small"><i class="bi bi-send"></i> Send as ${esc(me.name)}</button>
          </div></form>` : ''}`;
    if ($('pn-tk-text')) $('pn-tk-text').value = draft;
    const box = $('pn-tk-msgs');
    if (atBottom || !quiet) box.scrollTop = box.scrollHeight;
  }

  // Avatars Discord no longer has (old tickets): an empty circle instead of a broken picture.
  $('pn-tk-view').addEventListener('error', (e) => { if (e.target.classList && e.target.classList.contains('pn-tk-av')) e.target.removeAttribute('src'); }, true);
  $('pn-tk-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ticket]');
    if (b) { sp.lastSig = ''; openTicket(+b.dataset.ticket); }
  });
  let tkSearchTimer = null;
  $('pn-tk-filters').addEventListener('input', () => {
    clearTimeout(tkSearchTimer);
    tkSearchTimer = setTimeout(() => {
      sp.filters = { status: $('pn-tk-status').value, category: $('pn-tk-category').value, claimed: $('pn-tk-claimed').value.trim(), q: $('pn-tk-search').value.trim() };
      loadTickets(false);
    }, 300);
  });
  $('pn-tk-view').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-tk]');
    if (!b || !sp.open) return;
    const t = sp.open.ticket;
    const action = b.dataset.tk;
    let body = {};
    if (action === 'close') {
      const reason = prompt(`Close ticket #${t.number}? The member sees the reason (optional):`, '');
      if (reason === null) return;
      body = { reason };
    }
    if (action === 'reopen' && !await confirmDialog({ title: `Reopen ticket #${t.number}?`, text: 'A new channel opens for the member, with the earlier conversation attached.', ok: 'Reopen', icon: 'bi-unlock', danger: false })) return;
    b.disabled = true;
    try {
      await api(`api/support/tickets/${t.id}/${action}`, body);
      sp.lastSig = '';
      await loadTickets(true);
    } catch (err) {
      alert(err.message);
      b.disabled = false;
    }
  });
  $('pn-tk-view').addEventListener('change', (e) => {
    if (e.target.id !== 'pn-tk-tag' || e.target.value === '') return;
    const tag = sp.open.tags[+e.target.value];
    const ta = $('pn-tk-text');
    ta.value = (ta.value ? ta.value + '\n' : '') + tag.content;
    e.target.value = '';
    ta.focus();
  });
  $('pn-tk-view').addEventListener('keydown', (e) => {
    if (e.target.id === 'pn-tk-text' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      $('pn-tk-reply').requestSubmit();
    }
  });
  $('pn-tk-view').addEventListener('submit', async (e) => {
    if (e.target.id !== 'pn-tk-reply') return;
    e.preventDefault();
    const ta = $('pn-tk-text');
    const text = ta.value.trim();
    if (!text) return;
    ta.disabled = true;
    try {
      await api(`api/support/tickets/${sp.open.ticket.id}/send`, { text });
      ta.value = '';
      sp.lastSig = '';
      await openTicket(sp.open.ticket.id, true);
    } catch (err) {
      $('pn-tk-msg').className = 'np-form-msg error';
      $('pn-tk-msg').textContent = err.message;
    } finally {
      if ($('pn-tk-text')) { $('pn-tk-text').disabled = false; $('pn-tk-text').focus(); }
    }
  });

  // Tag and ticket category cards open and close like the game cards (closed by default, remembered).
  const spOpen = new Set((() => { try { return JSON.parse(localStorage.getItem('pn-sp-open') || '[]'); } catch (e) { return []; } })());
  const spKeepOpen = () => { try { localStorage.setItem('pn-sp-open', JSON.stringify([...spOpen])); } catch (e) { /* private window */ } };
  // New cards are open; once saved they get an id, so remember the open ones by name until then.
  const spJustSaved = new Set();
  const spIsOpen = (kind, item) => !item.id || spOpen.has(kind + item.id) || spJustSaved.has(kind + 'n:' + item.name);
  function spHead(kind, item, icon, name, chips) {
    return `<div class="pn-rw-head pn-gm-toggle" title="Open or close"><i class="bi bi-chevron-right pn-gm-chevron"></i>
      <span class="pn-rw-give-icon">${icon}</span><b class="pn-gm-name" data-sp-name>${esc(name)}</b>${chips}</div>`;
  }
  /** Toggles a card from its header; true when the click was that. */
  function spToggle(e, kind, list) {
    const head = e.target.closest('.pn-gm-toggle');
    if (!head || e.target.closest('input, button, label, select, a, textarea')) return false;
    const card = head.closest('.pn-sp-card');
    const item = list[+card.dataset.idx];
    if (card.classList.toggle('sp-closed')) { if (item && item.id) spOpen.delete(kind + item.id); }
    else if (item && item.id) spOpen.add(kind + item.id);
    spKeepOpen();
    return true;
  }
  function spAll(box, kind, list, open) {
    box.querySelectorAll('.pn-sp-card').forEach((card) => {
      const item = list[+card.dataset.idx];
      card.classList.toggle('sp-closed', !open);
      if (item && item.id) { if (open) spOpen.add(kind + item.id); else spOpen.delete(kind + item.id); }
    });
    spKeepOpen();
  }
  function spRemember(box, kind) {
    box.querySelectorAll('.pn-sp-card:not(.sp-closed)').forEach((card) => {
      if (!+card.dataset.id) spJustSaved.add(kind + 'n:' + (card.querySelector('[data-k="name"]') || {}).value?.trim());
    });
  }
  // The header follows the name field.
  ['pn-tg-list', 'pn-ss2-cats'].forEach((id) => $(id).addEventListener('input', (e) => {
    if (e.target.dataset.k !== 'name' && e.target.dataset.k !== 'emoji') return;
    const card = e.target.closest('.pn-sp-card');
    const name = card.querySelector('[data-k="name"]').value.trim();
    card.querySelector('[data-sp-name]').textContent = name || (id === 'pn-tg-list' ? 'New tag' : 'New category');
    const emoji = card.querySelector('[data-k="emoji"]');
    if (emoji) card.querySelector('.pn-rw-give-icon').innerHTML = emoji.value.trim() ? esc(emoji.value.trim()) : '<i class="bi bi-ticket-perforated"></i>';
  }));

  // Tags

  async function loadTags() {
    try {
      sp.tags = await api('api/support/tags');
    } catch (err) {
      $('pn-tg-list').innerHTML = `<p class="pn-hint">${esc(err.message)}</p>`;
      return;
    }
    renderTags();
    Dirty.reset('supporttags');
  }

  function renderTags() {
    const d = sp.tags;
    const manage = can('support.manage');
    $('pn-tg-add').hidden = !manage;
    $('pn-tg-list').innerHTML = d.tags.length ? d.tags.map((t, i) => `<section class="np-card pn-tg pn-sp-card${spIsOpen('t', t) ? '' : ' sp-closed'}" data-tag="${i}" data-idx="${i}" data-id="${t.id}">
      ${spHead('t', t, '<i class="bi bi-tag"></i>', t.name || 'New tag', `<span class="np-chip">${t.uses || 0} use${t.uses === 1 ? '' : 's'}</span>${t.auto ? '<span class="np-chip gold">answers on its own</span>' : ''}`)}
      <div class="pn-tg-head"><label class="pn-field">Name <small class="pn-hint">for /tag</small><input type="text" data-k="name" value="${esc(t.name)}" maxlength="32" spellcheck="false" ${manage ? '' : 'disabled'}></label>
        <span class="pn-hint">${t.uses || 0} use${t.uses === 1 ? '' : 's'}</span>
        ${manage ? '<button type="button" class="np-btn small danger" data-tg-del><i class="bi bi-trash"></i></button>' : ''}</div>
      <label class="pn-field">Text <small class="pn-hint">Discord markdown; at most 2000 characters</small><textarea data-k="content" rows="4" maxlength="2000" ${manage ? '' : 'disabled'}>${esc(t.content)}</textarea></label>
      <div class="np-form-grid">
        <label class="np-form-row"><span>Answers on its own<span class="pn-comment">When a member's message matches the pattern, the bot replies with this tag (never to bots, never in the chat bridge channel).</span></span><span class="np-switch"><input type="checkbox" data-k="auto" ${t.auto ? 'checked' : ''} ${manage ? '' : 'disabled'}><span></span></span></label>
        <label class="np-form-row"><span>Wait before answering again<span class="pn-comment">Seconds, per channel</span></span><input type="number" data-k="cooldownS" min="0" max="86400" value="${t.cooldownS ?? 60}" ${manage ? '' : 'disabled'}></label>
      </div>
      <label class="pn-field">Pattern <small class="pn-hint">a regular expression; case doesn't matter, e.g. <code>crash(ed|es)?|latest\\.log</code></small><input type="text" data-k="regex" value="${esc(t.regex || '')}" spellcheck="false" ${manage ? '' : 'disabled'}></label>
      <div class="pn-tg-test" data-dirty-ignore><input type="text" placeholder="Try a message here" data-tg-try><span class="pn-tg-result"></span></div>
      <details class="pn-advanced"><summary>Channels where it answers on its own (none ticked = every channel but the chat bridge)</summary>${chanBox('ch' + i, t.channelIds, d.guild.channels)}</details>
    </section>`).join('') : '<p class="pn-hint">No tags yet.</p>';
  }

  function collectTags() {
    return [...document.querySelectorAll('#pn-tg-list [data-tag]')].map((card) => ({
      id: +card.dataset.id || 0,
      name: card.querySelector('[data-k="name"]').value.trim(),
      content: card.querySelector('[data-k="content"]').value,
      regex: card.querySelector('[data-k="regex"]').value.trim() || null,
      auto: card.querySelector('[data-k="auto"]').checked,
      cooldownS: +card.querySelector('[data-k="cooldownS"]').value || 0,
      channelIds: rolesOf(card, 'ch' + card.dataset.tag),
      uses: 0,
    }));
  }

  [['pn-tg-all', 'pn-tg-list', 't', () => sp.tags.tags], ['pn-ss2-cat-all', 'pn-ss2-cats', 'c', () => sp.setup.categories]].forEach(([tools, box, kind, list]) =>
    $(tools).addEventListener('click', (e) => {
      const b = e.target.closest('[data-sp-all]');
      if (b) spAll($(box), kind, list(), b.dataset.spAll === 'open');
    }));
  $('pn-tg-add').addEventListener('click', () => {
    sp.tags.tags = collectTags();
    sp.tags.tags.unshift({ id: 0, name: '', content: '', regex: null, auto: false, cooldownS: 60, channelIds: [], uses: 0 });
    renderTags();
    document.querySelector('#pn-tg-list [data-k="name"]').focus();
  });
  $('pn-tg-list').addEventListener('click', (e) => {
    if (spToggle(e, 't', sp.tags.tags)) return;
    if (!e.target.closest('[data-tg-del]')) return;
    const card = e.target.closest('[data-tag]');
    sp.tags.tags = collectTags();
    sp.tags.tags.splice(+card.dataset.tag, 1);
    renderTags();
  });
  let tgTimer = null;
  $('pn-tg-list').addEventListener('input', (e) => {
    const card = e.target.closest('[data-tag]');
    if (!card || !(e.target.matches('[data-tg-try]') || e.target.dataset.k === 'regex')) return;
    clearTimeout(tgTimer);
    tgTimer = setTimeout(async () => {
      const out = card.querySelector('.pn-tg-result');
      const text = card.querySelector('[data-tg-try]').value;
      const regex = card.querySelector('[data-k="regex"]').value;
      if (!text || !regex) { out.textContent = ''; return; }
      try {
        const r = await api('api/support/regex-test', { regex, text });
        out.className = 'pn-tg-result ' + (r.error ? 'bad' : r.match ? 'ok' : '');
        out.textContent = r.error ? r.error : r.match ? '✓ matches' : 'no match';
      } catch (err) { out.textContent = err.message; }
    }, 250);
  });
  $('pn-tg-save').addEventListener('click', async () => {
    try {
      await api('api/support/tags', { tags: collectTags() });
      spRemember($('pn-tg-list'), 't');
      formMsg('pn-tg-msg', 'Saved.', true);
      setTimeout(loadTags, 1500);
    } catch (err) {
      formMsg('pn-tg-msg', err.message, false);
    }
  });

  // Setup

  async function loadSupportSetup() {
    try {
      sp.setup = await api('api/support/setup');
    } catch (err) {
      $('pn-ss2-problems').hidden = false;
      $('pn-ss2-problems').textContent = err.message;
      return;
    }
    renderSupportSetup();
    Dirty.reset('supportsetup');
  }

  function renderSupportSetup() {
    const d = sp.setup;
    const s = d.settings;
    const g = d.guild;
    const form = $('pn-ss2-form');
    const probs = d.problems || [];
    $('pn-ss2-problems').hidden = !probs.length;
    $('pn-ss2-problems').innerHTML = probs.map((p) => `<div>⚠️ ${esc(p)}</div>`).join('') + (probs.length && d.inviteUrl ? `<div><a href="${esc(d.inviteUrl)}" target="_blank" rel="noopener">Invite the bot again with all permissions</a></div>` : '');
    form.enabled.checked = !!s.enabled;
    form.maxOpenPerUser.value = s.maxOpenPerUser;
    form.autoCloseDays.value = s.autoCloseDays;
    form.autoCloseWarnHours.value = s.autoCloseWarnHours;
    form.autoCloseWarning.value = s.autoCloseWarning || '';
    form.transcriptDm.checked = !!s.transcriptDm;
    form.closedDm.value = s.closedDm || '';
    form.pingStaff.checked = !!s.pingStaff;
    form.panelTitle.value = s.panelTitle || '';
    form.panelText.value = s.panelText || '';
    form.panelButton.value = s.panelButton || '';
    form.panelColor.value = s.panelColor || '#7983f5';
    $('pn-ss2-panelchannel').innerHTML = chanSelect('name="panelChannelId"', s.panelChannelId, g.channels, 'Pick a channel');
    $('pn-ss2-logchannel').innerHTML = chanSelect('name="logChannelId"', s.logChannelId, g.channels, 'Nowhere');
    $('pn-ss2-ticketcat').innerHTML = chanSelect('name="ticketCategoryId"', s.ticketCategoryId, g.categories, 'None');
    $('pn-ss2-staff').innerHTML = roleBox('staff', s.staffRoleIds, g.roles);
    $('pn-ss2-posted').textContent = s.panelMessageId ? 'Posted (Post again updates that message).' : 'Not posted yet.';
    renderCategories();
  }

  function renderCategories() {
    const d = sp.setup;
    const g = d.guild;
    $('pn-ss2-cats').innerHTML = d.categories.length ? d.categories.map((c, i) => `<section class="np-card pn-cat pn-sp-card${spIsOpen('c', c) ? '' : ' sp-closed'}${c.enabled !== false ? '' : ' off'}" data-cat="${i}" data-idx="${i}" data-id="${c.id}">
      ${spHead('c', c, c.emoji ? esc(c.emoji) : '<i class="bi bi-ticket-perforated"></i>', c.name || 'New category',
        `${c.enabled !== false ? '' : '<span class="np-chip">not offered</span>'}<span class="np-chip">${(c.questions || []).length} question${(c.questions || []).length === 1 ? '' : 's'}</span>`)}
      <div class="pn-tg-head">
        <label class="pn-field pn-cat-emoji">Emoji<input type="text" data-k="emoji" value="${esc(c.emoji || '')}" maxlength="64" placeholder="🌸"></label>
        <label class="pn-field">Name<input type="text" data-k="name" value="${esc(c.name)}" maxlength="80" placeholder="e.g. the pack's name"></label>
        <label class="np-check"><input type="checkbox" data-k="enabled" ${c.enabled !== false ? 'checked' : ''}> Offered</label>
        <button type="button" class="np-btn small" data-cat-up title="Move up"><i class="bi bi-arrow-up"></i></button>
        <button type="button" class="np-btn small danger" data-cat-del title="Remove"><i class="bi bi-trash"></i></button>
      </div>
      <label class="pn-field">Description <small class="pn-hint">shown in the menu</small><input type="text" data-k="description" value="${esc(c.description || '')}" maxlength="100"></label>
      <div class="np-form-grid">
        <label class="np-form-row"><span>Discord category<span class="pn-comment">Where this category's ticket channels go</span></span>${chanSelect('data-k="discordCategoryId"', c.discordCategoryId, g.categories, 'Default (from Tickets)')}</label>
        <label class="np-form-row"><span>Channel name<span class="pn-comment"><code>{category}</code>, <code>{number}</code>, <code>{name}</code></span></span><input type="text" data-k="channelName" value="${esc(c.channelName || '{category}-{number}')}" maxlength="90"></label>
      </div>
      <label class="pn-field">Opening message <small class="pn-hint"><code>{user}</code>, <code>{name}</code>, <code>{category}</code>, <code>{number}</code>; empty = a friendly default</small><textarea data-k="openingMessage" rows="3" maxlength="4000">${esc(c.openingMessage || '')}</textarea></label>
      <div class="pn-field">Staff of this category <small class="pn-hint">on top of the staff roles above</small>${roleBox('cat' + i, c.staffRoleIds, g.roles)}</div>
      <div class="pn-field">Questions <small class="pn-hint">asked in a form before the ticket opens; at most 5</small>
        <div class="pn-cat-qs">${(c.questions || []).map((q, j) => `<div class="pn-cat-q" data-q="${j}">
          <input type="text" data-q-k="label" value="${esc(q.label)}" maxlength="45" placeholder="Question">
          <select data-q-k="style"><option value="short">Short answer</option><option value="long" ${q.style === 'long' ? 'selected' : ''}>Long answer</option></select>
          <input type="text" data-q-k="placeholder" value="${esc(q.placeholder || '')}" maxlength="100" placeholder="Example answer (optional)">
          <label class="np-check"><input type="checkbox" data-q-k="required" ${q.required ? 'checked' : ''}> Required</label>
          <button type="button" class="np-btn small" data-q-del><i class="bi bi-x-lg"></i></button></div>`).join('')}</div>
        ${(c.questions || []).length < 5 ? '<button type="button" class="np-btn small" data-q-add><i class="bi bi-plus-lg"></i> Question</button>' : ''}</div>
    </section>`).join('') : '<p class="pn-hint">No categories yet: add one for each pack (or topic) people ask about.</p>';
  }

  function collectCategories() {
    return [...document.querySelectorAll('#pn-ss2-cats [data-cat]')].map((card) => ({
      id: +card.dataset.id || 0,
      name: card.querySelector('[data-k="name"]').value.trim(),
      emoji: card.querySelector('[data-k="emoji"]').value.trim(),
      description: card.querySelector('[data-k="description"]').value.trim(),
      discordCategoryId: card.querySelector('[data-k="discordCategoryId"]').value,
      channelName: card.querySelector('[data-k="channelName"]').value.trim(),
      openingMessage: card.querySelector('[data-k="openingMessage"]').value,
      enabled: card.querySelector('[data-k="enabled"]').checked,
      staffRoleIds: rolesOf(card, 'cat' + card.dataset.cat),
      questions: [...card.querySelectorAll('[data-q]')].map((q) => ({
        label: q.querySelector('[data-q-k="label"]').value.trim(), style: q.querySelector('[data-q-k="style"]').value,
        placeholder: q.querySelector('[data-q-k="placeholder"]').value.trim(), required: q.querySelector('[data-q-k="required"]').checked,
      })),
      sort: 0,
    }));
  }

  $('pn-ss2-cat-add').addEventListener('click', () => {
    sp.setup.categories = collectCategories();
    sp.setup.categories.push({ id: 0, name: '', emoji: '', description: '', discordCategoryId: '', channelName: '{category}-{number}', openingMessage: '', enabled: true, staffRoleIds: [], questions: [] });
    renderCategories();
  });
  $('pn-ss2-cats').addEventListener('click', (e) => {
    if (spToggle(e, 'c', sp.setup.categories)) return;
    const card = e.target.closest('[data-cat]');
    if (!card) return;
    const i = +card.dataset.cat;
    const act = e.target.closest('[data-cat-del],[data-cat-up],[data-q-add],[data-q-del]');
    if (!act) return;
    const cats = collectCategories();
    if (act.matches('[data-cat-del]')) cats.splice(i, 1);
    if (act.matches('[data-cat-up]') && i > 0) [cats[i - 1], cats[i]] = [cats[i], cats[i - 1]];
    if (act.matches('[data-q-add]')) cats[i].questions.push({ label: '', style: 'short', placeholder: '', required: true });
    if (act.matches('[data-q-del]')) cats[i].questions.splice(+act.closest('[data-q]').dataset.q, 1);
    sp.setup.categories = cats;
    renderCategories();
  });

  function supportSettingsBody() {
    const form = $('pn-ss2-form');
    return {
      enabled: form.enabled.checked, staffRoleIds: rolesOf(form, 'staff'),
      panelChannelId: form.panelChannelId.value, panelMessageId: sp.setup.settings.panelMessageId,
      panelTitle: form.panelTitle.value.trim(), panelText: form.panelText.value, panelButton: form.panelButton.value.trim(), panelColor: form.panelColor.value,
      logChannelId: form.logChannelId.value, ticketCategoryId: form.ticketCategoryId.value, pingStaff: form.pingStaff.checked,
      maxOpenPerUser: +form.maxOpenPerUser.value || 0, autoCloseDays: +form.autoCloseDays.value || 0, autoCloseWarnHours: +form.autoCloseWarnHours.value || 24,
      autoCloseWarning: form.autoCloseWarning.value, transcriptDm: form.transcriptDm.checked, closedDm: form.closedDm.value,
    };
  }

  $('pn-ss2-save').addEventListener('click', async () => {
    try {
      await api('api/support/setup', { settings: supportSettingsBody(), categories: collectCategories() });
      spRemember($('pn-ss2-cats'), 'c');
      formMsg('pn-ss2-msg', 'Saved.', true);
      setTimeout(loadSupportSetup, 1500);
    } catch (err) {
      formMsg('pn-ss2-msg', err.message, false);
    }
  });
  $('pn-ss2-form').addEventListener('submit', (e) => e.preventDefault());
  $('pn-ss2-post').addEventListener('click', async () => {
    const out = $('pn-ss2-post-msg');
    if (Dirty.any()) { out.className = 'np-form-msg error'; out.textContent = 'Save first.'; return; }
    try {
      await api('api/support/post', {});
      out.className = 'np-form-msg ok';
      out.textContent = 'Posted.';
      loadSupportSetup();
    } catch (err) {
      out.className = 'np-form-msg error';
      out.textContent = err.message;
    }
  });
  $('pn-ss2-import').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const out = $('pn-ss2-import-msg');
    const body = new FormData();
    for (const k of ['url', 'user', 'password', 'key']) body.append(k, f[k].value);
    if (f.file.files[0]) body.append('file', f.file.files[0]);
    out.className = 'np-form-msg';
    out.textContent = 'Starting…';
    try {
      const res = await fetch('api/support/import', { method: 'POST', headers: { 'X-NCC': '1' }, body });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || res.statusText);
      const r = await awaitJob(data.job, (p) => { out.textContent = p || 'Working…'; });
      out.className = 'np-form-msg ok';
      out.textContent = `Imported ${r.tickets} ticket${r.tickets === 1 ? '' : 's'} with ${r.messages} messages, ${r.categories} categor${r.categories === 1 ? 'y' : 'ies'} and ${r.tags} tag${r.tags === 1 ? '' : 's'}${r.skipped ? ` (${r.skipped} already there)` : ''}.`;
      f.password.value = '';
      f.key.value = '';
      f.file.value = '';
      loadSupportSetup();
    } catch (err) {
      out.className = 'np-form-msg error';
      out.textContent = err.message;
    }
  });

  // ── Moderation (Admin → Moderation) ────────────────────────────────────

  const md = { setup: null, member: null, cases: [], logs: [], caseFilters: {}, logFilters: {} };
  const MOD_TYPES = { warn: 'Warning', timeout: 'Timeout', untimeout: 'Timeout lifted', kick: 'Kick', ban: 'Ban', softban: 'Softban', unban: 'Unban' };
  const human = (s) => { if (!s) return ''; if (s % 86400 === 0) return s / 86400 + ' d'; if (s % 3600 === 0) return s / 3600 + ' h'; if (s % 60 === 0) return s / 60 + ' min'; return s + ' s'; };

  async function loadModCases() {
    const f = md.caseFilters;
    try {
      const data = await api('api/mod/cases?' + new URLSearchParams({ q: f.q || '', type: f.type || '', source: f.source || '' }));
      md.cases = data.cases;
    } catch (err) {
      $('pn-mc-rows').innerHTML = `<tr><td colspan="6">${esc(err.message)}</td></tr>`;
      return;
    }
    $('pn-mc-act').hidden = !can('mod.act');
    $('pn-mc-purge-card').hidden = !can('mod.act');
    renderCaseRows($('pn-mc-rows'), md.cases);
    if (!md.setup) { try { md.setup = await api('api/mod/setup'); renderPurgeChannels(); } catch (e) { /* no channels */ } }
  }

  function renderCaseRows(tbody, list) {
    tbody.innerHTML = list.length ? list.map((c) => `<tr class="${c.active ? '' : 'pn-mc-inactive'}">
      <td>#${c.id}</td>
      <td title="${esc(dateTime(c.at))}">${esc(new Date(c.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }))}</td>
      <td><span class="pn-mc-type ${c.type}">${esc(MOD_TYPES[c.type] || c.type)}</span>${c.duration ? ` ${esc(human(c.duration))}` : ''}</td>
      <td><button type="button" class="pn-link-btn" data-member="${esc(c.userId)}">${esc(c.userName || c.userId)}</button></td>
      <td><span data-reason="${c.id}">${esc(c.reason)}</span>${c.excerpt ? `<div class="pn-hint pn-mc-excerpt">“${esc(c.excerpt)}”</div>` : ''}</td>
      <td>${esc(c.moderator || '')}${c.source !== 'manual' && c.source !== 'panel' ? ` <span class="pn-hint">(${esc(c.source)}${c.rule ? ': ' + esc(c.rule) : ''})</span>` : c.source === 'panel' ? ' <span class="pn-hint">(panel)</span>' : ''}
        ${can('mod.act') ? `<button type="button" class="pn-link-btn" data-edit-case="${c.id}" title="Change the reason"><i class="bi bi-pencil"></i></button>` : ''}</td></tr>`).join('') : '<tr><td colspan="6" class="pn-hint">No cases.</td></tr>';
  }

  function renderPurgeChannels() {
    if (!md.setup) return;
    $('pn-mc-purge-ch').innerHTML = chanSelect('id="pn-mc-purge-channel"', '', md.setup.guild.channels, 'Pick a channel');
  }

  let mcTimer = null;
  $('pn-mc-filters').addEventListener('input', () => {
    clearTimeout(mcTimer);
    mcTimer = setTimeout(() => {
      md.caseFilters = { q: $('pn-mc-search').value.trim(), type: $('pn-mc-type').value, source: $('pn-mc-source').value };
      loadModCases();
    }, 300);
  });

  document.addEventListener('click', async (e) => {
    const m = e.target.closest('[data-member]');
    if (m && m.closest('[data-tab="modcases"], [data-tab="modlogs"]')) {
      if (activeTab !== 'modcases') selectTab('modcases');
      showMember(m.dataset.member);
      return;
    }
    const ed = e.target.closest('[data-edit-case]');
    if (ed) {
      const id = ed.dataset.editCase;
      const cur = (md.cases.find((c) => String(c.id) === id) || (md.member && md.member.cases.find((c) => String(c.id) === id)) || {}).reason || '';
      const reason = prompt(`New reason for case #${id}:`, cur);
      if (!reason) return;
      try {
        await api('api/mod/cases/' + id, { reason });
        loadModCases();
        if (md.member) showMember(md.member.id);
      } catch (err) { alert(err.message); }
    }
  });

  let mmTimer = null;
  $('pn-mc-find').addEventListener('input', () => {
    clearTimeout(mmTimer);
    const q = $('pn-mc-find').value.trim();
    mmTimer = setTimeout(async () => {
      if (!q) { $('pn-mc-found').innerHTML = ''; return; }
      try {
        const r = await api('api/mod/members?q=' + encodeURIComponent(q));
        $('pn-mc-found').innerHTML = r.members.length ? r.members.map((m) => `<button type="button" class="pn-mc-found" data-member="${esc(m.id)}">${m.avatar ? `<img src="${esc(m.avatar)}" alt="" referrerpolicy="no-referrer">` : ''}<b>${esc(m.name)}</b> ${m.user ? '@' + esc(m.user) : ''}${m.member ? '' : ' <span class="pn-hint">(not on the server)</span>'}</button>`).join('') : '<span class="pn-hint">Nobody found. A Discord user ID always works.</span>';
      } catch (err) { $('pn-mc-found').textContent = err.message; }
    }, 350);
  });

  async function showMember(id) {
    $('pn-mc-member').hidden = false;
    $('pn-mc-member-info').innerHTML = '<p class="pn-hint">Loading…</p>';
    let m;
    try {
      m = await api('api/mod/members/' + encodeURIComponent(id));
    } catch (err) {
      $('pn-mc-member-info').innerHTML = `<p class="pn-hint">${esc(err.message)}</p>`;
      return;
    }
    md.member = m;
    const days = (t) => Math.floor((Date.now() - t) / 86400000);
    $('pn-mc-member-info').innerHTML = `<div class="pn-mc-card">
      ${m.avatar ? `<img src="${esc(m.avatar)}" alt="" class="pn-mc-av" referrerpolicy="no-referrer">` : ''}
      <div><h4>${esc(m.name || m.user || m.id)} ${m.user ? `<small>@${esc(m.user)}</small>` : ''}</h4>
      <p class="pn-hint"><code>${esc(m.id)}</code>${m.created ? ` · account ${days(m.created)} days old` : ''}${m.joined ? ` · joined ${esc(dateTime(m.joined))}` : ''}${m.member === false ? ' · not on the server' : ''}${m.banned ? ' · <b>banned</b>' + (m.banReason ? ': ' + esc(m.banReason) : '') : ''}${m.timeoutUntil ? ` · timed out until ${esc(dateTime(m.timeoutUntil))}` : ''}</p>
      ${m.player ? `<p class="pn-hint"><i class="bi bi-controller"></i> Minecraft: <b>${esc(m.player.name)}</b></p>` : ''}
      ${m.roles && m.roles.length ? `<div class="pn-mc-roles">${m.roles.map((r) => `<span style="--role:${r.color || 'var(--faint)'}">${esc(r.name)}</span>`).join('')}</div>` : ''}
      ${m.canAct === false ? '<p class="pn-hint">⚠️ The bot can\'t act on this member (their role is above the bot\'s, or they own the server).</p>' : ''}</div></div>`;
    $('pn-mc-also-game').hidden = !m.player;
    renderCaseRows($('pn-mc-member-rows'), m.cases || []);
    $('pn-mc-act').dataset.user = m.id;
    $('pn-mc-member').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  $('pn-mc-act').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    const type = e.submitter && e.submitter.dataset.action;
    if (!type || !md.member) return;
    const out = $('pn-mc-act-msg');
    const label = MOD_TYPES[type] || type;
    if (['kick', 'ban', 'softban'].includes(type) && !await confirmDialog({ title: `${label}: ${md.member.name || md.member.user || md.member.id}?`, text: f.reason.value.trim() ? 'Reason: ' + f.reason.value.trim() : 'No reason given.', ok: label, icon: 'bi-hammer' })) return;
    try {
      const r = await api('api/mod/action', { type, userId: md.member.id, reason: f.reason.value.trim(), duration: f.duration.value.trim(), deleteDays: f.deleteDays.value, alsoGame: f.alsoGame.checked });
      out.className = 'np-form-msg ok';
      out.textContent = `${label} done${r.case ? ` (case #${r.case})` : ''}.${r.game ? ' ' + r.game : ''}`;
      f.reason.value = '';
      showMember(md.member.id);
      loadModCases();
    } catch (err) {
      out.className = 'np-form-msg error';
      out.textContent = err.message;
    }
  });

  $('pn-mc-purge').addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('pn-mc-purge-msg');
    const ch = $('pn-mc-purge-channel');
    const f = e.target;
    if (!ch || !ch.value) { out.className = 'np-form-msg error'; out.textContent = 'Pick a channel.'; return; }
    if (!await confirmDialog({ title: `Delete up to ${f.count.value} messages?`, text: 'In #' + ch.selectedOptions[0].textContent.replace(/^#/, '') + '. Deleted messages can\'t be brought back.', ok: 'Delete', icon: 'bi-trash' })) return;
    try {
      const r = await api('api/mod/purge', { channelId: ch.value, count: f.count.value, userId: f.userId.value.trim(), contains: f.contains.value });
      out.className = 'np-form-msg ok';
      out.textContent = `Deleted ${r.deleted} message${r.deleted === 1 ? '' : 's'}.`;
    } catch (err) {
      out.className = 'np-form-msg error';
      out.textContent = err.message;
    }
  });

  // Logs

  const LOG_TYPES = { message_delete: 'Message deleted', message_edit: 'Message edited', purge: 'Purge', join: 'Joined', leave: 'Left', ban: 'Ban', unban: 'Unban', kick: 'Kick',
    timeout: 'Timeout', untimeout: 'Timeout lifted', nick: 'Nickname', roles: 'Roles', automod: 'Auto-mod', honeypot: 'Honeypot', slowmode: 'Slowmode', lock: 'Locked', unlock: 'Unlocked' };

  async function loadModLogs() {
    const f = md.logFilters;
    try {
      const data = await api('api/mod/logs?' + new URLSearchParams({ q: f.q || '', type: f.type || '' }));
      md.logs = data.logs;
    } catch (err) {
      $('pn-ml-rows').innerHTML = `<tr><td colspan="4">${esc(err.message)}</td></tr>`;
      return;
    }
    $('pn-ml-rows').innerHTML = md.logs.length ? md.logs.map((l) => {
      const extra = l.extra || {};
      let what = '';
      if (l.type === 'message_edit') what = `<div class="pn-ml-before">${discordText(l.before)}</div><div class="pn-ml-after">${discordText(l.after)}</div>`;
      else if (l.type === 'join') what = `account ${extra.accountAgeDays} day${extra.accountAgeDays === 1 ? '' : 's'} old`;
      else if (l.type === 'automod') what = `${esc(extra.rule || '')}: ${esc(extra.detail || '')} → ${esc(extra.action || '')}${l.before ? `<div class="pn-ml-before">${discordText(l.before)}</div>` : ''}`;
      else if (l.type === 'purge') what = `${extra.count || 0} messages${l.before ? `<details><summary>show</summary><div class="pn-ml-before">${discordText(l.before)}</div></details>` : ''}`;
      else if (l.type === 'nick') what = `${esc(l.before || '—')} → ${esc(l.after || '—')}`;
      else what = (l.before ? `<div class="pn-ml-before">${discordText(l.before)}</div>` : '') + (l.after ? `<div>${discordText(l.after)}</div>` : '');
      return `<tr><td title="${esc(dateTime(l.at))}">${esc(new Date(l.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }))}</td>
        <td>${esc(LOG_TYPES[l.type] || l.type)}${l.channel ? `<div class="pn-hint">#${esc(l.channel)}</div>` : ''}</td>
        <td>${l.userId ? `<button type="button" class="pn-link-btn" data-member="${esc(l.userId)}">${esc(l.userName || l.userId)}</button>` : ''}${l.actor ? `<div class="pn-hint">by ${esc(l.actor)}</div>` : ''}</td>
        <td>${what}</td></tr>`;
    }).join('') : '<tr><td colspan="4" class="pn-hint">Nothing logged (yet). Logs start once moderation is on.</td></tr>';
  }
  let mlTimer = null;
  $('pn-ml-filters').addEventListener('input', () => {
    clearTimeout(mlTimer);
    mlTimer = setTimeout(() => {
      md.logFilters = { q: $('pn-ml-search').value.trim(), type: $('pn-ml-type').value };
      loadModLogs();
    }, 300);
  });
  $('pn-ml-type').innerHTML = '<option value="">Everything</option>' + Object.entries(LOG_TYPES).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');

  // Auto-mod, honeypots, setup: one settings object, three pages.

  async function loadModSetup() {
    try {
      md.setup = await api('api/mod/setup');
    } catch (err) {
      $('pn-ms-problems').hidden = false;
      $('pn-ms-problems').textContent = err.message;
      return;
    }
    renderModSetup();
    renderAutomod();
    renderHoneypots();
    for (const t of ['automod', 'honeypots', 'modsetup']) Dirty.reset(t);
  }

  const ACTION_OPTS = (cur, opts) => opts.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('');
  const RULE_ACTIONS = [['delete', 'Delete the message'], ['warn', 'Delete + warn'], ['timeout', 'Delete + timeout'], ['kick', 'Delete + kick'], ['ban', 'Delete + ban']];
  const AUTOMOD_RULES = [
    ['flood', 'Flood', 'Too many messages in a short time.', (r) => `<label>Messages<input type="number" data-r="count" min="2" max="50" value="${r.count}"></label><label>within seconds<input type="number" data-r="seconds" min="1" max="120" value="${r.seconds}"></label>`],
    ['spread', 'Same message everywhere', 'The same text posted in several channels: the typical spam bot (all copies are deleted).', (r) => `<label>Channels<input type="number" data-r="count" min="2" max="20" value="${r.count}"></label><label>within seconds<input type="number" data-r="seconds" min="5" max="3600" value="${r.seconds}"></label>`],
    ['invites', 'Invites to other servers', 'Invites to your own server are always fine.', (r) => `<label class="pn-wide">Also allowed invite codes <small>(comma separated)</small><input type="text" data-r="list" value="${esc(r.list.join(', '))}"></label>`],
    ['links', 'Links', 'Links to domains not on the list (subdomains count as their domain).', (r) => `<label class="pn-wide">Allowed domains <small>(comma separated)</small><textarea data-r="list" rows="2">${esc(r.list.join(', '))}</textarea></label>`],
    ['mentions', 'Mass mentions', 'Many members or roles mentioned in one message (@everyone counts as 5).', (r) => `<label>Mentions<input type="number" data-r="count" min="2" max="100" value="${r.count}"></label>`],
    ['words', 'Blocked words', 'Words or patterns (regular expressions; case doesn\'t matter), one per line.', (r) => `<label class="pn-wide">Words or patterns<textarea data-r="list" rows="3" spellcheck="false">${esc(r.list.join('\n'))}</textarea></label>`],
    ['caps', 'Capitals', 'Messages that are mostly capital letters.', (r) => `<label>Percent<input type="number" data-r="percent" min="30" max="100" value="${r.percent}"></label><label>in messages of letters<input type="number" data-r="count" min="5" max="500" value="${r.count}"></label>`],
  ];

  function ruleCard(key, title, desc, fields, r, actions) {
    return `<section class="np-card pn-am" data-rule="${key}">
      <div class="pn-tg-head"><h4>${esc(title)}</h4><label class="np-switch" title="On / off"><input type="checkbox" data-r="on" ${r.on ? 'checked' : ''}><span></span></label></div>
      <p class="pn-hint">${esc(desc)}</p>
      <div class="pn-am-fields">${fields(r)}
        <label>Then<select data-r="action">${ACTION_OPTS(r.action, actions)}</select></label>
        <label class="pn-am-min" ${r.action === 'timeout' ? '' : 'hidden'}>Timeout minutes<input type="number" data-r="minutes" min="1" max="40320" value="${r.minutes}"></label>
      </div></section>`;
  }

  function renderAutomod() {
    const a = md.setup.settings.automod;
    const g = md.setup.guild;
    $('pn-am-rules').innerHTML = AUTOMOD_RULES.map(([k, t, d, f]) => ruleCard(k, t, d, f, a[k], RULE_ACTIONS)).join('')
      + ruleCard('newAccount', 'New accounts', 'Accounts younger than this many days when they join the server (needs the Server Members Intent).',
        (r) => `<label>Days<input type="number" data-r="count" min="1" max="365" value="${r.count}"></label>`, a.newAccount, [['log', 'Only note it'], ['timeout', 'Timeout'], ['kick', 'Kick'], ['ban', 'Ban']]);
    $('pn-am-ignored-roles').innerHTML = roleBox('amroles', a.ignoredRoleIds, g.roles);
    $('pn-am-ignored-channels').innerHTML = chanBox('amchannels', a.ignoredChannelIds, g.channels);
  }
  $('pn-am-rules').addEventListener('change', (e) => {
    if (e.target.dataset.r !== 'action') return;
    e.target.closest('.pn-am').querySelector('.pn-am-min').hidden = e.target.value !== 'timeout';
  });

  function collectAutomod() {
    const a = { ignoredRoleIds: rolesOf($('pn-am-page'), 'amroles'), ignoredChannelIds: rolesOf($('pn-am-page'), 'amchannels') };
    document.querySelectorAll('#pn-am-rules [data-rule]').forEach((card) => {
      const old = md.setup.settings.automod[card.dataset.rule];
      const r = { ...old };
      card.querySelectorAll('[data-r]').forEach((i) => {
        const k = i.dataset.r;
        if (k === 'on') r.on = i.checked;
        else if (k === 'list') r.list = i.value.split(k === 'list' && i.tagName === 'TEXTAREA' && card.dataset.rule === 'words' ? /\n/ : /[,\n]/).map((x) => x.trim()).filter(Boolean);
        else if (k === 'action') r.action = i.value;
        else r[k] = +i.value || 0;
      });
      a[card.dataset.rule] = r;
    });
    return a;
  }

  function renderHoneypots() {
    const s = md.setup.settings;
    const g = md.setup.guild;
    $('pn-hp-list').innerHTML = s.honeypots.length ? s.honeypots.map((h, i) => `<section class="np-card pn-hp" data-hp="${i}">
      <div class="pn-tg-head"><label class="pn-field">Channel${chanSelect('data-h="channelId"', h.channelId, g.channels, 'Pick a channel')}</label>
        <button type="button" class="np-btn small" data-hp-warn ${h.channelId ? '' : 'disabled'}><i class="bi bi-pin-angle"></i> ${h.warningMessageId ? 'Update' : 'Post'} the warning</button>
        <button type="button" class="np-btn small danger" data-hp-del><i class="bi bi-trash"></i></button></div>
      <div class="pn-am-fields">
        <label>Anyone who writes here<select data-h="action">${ACTION_OPTS(h.action, [['softban', 'Softban (removed + messages deleted)'], ['ban', 'Ban'], ['kick', 'Kick'], ['timeout', 'Timeout'], ['delete', 'Only delete the message']])}</select></label>
        <label>Delete their messages of the last days<input type="number" data-h="deleteDays" min="0" max="7" value="${h.deleteDays}"></label>
        <label>Timeout minutes<input type="number" data-h="minutes" min="1" max="40320" value="${h.minutes}"></label>
      </div>
      <label class="pn-field">Warning <small class="pn-hint">posted and pinned in the channel, so real members know</small><textarea data-h="warning" rows="2">${esc(h.warning || '')}</textarea></label>
      <details class="pn-advanced"><summary>Roles it never hits (moderators and bots never count anyway)</summary>${roleBox('hp' + i, h.ignoredRoleIds, g.roles)}</details>
      <span class="np-form-msg" data-hp-msg></span>
    </section>`).join('') : '<p class="pn-hint">No honeypot channels yet.</p>';
  }

  function collectHoneypots() {
    return [...document.querySelectorAll('#pn-hp-list [data-hp]')].map((card) => {
      const old = md.setup.settings.honeypots[+card.dataset.hp] || {};
      const v = (k) => card.querySelector(`[data-h="${k}"]`).value;
      return { channelId: v('channelId'), action: v('action'), deleteDays: +v('deleteDays') || 0, minutes: +v('minutes') || 60, warning: v('warning'),
        warningMessageId: old.channelId === v('channelId') ? old.warningMessageId || '' : '', ignoredRoleIds: rolesOf(card, 'hp' + card.dataset.hp) };
    });
  }

  $('pn-hp-add').addEventListener('click', () => {
    md.setup.settings.honeypots = collectHoneypots();
    md.setup.settings.honeypots.push({ channelId: '', action: 'softban', deleteDays: 1, minutes: 60, warning: '⚠️ **Don\'t write in this channel.** It\'s a trap for spam bots: anyone who posts here is removed from the server automatically.', warningMessageId: '', ignoredRoleIds: [] });
    renderHoneypots();
  });
  $('pn-hp-create').addEventListener('click', async () => {
    const out = $('pn-hp-create-msg');
    if (Dirty.any()) { out.className = 'np-form-msg error'; out.textContent = 'Save or cancel your changes first.'; return; }
    try {
      await api('api/mod/honeypots/create', { name: $('pn-hp-name').value.trim() });
      out.className = 'np-form-msg ok';
      out.textContent = 'Made, saved and the warning is pinned. Drag the channel where spam bots look first (the top).';
      loadModSetup();
    } catch (err) {
      out.className = 'np-form-msg error';
      out.textContent = err.message;
    }
  });
  $('pn-hp-list').addEventListener('click', async (e) => {
    const card = e.target.closest('[data-hp]');
    if (!card) return;
    if (e.target.closest('[data-hp-del]')) {
      md.setup.settings.honeypots = collectHoneypots();
      md.setup.settings.honeypots.splice(+card.dataset.hp, 1);
      renderHoneypots();
    }
    if (e.target.closest('[data-hp-warn]')) {
      const out = card.querySelector('[data-hp-msg]');
      if (Dirty.any()) { out.className = 'np-form-msg error'; out.textContent = 'Save first.'; return; }
      try {
        await api('api/mod/honeypots/warning', { channelId: card.querySelector('[data-h="channelId"]').value });
        out.className = 'np-form-msg ok';
        out.textContent = 'Posted and pinned.';
        loadModSetup();
      } catch (err) {
        out.className = 'np-form-msg error';
        out.textContent = err.message;
      }
    }
  });

  function renderModSetup() {
    const d = md.setup;
    const s = d.settings;
    const g = d.guild;
    const f = $('pn-ms-form');
    const probs = d.problems || [];
    $('pn-ms-problems').hidden = !probs.length;
    $('pn-ms-problems').innerHTML = probs.map((p) => `<div>⚠️ ${esc(p)}</div>`).join('') + (probs.length && d.inviteUrl ? `<div><a href="${esc(d.inviteUrl)}" target="_blank" rel="noopener">Invite the bot again with all permissions</a></div>` : '');
    f.enabled.checked = !!s.enabled;
    f.dmMembers.checked = !!s.dmMembers;
    for (const k of ['warnDm', 'timeoutDm', 'kickDm', 'banDm']) f[k].value = s[k] || '';
    f.logRetentionDays.value = s.logRetentionDays;
    $('pn-ms-roles').innerHTML = roleBox('modroles', s.modRoleIds, g.roles);
    $('pn-ms-cases-ch').innerHTML = chanSelect('name="casesChannelId"', s.casesChannelId, g.channels, 'Nowhere');
    $('pn-ms-messages-ch').innerHTML = chanSelect('name="messagesChannelId"', s.messagesChannelId, g.channels, 'Nowhere');
    $('pn-ms-members-ch').innerHTML = chanSelect('name="membersChannelId"', s.membersChannelId, g.channels, 'Nowhere');
    renderEscalation();
  }

  function renderEscalation() {
    const list = md.setup.settings.escalation;
    $('pn-ms-esc').innerHTML = list.map((r, i) => `<div class="pn-ms-esc" data-esc="${i}">
      <input type="number" data-e="warnings" min="1" max="50" value="${r.warnings}"> warnings within <input type="number" data-e="days" min="1" max="3650" value="${r.days}"> days →
      <select data-e="action">${ACTION_OPTS(r.action, [['timeout', 'timeout'], ['kick', 'kick'], ['ban', 'ban']])}</select>
      <input type="number" data-e="minutes" min="1" max="40320" value="${r.minutes}" title="Timeout minutes"> min
      <button type="button" class="np-btn small" data-esc-del><i class="bi bi-x-lg"></i></button></div>`).join('') || '<p class="pn-hint">No steps: warnings stay warnings.</p>';
  }
  const collectEscalation = () => [...document.querySelectorAll('#pn-ms-esc [data-esc]')].map((row) => ({
    warnings: +row.querySelector('[data-e="warnings"]').value || 3, days: +row.querySelector('[data-e="days"]').value || 30,
    action: row.querySelector('[data-e="action"]').value, minutes: +row.querySelector('[data-e="minutes"]').value || 60,
  }));
  $('pn-ms-esc-add').addEventListener('click', () => {
    md.setup.settings.escalation = collectEscalation();
    md.setup.settings.escalation.push({ warnings: 3, days: 30, action: 'timeout', minutes: 60 });
    renderEscalation();
  });
  $('pn-ms-esc').addEventListener('click', (e) => {
    if (!e.target.closest('[data-esc-del]')) return;
    md.setup.settings.escalation = collectEscalation();
    md.setup.settings.escalation.splice(+e.target.closest('[data-esc]').dataset.esc, 1);
    renderEscalation();
  });

  /** The whole settings object from what the three pages show (each page saves all of it). */
  function modSettingsBody() {
    const f = $('pn-ms-form');
    const s = md.setup.settings;
    return {
      ...s,
      enabled: f.enabled.checked, dmMembers: f.dmMembers.checked, warnDm: f.warnDm.value, timeoutDm: f.timeoutDm.value, kickDm: f.kickDm.value, banDm: f.banDm.value,
      logRetentionDays: +f.logRetentionDays.value || 90, modRoleIds: rolesOf(f, 'modroles'),
      casesChannelId: f.casesChannelId.value, messagesChannelId: f.messagesChannelId.value, membersChannelId: f.membersChannelId.value,
      escalation: collectEscalation(), honeypots: collectHoneypots(), automod: collectAutomod(),
    };
  }
  const MOD_SAVES = [['automod', 'pn-am-save', 'pn-am-msg'], ['honeypots', 'pn-hp-save', 'pn-hp-msg'], ['modsetup', 'pn-ms-save', 'pn-ms-msg']];
  MOD_SAVES.forEach(([, btn, msg]) => $(btn).addEventListener('click', async () => {
    try {
      await api('api/mod/setup', modSettingsBody());
      formMsg(msg, 'Saved.', true);
      setTimeout(loadModSetup, 1500);
    } catch (err) {
      formMsg(msg, err.message, false);
    }
  }));
  $('pn-ms-form').addEventListener('submit', (e) => e.preventDefault());

  // ── Start ──────────────────────────────────────────────────────────────

  Dirty.track('settings', $('pn-settings'), { reload: loadSettings });
  // Pages that keep their state in script: the same floating Save/Cancel bar, their state compared as a whole.
  const tabPanel = (t) => document.querySelector(`.np-tab-panel[data-tab="${t}"]`);
  Dirty.track('points', tabPanel('points'), { saveButtons: [$('pn-po-save')], reload: () => { po.dirty = false; loadPoints(true); }, extra: () => po.settings });
  Dirty.track('rewardshops', tabPanel('rewardshops'), { saveButtons: [$('pn-ps-save')], reload: () => { po.dirty = false; loadPoints(true); }, extra: () => po.settings });
  Dirty.track('slots', tabPanel('slots'), { saveButtons: [$('pn-sm-save')], reload: () => { sm.dirty = false; loadSlots(true); }, extra: () => sm.settings });
  Dirty.track('npcs', tabPanel('npcs'), { saveButtons: [$('pn-nc-save')], reload: () => { nc.dirty = false; loadNpcs(true); }, extra: () => nc.settings });
  GM_SAVES.forEach(([b], i) => Dirty.track(GM_TABS[i], tabPanel(GM_TABS[i]), { saveButtons: [$(b)], reload: () => { gm.dirty = false; loadGames(); }, extra: () => gm.settings }));
  DG_SAVES.forEach(([b], i) => Dirty.track(DG_TABS[i], tabPanel(DG_TABS[i]), { saveButtons: [$(b)], reload: () => { dg.dirty = false; dg.settings = null; loadDungeons(); }, extra: () => dg.settings }));
  Dirty.track('rewards', tabPanel('rewards'), { saveButtons: [$('pn-rw-save')], reload: () => { rw.dirty = false; loadRewards(); }, extra: () => rw.settings });
  Dirty.track('owncommands', tabPanel('owncommands'), { saveButtons: [$('pn-own-save')], reload: () => { own.dirty = false; loadOwnCommands(); }, extra: () => own.list });
  Dirty.track('conduct', $('pn-coc-form'), { reload: loadConduct, extra: () => conduct.texts });
  Dirty.track('backups', $('pn-backup-settings'), { reload: () => { delete $('pn-backup-settings').dataset.filled; loadBackups(); },
    extra: () => [...exSet].sort() });
  Dirty.track('logs', $('pn-cleanup-save').closest('section'), { saveButtons: [$('pn-cleanup-save')], reload: loadCleanup });
  Dirty.track('borders', $('pn-borders-save').closest('section'), { saveButtons: [$('pn-borders-save')], reload: renderBorders });
  Dirty.track('wilds', $('pn-wilds-form'), { reload: loadWorld });
  Dirty.track('discord', $('pn-discord-form'), { reload: loadDiscord });
  Dirty.track('supporttags', tabPanel('tags'), { saveButtons: [$('pn-tg-save')], reload: loadTags });
  Dirty.track('supportsetup', tabPanel('supportsetup'), { saveButtons: [$('pn-ss2-save')], reload: loadSupportSetup });
  MOD_SAVES.forEach(([t, b]) => Dirty.track(t, tabPanel(t), { saveButtons: [$(b)], reload: loadModSetup }));
  Dirty.track('map', $('pn-map-form'), { reload: loadMap });
  Dirty.track('maintenance', $('pn-mt-form'), { reload: loadMaintenance, extra: () => [...mtStaff].sort() });
  Dirty.track('info', $('pn-info-form'), { reload: loadInfo, extra: () => (infoData ? [...infoData.settings.configs].sort() : []) });
  Dirty.track('perf', $('pn-perf-form'), { reload: loadTuning, extra: () => junk.slice() });
  Dirty.track('claimsettings', $('pn-cs-form'), { reload: loadClaimSettings });
  Dirty.track('tweaks', $('pn-tw-form'), { reload: loadTweaks });
  Dirty.track('felling', $('pn-tf-form'), { reload: loadTweaks });
  Dirty.track('chattweaks', $('pn-tc-form'), { reload: loadTweaks });
  Dirty.track('market', $('pn-mk-form'), { reload: loadMarket });
  Dirty.track('servershop', $('pn-ss-form'), { reload: loadMarket });
  Dirty.track('ssmax', $('pn-ss-max'), { reload: loadMarket });
  Dirty.track('pets', $('pn-pt-form'), { reload: loadPets });
  Dirty.track('petperks', $('pn-pk-form'), { reload: loadPets });
  Dirty.track('hub', $('pn-hb-form'), { reload: () => hbOpen && openHub(hbOpen) });
  Dirty.track('claim', $('pn-cl-form'), { reload: () => openClaim(clOpen && clOpen.id ? clData.claims.find((c) => c.id === clOpen.id) : null),
    extra: () => JSON.stringify(clMembers) });

  showApp();
  api('api/health').then((h) => { $('pn-version').textContent = h.version; }).catch(() => {});
})();
