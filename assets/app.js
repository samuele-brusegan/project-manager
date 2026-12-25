/* Project Hub */

document.head.insertAdjacentHTML('beforeend', '<link rel="icon" type="image/svg+xml" href="assets/favicon.svg">');

let projects = [], currentUser = null, registerMode = false, currentView = 'overview',
    computers = [], relayReports = [], githubPreviewUrl = '', csrfToken = '', relayLatestVersion = '';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));
const safeUrl = u => /^https?:\/\//i.test(String(u || '')) ? String(u) : '#';
const PRIORITY = {low:'Bassa', medium:'Media', high:'Alta'};

async function api(action, data) {
  const headers = {'Content-Type':'application/json'};
  if (csrfToken) headers['X-CSRF-Token'] = csrfToken;
  const r = await fetch('?api=' + encodeURIComponent(action), {
    method: data ? 'POST' : 'GET', headers,
    body: data ? JSON.stringify(data) : undefined
  });
  const x = await r.json();
  if (x.csrf && x.error) csrfToken = '';
  if (!r.ok || x.error) throw new Error(x.error || 'Richiesta non riuscita');
  if (x.csrf) csrfToken = x.csrf;
  return x;
}

function initials(n) {
  return (n || '').split(/\s+/).map(x => x[0]).join('').slice(0, 2).toUpperCase() || '–';
}

function notice(message, error = false) {
  let n = $('#notice');
  if (!n) { n = document.createElement('div'); n.id = 'notice'; n.setAttribute('role','status'); document.body.append(n); }
  n.textContent = message;
  n.className = error ? 'error show' : 'show';
  clearTimeout(notice.timer);
  notice.timer = setTimeout(() => n.className = '', 3500);
}

/* ---------- tempo ---------- */
function isoToday() {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}
function isoAfter(days) {
  const d = new Date(); d.setHours(12,0,0,0); d.setDate(d.getDate()+days);
  return [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
}
function parseDate(v) {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) v += 'T00:00:00Z';
  const d = new Date(String(v).replace(' ', 'T') + (String(v).includes('T') ? '' : 'Z'));
  return Number.isNaN(d.getTime()) ? null : d;
}
function relTime(v) {
  const d = parseDate(v); if (!d) return '—';
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000);
  if (s < 120) return 'ora';
  if (s < 3600) return Math.floor(s/60) + ' min fa';
  if (s < 86400) return Math.floor(s/3600) + ' h fa';
  const days = Math.floor(s/86400);
  if (days < 30) return days + ' g fa';
  return d.toLocaleDateString('it-IT', {day:'numeric', month:'short'});
}
function fmtDate(v) {
  const d = parseDate(v);
  return d ? d.toLocaleDateString('it-IT', {day:'numeric', month:'short', year:'numeric'}) : '—';
}
function daysSince(v) {
  const d = parseDate(v);
  return d ? Math.floor((Date.now() - d.getTime()) / 86400000) : null;
}


/* ---------- stati ---------- */
function stampFor(p) {
  const rot = 'stamp-rot-' + (p.id % 3 + 1);
  const lastCodeActivity = codeActivity(p);
  const age = lastCodeActivity ? Math.floor((Date.now() - lastCodeActivity) / 86400000) : null;
  if (p.status === 'completed') return `<span class="stamp g ${rot}">completato</span>`;
  if (p.status === 'paused') return `<span class="stamp n ${rot}">in pausa</span>`;
  if (age !== null && age >= 30) return `<span class="stamp a ${rot}">inattivo ${age} g</span>`;
  return `<span class="stamp b ${rot}">attivo</span>`;
}
function routeFor(p) {
  const origin = (p.locations || [])[0];
  const src = origin ? (origin.computer || 'macchina') : '—';
  let dst = p.provider || '—';
  try { if (p.repo_url) dst = new URL(p.repo_url).hostname; } catch(e) {}
  return `<span class="route"><b>${esc(src)}</b><span class="seg">→</span><b>${esc(dst)}</b></span>`;
}
function waybillNo(p) {
  return 'n. ' + String(p.id).padStart(4, '0');
}
function taskDue(t) {
  if (!t.due_date) return '';
  const today = isoToday();
  const label = t.due_date < today ? 'Scaduto'
    : t.due_date === today ? 'Oggi'
    : new Date(t.due_date + 'T12:00:00').toLocaleDateString('it-IT', {day:'numeric', month:'short'});
  return `<small class="task-due ${t.due_date < today && !+t.done ? 'overdue' : ''}">${esc(label)}</small>`;
}
function faviconMarkup(link) {
  let host = '';
  try { host = new URL(link.url).hostname; } catch(e) {}
  const direct = link.favicon_url || 'assets/favicon.svg';
  const fallback = host ? 'https://icons.duckduckgo.com/ip3/' + encodeURIComponent(host) + '.ico' : 'assets/favicon.svg';
  return `<img class="project-link-favicon" src="${esc(direct)}" data-fallback="${esc(fallback)}" alt="" loading="lazy" onerror="this.onerror=null;this.src=this.dataset.fallback">`;
}

/* ---------- sessione ---------- */
// Keep reloads local to this tab and account. Never persist form or editor contents.
const reloadKey = 'projectHub:reload:' + (document.body.dataset.authority || '') + location.pathname;
window.addEventListener('pagehide', () => {
  if (!currentUser) return;
  const saved = {user: currentUser.id, view: currentView};
  if ($('#adminPage.open')) saved.admin = true;
  else if ($('#accountPage.open')) saved.account = $('#accountPage').dataset.page || '0';
  else if ($('#docModal.open')) saved.docs = getDocumentLocation();
  else if ($('#detailModal.open')) saved.project = +$('#detailModal').dataset.projectId;
  else if ($('#listPage.open')) saved.list = $('#listPage').dataset.computer || 'attention';
  try { sessionStorage.setItem(reloadKey, JSON.stringify(saved)); } catch {}
});

function restoreWorkspace() {
  let saved;
  try {
    saved = JSON.parse(sessionStorage.getItem(reloadKey));
    sessionStorage.removeItem(reloadKey);
  } catch { return; }
  if (performance.getEntriesByType('navigation')[0]?.type !== 'reload' ||
      !saved || saved.user !== currentUser.id) return;
  if (saved.view !== currentView && [...document.querySelectorAll('.nav')].some(n => n.dataset.view === saved.view))
    activateView(saved.view);
  if (saved.admin && +currentUser.is_admin) openAdmin();
  else if (saved.account) openAccount(+saved.account);
  else if (saved.docs && projects.some(p => p.id === saved.docs.projectId)) {
    const {projectId, docId} = saved.docs;
    if (docId) openProjectDoc(docId, projectId);
    else openProjectDocs(projectId);
  } else if (saved.project) detail(saved.project);
  else if (saved.list === 'attention') showAttentionPage();
  else if (saved.list) showComputerProjects(+saved.list);
}

async function start() {
  try {
    const x = await api('session');
    csrfToken = x.csrf || '';
    if (x.user) { currentUser = x.user; showApp(); await load(); restoreWorkspace(); }
    else showLogin();
  } catch(e) {
    if (currentUser) return notice(e.message, true);
    showLogin();
    $('#authError').textContent = e.message + ' Ricarica la pagina per riprovare.';
    $('#authForm button[type=submit], #authForm .primary').disabled = true;
  }
}
function showLogin() {
  $('#loginScreen').hidden = false;
  $('#loginScreen').style.display = 'grid';
  document.body.classList.add('logged-out');
}
function showApp() {
  document.body.classList.remove('logged-out');
  $('#loginScreen').hidden = true;
  $('#loginScreen').style.display = 'none';
  const n = currentUser.name;
  $('#sideName').textContent = n;

  $('#sideAvatar').textContent = initials(n);
  $('#headerAvatar').textContent = initials(n);
}
async function load() {
  $('#projectGrid').innerHTML = '<div class="manifest"><div class="skel-row"></div><div class="skel-row"></div><div class="skel-row"></div></div>';
  projects = await api('list');
  try { computers = await api('computers'); } catch(e) { computers = []; }
  try { relayReports = await api('agent-state'); } catch(e) { relayReports = []; }
  setRelayGrants(relayReports);
  try { relayLatestVersion = (await api('agent-version')).version || ''; } catch(e) { relayLatestVersion = ''; }
  render();
  refreshNotifications();
  startLocalRelay();
}

/* ---------- relay locale dell'agent ---------- */
let relayGrants = [], relayRefreshAt = 0, activeRelayGrant = null;
function setRelayGrants(rows) {
  relayRefreshAt = Date.now() + 300000;
  relayGrants = rows.filter(r => r.kind === 'heartbeat' && /^[a-f0-9]{64}$/.test(r.data?.relay_key))
    .map(r => ({id:+r.computer_id, key:r.data.relay_key, port:+r.data.relay_port}))
    .filter(g => Number.isInteger(g.port) && g.port > 0 && g.port <= 65535);
  for (const row of rows) if (row.kind === 'heartbeat' && row.data) delete row.data.relay_key;
}
async function relayProof(grant, method, path) {
  const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2,'0')).join('');
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const stamp = Math.floor(Date.now()/1000);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(grant.key),
    {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const message = [location.origin, method, path, stamp, nonce].join('\n');
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [stamp,nonce,hex(new Uint8Array(mac))].join(':');
}
let relayStarted = false, relayBusy = false, relayOnline = false, relayTimer = 0,
    relayFingerprint = '', relayEndpoint = '', relayUpdateToken = '', activeRelayComputerId = 0, remoteRelayVersion = '',
    relayUpdateBusy = false;

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalValue(value[key])]));
  }
  return value ?? null;
}
function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}
function normRepoPath(path) {
  return String(path || '').replace(/\/+$/, '');
}
function relayRowKey(row) {
  return [+row.computer_id, row.kind, normRepoPath(row.path)].join('|');
}
function inferComputerId(path) {
  const wanted = normRepoPath(path);
  for (const p of projects) {
    const location = (p.locations || []).find(l => normRepoPath(l.folder) === wanted);
    if (location) return +location.computer_id || 0;
  }
  return 0;
}
function relayPayloadComputerId(payload) {
  const relayInfo = payload.relay || payload.agent || {};
  const direct = +(relayInfo.computer_id || 0);
  if (direct) return direct;
  const name = String(relayInfo.name || '').toLocaleLowerCase();
  return +(computers.find(c => String(c.name || '').toLocaleLowerCase() === name)?.id || 0);
}
function buildRelayRows(payload) {
  const relayComputerId = relayPayloadComputerId(payload);
  const now = new Date().toISOString();
  return (payload.reports || []).flatMap(report => {
    const isHeartbeat = report.kind === 'heartbeat';
    if (!isHeartbeat && (!['git-status', 'git-log'].includes(report.kind) || !report.path)) return [];
    const computerId = relayComputerId || (report.path ? inferComputerId(report.path) : 0);
    if (!computerId) return [];
    return [{
      computer_id: computerId,
      kind: report.kind,
      path: report.path ? String(report.path) : null,
      data: report.data || {},
      observed_at: report.observed_at || now,
      received_at: report.observed_at || now,
      local_relay: true
    }];
  });
}
function relayRowsFingerprint(rows) {
  return rows.map(row => canonicalJson([row.computer_id, row.kind, normRepoPath(row.path), row.data]))
    .sort().join('\n');
}
function mergeRelayRows(rows, relayComputerId) {
  const keys = new Set(rows.map(relayRowKey));
  const computerIds = new Set(rows.map(row => +row.computer_id));
  if (relayComputerId) computerIds.add(relayComputerId);
  const before = relayReports.length;
  relayReports = relayReports.filter(row => !computerIds.has(+row.computer_id) || keys.has(relayRowKey(row)));
  let changed = relayReports.length !== before;
  for (const row of rows) {
    const key = relayRowKey(row);
    const index = relayReports.findIndex(existing => relayRowKey(existing) === key);
    if (index >= 0) {
      const current = relayReports[index];
      if (!current.local_relay || canonicalJson(current.data) !== canonicalJson(row.data)) changed = true;
      relayReports[index] = {...current, ...row};
    } else {
      relayReports.push(row);
      changed = true;
    }
  }
  return changed;
}
function renderLocalRelayUpdate() {
  render();
  const detailId = +($('#detailModal').dataset.projectId || 0);
  if ($('#detailModal').classList.contains('open') && detailId && !$('#detail .history-panel') && !$('#detail input:focus') && ![...document.querySelectorAll('#detail input:not([type=checkbox])')].some(el=>el.value)) detail(detailId);
}
function applyLocalRelay(payload) {
  const relayComputerId = relayPayloadComputerId(payload);
  const rows = buildRelayRows(payload);
  const fingerprint = relayRowsFingerprint(rows);
  const changed = mergeRelayRows(rows, relayComputerId);
  if (changed || fingerprint !== relayFingerprint) renderLocalRelayUpdate();
  relayFingerprint = fingerprint;
}
async function fetchRelayJson(url, grant, timeoutMs = 2000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {headers:{'X-Project-Hub-Proof':await relayProof(grant,'GET','/reports')},
      redirect:'error', credentials:'omit', cache:'no-store', signal:controller.signal, mode:'cors', targetAddressSpace:'loopback'});
    if (!response.ok) throw new Error('relay non disponibile');
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}
async function pollLocalRelay() {
  if (relayBusy) return;
  relayBusy = true;
  let payload = null;
  if (Date.now() >= relayRefreshAt) {
    try { setRelayGrants(await api('agent-state')); }
    catch { setRelayGrants([]); relayRefreshAt = Date.now() + 30000; }
  }
  activeRelayGrant = null;
  relayUpdateToken = '';
  for (const grant of relayGrants) {
    const endpoint = 'http://127.0.0.1:' + grant.port + '/reports';
    try {
      const candidate = await fetchRelayJson(endpoint, grant);
      const info = candidate.relay || candidate.agent || {};
      if (candidate?.ok && Array.isArray(candidate.reports) && (!+info.computer_id || +info.computer_id === grant.id)) {
        info.computer_id = grant.id;
        candidate.relay = info;
        activeRelayGrant = grant;
        payload = candidate;
        relayEndpoint = endpoint.slice(0, -'/reports'.length);
        relayUpdateToken = String(candidate.update_token || '');
        activeRelayComputerId = relayPayloadComputerId(candidate);
        remoteRelayVersion = String(info.version || '');
        break;
      }
    } catch(e) {}
  }
  relayBusy = false;
  relayOnline = !!payload;
  if (!payload) remoteRelayVersion = '';
  if (payload) $('#relayAccess')?.remove();
  if (!payload && alwaysLive() && relayGrants.length && await loopbackPermissionState() === 'prompt') showRelayAccessControl();
  if (payload?.generated_at) applyLocalRelay(payload);
  clearTimeout(relayTimer);
  relayTimer = setTimeout(pollLocalRelay, relayOnline ? 2500 : 10000);
}
async function loopbackPermissionState() {
  if (!navigator.permissions?.query) return 'unknown';
  try {
    const status = await navigator.permissions.query({name:'loopback-network'});
    if (!status.onchange) {
      status.onchange = () => {
        if (status.state === 'granted') {
          $('#relayAccess')?.remove();
          pollLocalRelay();
        }
      };
    }
    return status.state;
  } catch(e) {
    return 'unknown';
  }
}
function showRelayAccessControl() {
  if ($('#relayAccess')) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'relayAccess';
  button.className = 'relay-access';
  button.innerHTML = '<strong>Attiva aggiornamento live</strong><span>Consenti al browser di leggere il relay Git locale di questa macchina.</span>';
  button.onclick = async () => {
    button.classList.add('busy');
    await pollLocalRelay();
    button.classList.remove('busy');
    if (relayOnline) box.remove();
    else {
      const state = await loopbackPermissionState();
      button.querySelector('span').textContent = state === 'denied'
        ? 'Accesso locale negato: riattivalo dalle impostazioni del sito del browser.'
        : 'Relay non raggiungibile: verifica che il relay sia installato e attivo su questa macchina.';
    }
  };
  const box = document.createElement('div');
  box.className = 'relay-access';
  button.className = 'live-start';
  button.removeAttribute('id');
  box.id = 'relayAccess';
  box.append(button);
  box.insertAdjacentHTML('beforeend', livePreference());
  document.body.append(box);
}
async function startLocalRelay() {
  if (relayStarted) return;
  relayStarted = true;
  const permission = await loopbackPermissionState();
  if (alwaysLive() && permission !== 'denied') return pollLocalRelay();
  if (permission === 'prompt' && relayGrants.length) {
    showRelayAccessControl();
    return;
  }
  if (permission === 'denied' || permission === 'prompt') { relayStarted = false; return; }
  pollLocalRelay();
}

/* ---------- project ordering ---------- */
let sortKey = 'stamp', sortDir = -1;
function sortList(list) {
  const times = sortKey === 'stamp' ? new Map(list.map(p => [p.id,codeActivity(p)])) : null;
  const val = p => sortKey === 'name' ? (p.name||'').toLowerCase()
    : sortKey === 'colli' ? (p.tasks||[]).filter(t=>!+t.done).length
    : times.get(p.id);
  return [...list].sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * sortDir);
}


let mapMachine = 0, mapQuery = '', mapChanges = false;
function renderMap() {
  const host = $('#projectGrid');
  const nodes = new Map(computers.map(c => [+c.id, c.name]));
  for (const p of projects) {
    for (const l of p.locations || []) if (l.computer_id) nodes.set(+l.computer_id, l.computer || 'Computer');
  }
  if (mapMachine && !nodes.has(mapMachine)) mapMachine = 0;
  const available = [...nodes].sort((a,b) => a[1].localeCompare(b[1]));
  const right = available.filter(([id]) => !mapMachine || id === mapMachine);
  const left = projects.filter(p => p.name.toLowerCase().includes(mapQuery.toLowerCase()) && (!mapChanges || (p.locations||[]).some(l => {
    const d = locationGitData(l);
    return (!mapMachine || +l.computer_id === mapMachine) && (d.dirty || +d.unpushed || +d.behind || +d.ahead);
  }))).map(p => ({...p, edges:[...new Set((p.locations || []).map(l => +l.computer_id))].filter(id => nodes.has(id) && (!mapMachine || id === mapMachine))})).filter(p => !mapMachine || p.edges.length);
  const graphNodes = [
    ...left.map(p => ({key:'project-' + p.id, id:p.id, name:p.name, type:'project', dirty:(p.locations||[]).some(l=>locationGitData(l).dirty)})),
    ...right.map(([id,name]) => ({key:'machine-' + id, id, name, type:'machine'}))
  ];
  const graphLinks = left.flatMap(p => p.edges.map(id => ['project-' + p.id, 'machine-' + id]));
  host.innerHTML = `<div class="map-intro"><input id="mapQuery" type="search" aria-label="Cerca progetto" placeholder="Cerca progetto" value="${esc(mapQuery)}"><button class="secondary" aria-pressed="${mapChanges}" onclick="mapChanges=!mapChanges;renderMap()">Da allineare</button><label>Macchina <select id="mapMachine"><option value="0">Tutte le macchine</option>${available.map(([id,name]) => `<option value="${id}" ${id === mapMachine ? 'selected' : ''}>${esc(name)}</option>`).join('')}</select></label><button type="button" class="secondary" onclick="addComputer()">${hubIcon('plus')} Registra computer</button></div>
    <div class="map-legend"><span>${hubIcon('folder')} Progetti · ${left.length}</span><span>${hubIcon('machine')} Macchine · ${right.length}</span><span>${graphLinks.length} collegamenti</span><span class="machine-change">● Modifiche locali</span></div>
    ${graphNodes.length ? `<div class="force-map">
      <div id="graphViewport" class="graph-viewport" role="group" aria-label="Grafo dei progetti e delle macchine"></div>
      <div class="graph-controls" role="group" aria-label="Zoom e posizione">
        <button type="button" data-graph-action="out" aria-label="Riduci zoom" title="Riduci zoom">−</button>
        <button type="button" data-graph-action="fit">Centra</button>
        <button type="button" data-graph-action="in" aria-label="Aumenta zoom" title="Aumenta zoom">+</button>
      </div>
    </div>` : '<p class="hub-empty">Associa un percorso a un progetto per costruire la mappa.</p>'}
    <details class="map-list" ${mapMachine ? 'open' : ''}><summary>Percorsi e gestione computer</summary><div id="mapComputers"></div></details>`;
  $('#mapQuery').oninput = e => {
    mapQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderMap();
    $('#mapQuery').focus();
    $('#mapQuery').setSelectionRange(pos,pos);
  };
  $('#mapMachine').onchange = e => selectMachine(+e.target.value);
  if (graphNodes.length) {
    mountForceGraph($('#graphViewport'), graphNodes, graphLinks, node => {
      if (node.type === 'project') detail(node.id);
      else selectMachine(node.id === mapMachine ? 0 : node.id);
    });
  }
  renderComputers($('#mapComputers'), mapMachine);
  if (mapMachine && !computers.some(c => +c.id === mapMachine)) {
    $('#mapComputers').innerHTML = left.map(p => `<div class="resume-row"><button onclick="detail(${p.id})">${esc(p.name)}</button><span class="mono">${p.locations.filter(l => +l.computer_id === mapMachine).map(l => esc(l.folder)).join('<br>')}</span></div>`).join('');
  }
}
function selectMachine(id) {
  mapMachine = id;
  renderMap();
  $('#mapMachine').focus();
}
function heartbeatFor(computerId) {
  return relayReports.find(row => +row.computer_id === +computerId && row.kind === 'heartbeat');
}
function relayVersionFor(computerId) {
  if (relayOnline && +activeRelayComputerId === +computerId && remoteRelayVersion) return remoteRelayVersion;
  return String(heartbeatFor(computerId)?.data?.version || '');
}
function versionNewer(latest, current) {
  const parse = value => String(value || '').split(/[^0-9]+/).filter(Boolean).map(Number);
  const a = parse(latest), b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return diff > 0;
  }
  return false;
}
function relayUpdateAvailable(computerId) {
  const computer = computers.find(c => +c.id === +computerId);
  if (!computer || (!+computer.has_relay && !heartbeatFor(computerId))) return false;
  const current = relayVersionFor(computerId);
  return !!(relayLatestVersion && (!current || versionNewer(relayLatestVersion, current)));
}
function canLiveUpdateComputer(computerId) {
  return !!(relayOnline && relayEndpoint && relayUpdateToken && +activeRelayComputerId === +computerId);
}
function updateReportFor(computerId) {
  let best = null;
  for (const row of relayReports) {
    if (+row.computer_id !== +computerId || row.kind !== 'update') continue;
    if (!best || String(row.observed_at || row.received_at) > String(best.observed_at || best.received_at)) best = row;
  }
  return best;
}
function updatePipeline(c) {
  // Pipeline del comando remoto: richiesto → ricevuto dal relay (picked_at) → esito riportato.
  const requested = +c.update_requested_at || 0;
  if (!requested) return null;
  const picked = +c.update_picked_at || 0;
  const report = updateReportFor(c.id);
  const stamp = report ? (parseDate(report.observed_at || report.received_at)?.getTime() || 0) / 1000 : 0;
  const when = v => relTime(new Date(v * 1000).toISOString());
  if (report && stamp >= requested - 5) {
    const status = report.data?.status || '';
    const error = String(report.data?.error || '');
    if (status === 'applied') return {cls:'machine-ok', text:'Aggiornamento applicato · v' + (report.data?.version_after || report.data?.version || '?') + ' · ' + when(stamp)};
    if (status === 'unchanged') return {cls:'machine-ok', text:'Relay già aggiornato · ' + when(stamp)};
    if (status === 'failed') return {cls:'machine-error', text:'Aggiornamento fallito' + (error ? ': ' + error : '') + ' · ' + when(stamp)};
    if (status === 'received') return {cls:'machine-change', text:'Comando ricevuto dal relay · aggiornamento in corso…'};
  }
  if (picked) {
    // I relay precedenti alla 0.11 non riportano l'esito: se l'heartbeat successivo
    // alla consegna mostra già la versione più recente, l'aggiornamento è converso.
    const hb = heartbeatFor(c.id);
    const hbTime = hb ? (parseDate(hb.observed_at || hb.received_at)?.getTime() || 0) / 1000 : 0;
    const hbVersion = String(hb?.data?.version || '');
    if (hbTime >= picked - 5 && hbVersion && relayLatestVersion && !versionNewer(relayLatestVersion, hbVersion)) {
      return {cls:'machine-ok', text:'Aggiornamento applicato · v' + hbVersion + ' · ' + when(hbTime)};
    }
    return {cls:'machine-change', text:'Comando ricevuto dal relay · in attesa di esito…'};
  }
  return {cls:'machine-change', text:'Comando in attesa di consegna al relay…'};
}
function relayTag(c, inUse) {
  if (c.last_seen_at) {
    const seen = new Date(String(c.last_seen_at).replace(' ', 'T') + 'Z').getTime();
    const fresh = Number.isFinite(seen) && Date.now() - seen < 86400000;
    const version = relayVersionFor(c.id);
    return {stale: !fresh, text: 'relay' + (version ? ' v' + version : '') + ' · ' + relTime(c.last_seen_at)};
  }
  if (+c.has_relay) return {stale: true, text: 'relay in attesa'};
  return {stale: !inUse, text: inUse ? 'in uso' : 'libero'};
}
function renderComputers(host, selected = 0) {
  const visible = computers.filter(c => !selected || +c.id === selected);
  const moorings = c => projects.flatMap(p => (p.locations || [])
    .filter(l => +l.computer_id === +c.id).map(l => ({p, l})));
  host.innerHTML = `<div class="computer-toolbar"><span>${visible.length} macchine · ${visible.filter(c => canLiveUpdateComputer(c.id)).length} live</span><button type="button" class="secondary" onclick="addComputer()">Registra computer</button></div>` +
    (visible.length
      ? '<div class="computers-grid">' + visible.map(c => {
          const m = moorings(c);
          const ag = relayTag(c, m.length);
          const updateAvailable = relayUpdateAvailable(c.id);
          const liveUpdate = canLiveUpdateComputer(c.id);
          const ups = updatePipeline(c);
          return `<article class="computer-card" data-machine="${c.id}"><div class="relay-name">${hubIcon('machine')}<h3>${esc(c.name)}</h3>${liveUpdate?'<strong class="machine-ok">Live</strong>':''}</div><span class="port-tag${ag.stale ? ' stale' : ''}">${esc(ag.text)}</span>
            <p class="relay-total">${m.length} percorsi · ${m.filter(({l})=>locationGitData(l).dirty).length} con modifiche</p>
            ${ups ? `<p class="update-state ${ups.cls}">${esc(ups.text)}</p>` : ''}
            ${updateAvailable ? `<span class="relay-update-badge">v${esc(relayLatestVersion)} disponibile${liveUpdate ? ' · aggiornamento diretto' : ''}</span>` : ''}
            ${m.length ? '<ul class="port-ormeggi">' + m.slice(0, 4).map(({p, l}) => `<li><button type="button" class="port-link" onclick="detail(${p.id})">${esc(p.name)}</button><span class="mono">${esc(l.folder)}</span></li>`).join('') + '</ul>' + (m.length > 4 ? `<button type="button" class="text-button" onclick="showComputerProjects(${c.id})">Mostra tutti i ${m.length} progetti →</button>` : '')
                       : '<p>Nessun progetto associato.</p>'}
            <div class="port-actions"><button type="button" class="secondary" onclick="moorToPort(${c.id})">Associa progetto</button>${updateAvailable ? `<button type="button" class="primary" onclick="updateRelay(${c.id})" title="Aggiorna relay su ${esc(c.name)}">${hubIcon('refresh')} Aggiorna</button>` : ''}<button type="button" class="secondary" onclick="installRelay(${c.id})">Copia installazione</button><button type="button" class="port-remove" aria-label="Rimuovi ${esc(c.name)}" onclick="removeComputer(${c.id})">×</button></div>
          </article>`;
        }).join('') + '</div>'
      : '<div class="empty"><svg class="empty-mark" viewBox="0 0 48 48"><rect x="6" y="14" width="36" height="20" rx="2"/><path d="M14 40h20M24 34v6"/></svg><h3>Nessun computer registrato</h3><p>Una macchina è un PC o server dove vivono i tuoi progetti. Registrala, poi associ i percorsi locali.</p><button type="button" class="primary" onclick="addComputer()">＋ Registra la prima macchina</button></div>');
}
function renderAiAgents(host) {
  host.innerHTML = `<div class="ai-agents-intro"><p>Il kit per agenti AI installa su una macchina la CLI <code>hub</code>, il server MCP <code>hub-mcp</code> e la skill <code>project-hub</code>, così agenti come Devin, Claude Code, Cursor e Windsurf possono leggere progetti, task e documenti della hub — e crearne di nuovi — usando il token del computer selezionato.</p><p class="sub">Scegli la macchina, copia il comando e incollalo nel suo terminale (richiede <code>curl</code> e <code>python3</code>). Il comando è monouso: contiene un token già pronto, non condividerlo.</p></div>` +
    (computers.length
      ? '<div class="computers-grid">' + computers.map(c => `<article class="computer-card"><div class="relay-name">${hubIcon('machine')}<h3>${esc(c.name)}</h3></div><p class="relay-total">${+(c.paths || 0)} percorsi associati</p><div class="port-actions"><button type="button" class="primary" onclick="installKit(${c.id})" title="Installa CLI + MCP perché gli agenti AI possano usare la hub">Collega agenti AI</button></div></article>`).join('') + '</div>'
      : '<div class="empty"><h3>Nessun computer registrato</h3><p>Registra prima una macchina dalla vista Relays, poi torna qui per collegare i suoi agenti AI.</p></div>');
}
/* ---------- porte: associazioni macchina → progetto → porta ---------- */
function renderPorts(host) {
  const groups = new Map();
  for (const p of projects) {
    for (const l of p.locations || []) {
      if (!+l.port) continue;
      const cid = +l.computer_id || 0;
      const key = cid ? 'c' + cid : 'n' + (l.computer || '');
      if (!groups.has(key)) groups.set(key, {
        id: cid,
        name: (cid && computers.find(c => +c.id === cid)?.name) || l.computer || 'Computer',
        entries: []
      });
      groups.get(key).entries.push({p, l});
    }
  }
  const machines = [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  let total = 0;
  for (const g of machines) {
    g.entries.sort((a, b) => (+a.l.port || 65536) - (+b.l.port || 65536) || a.p.name.localeCompare(b.p.name));
    const seen = {};
    for (const e of g.entries) if (+e.l.port) seen[e.l.port] = (seen[e.l.port] || 0) + 1;
    g.entries.forEach(e => { e.dup = +e.l.port && seen[e.l.port] > 1; });
    total += g.entries.length;
  }
  host.innerHTML = `<div class="ports-intro"><p class="sub">${total} porte di sviluppo associate.</p></div>` +
    (machines.length
      ? machines.map(g => `<section class="ports-machine">
          <div class="ports-machine-head">${hubIcon('machine')}<h2>${esc(g.name)}</h2><span>${g.entries.length} porte</span></div>
          <ul class="ports-list">${g.entries.map(({p, l, dup}) => `<li class="ports-row${dup ? ' dup' : ''}">
            <span class="port-number"${dup ? ` title="Porta :${+l.port} usata più volte su questa macchina"` : ''}>:${+l.port}</span>
            <button type="button" class="port-link" onclick="detail(${p.id})">${esc(p.name)}</button>
            <span class="mono ports-path" title="${esc(l.folder)}">${esc(l.folder)}</span>
          </li>`).join('')}</ul>
        </section>`).join('')
      : '<div class="empty"><h3>Nessuna porta associata</h3><p>Assegna una porta di sviluppo a un percorso locale per vederla qui.</p></div>');
}

async function moorToPort(cid) {
  const writable = projects.filter(p => ['owner','editor'].includes(p.member_role));
  if (!writable.length) return notice('Nessun progetto su cui hai diritto di scrittura', true);
  const v = await uiPrompt({title:'Associa un progetto', message:'Associa una cartella locale di questa macchina a un progetto.', fields:[
    {name:'project', label:'Progetto', type:'select', options:writable.map(p => [p.id, p.name])},
    {name:'folder', label:'Percorso cartella', placeholder:'/percorso/della/repo', required:true}]});
  if (!v) return;
  try { await api('location', {project_id: +v.project, computer_id: cid, folder: v.folder.trim()}); await load(); notice('Progetto associato'); }
  catch(e) { notice(e.message, true); }
}

/* ---------- dettaglio progetto ---------- */
function projectLinkRows(p) {
  const canEdit = ['owner','editor'].includes(p.member_role);
  return (p.links || []).map(l =>
    `<div class="project-link-row"><a class="project-link" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${faviconMarkup(l)}<span><b>${esc(l.label || l.url)}</b><small>${esc(l.url)}</small></span></a>${canEdit ? `<button type="button" class="remove-project-link" aria-label="Rimuovi link" onclick="removeProjectLink(${l.id},${p.id})">×</button>` : ''}</div>`).join('');
}
function taskRow(t, pid) {
  const canEdit = ['owner','editor'].includes(projects.find(p => p.id === pid)?.member_role);
  return `<div class="task-row"><label class="detail-task ${+t.done ? 'is-done' : ''}"><input type="checkbox" ${+t.done ? 'checked' : ''} ${canEdit ? '' : 'disabled'} onchange="toggleTask(${t.id},${pid},this.checked)"><span>${esc(t.title)}<small class="task-priority ${esc(t.priority||'medium')}">${PRIORITY[t.priority]||'Media'}</small>${taskDue(t)}</span></label>
  ${canEdit ? `<span class="task-actions"><button type="button" aria-label="Modifica task" onclick="editTask(${t.id},${pid})">✎</button><button type="button" aria-label="Elimina task" onclick="deleteTask(${t.id},${pid})">×</button></span>` : ''}</div>`;
}
function relayReportFor(l, kind) {
  const norm = p => String(p || '').replace(/\/+$/, '');
  return relayReports.find(x => +x.computer_id === +l.computer_id && x.kind === (kind || 'git-status') && norm(x.path) === norm(l.folder));
}
function locationGitData(l) {
  const d = relayReportFor(l, 'git-status')?.data;
  return d && !d.missing && !d.error ? d : {};
}
function repoLocationCompare(a, b) {
  const da = locationGitData(a), db = locationGitData(b);
  const branchA = da.branch ? String(da.branch).toLocaleLowerCase() : '\uffff';
  const branchB = db.branch ? String(db.branch).toLocaleLowerCase() : '\uffff';
  if (branchA !== branchB) return branchA.localeCompare(branchB);
  const unpushedA = +(da.unpushed ?? da.ahead) || 0, unpushedB = +(db.unpushed ?? db.ahead) || 0;
  if (unpushedA !== unpushedB) return unpushedB - unpushedA;
  const behindA = +da.behind || 0, behindB = +db.behind || 0;
  if (behindA !== behindB) return behindB - behindA;
  const stagedA = +da.staged || 0, stagedB = +db.staged || 0;
  if (stagedA !== stagedB) return stagedB - stagedA;
  const changesA = (+da.unstaged || 0) + (+da.untracked || 0);
  const changesB = (+db.unstaged || 0) + (+db.untracked || 0);
  if (changesA !== changesB) return changesB - changesA;
  const linesA = (+da.additions || 0) + (+da.deletions || 0);
  const linesB = (+db.additions || 0) + (+db.deletions || 0);
  if (linesA !== linesB) return linesB - linesA;
  return String(a.folder || '').localeCompare(String(b.folder || ''));
}
function repoCard(l, pid, canEdit, summary = false) {
  const report = relayReportFor(l, 'git-status');
  const d = report?.data;
  const computer = computers.find(c => +c.id === +l.computer_id);
  const seen = report?.observed_at || report?.received_at;
  const branch = d?.branch && !d.error && !d.missing
    ? `<span class="machine-branch">${hubIcon('branch')}${esc(d.branch)}</span>` : '';
  let status, commit = '';
  if (!d || d.missing || d.error) {
    const message = d?.missing ? 'Repository non trovato' : d?.error ? 'Errore Git'
      : +computer?.has_relay ? 'In attesa di dati' : 'Nessun dato Git';
    status = `<span class="${d ? 'machine-error' : ''}" title="${esc(d?.error || '')}">${message}</span>`;
  } else {
    const ahead = +(d.unpushed ?? d.ahead) || 0, behind = +d.behind || 0;
    const sync = [ahead && `↑ ${ahead} da inviare`, behind && `↓ ${behind} da ricevere`].filter(Boolean);
    const files = [[d.staged,'in staging'],[d.unstaged,'modificati'],[d.untracked,'nuovi']]
      .filter(([count]) => +count > 0).map(([count,label]) => `${+count} ${label}`).join(' · ');
    const changed = files || d.dirty || +d.additions || +d.deletions;
    status = sync.length ? `<span class="machine-change">${sync.join(' · ')}</span>`
      : d.upstream ? '<span class="machine-ok">Allineato</span>' : '<span>Senza upstream</span>';
    if (changed) {
      status += `<span class="machine-change" title="${esc(files)}">${summary ? 'Modifiche locali' : files || 'Modifiche locali'}</span>`;
      if (+d.additions || +d.deletions) status += `<span class="machine-lines" title="Righe aggiunte e rimosse"><b class="machine-ok">+${+d.additions || 0}</b> <b class="machine-error">−${+d.deletions || 0}</b></span>`;
    } else if (d.dirty === false) status += '<span>Pulito</span>';
    if (d.last_commit || d.last_hash) commit = `<div class="machine-commit"><code>${esc(d.last_hash)}</code> ${esc(d.last_commit)}${d.commit_date ? ' · ' + esc(fmtDate(d.commit_date)) : ''}</div>`;
  }
  const actions = canEdit ? `<span class="repo-card-actions">
    <button type="button" aria-label="Modifica percorso" title="Modifica percorso" onclick="editLocation(${l.id},${pid})">${hubIcon('edit')}</button>
    <button type="button" aria-label="Rimuovi percorso" title="Rimuovi percorso" onclick="removeLocation(${l.id},${pid})">×</button></span>` : '';
  const port = +l.port ? `<span class="machine-port" title="Porta di sviluppo">:${+l.port}</span>` : '';
  return `<div class="machine-repo" title="${esc(l.folder)}">
    <div class="machine-heading">${hubIcon('machine')}<strong>${esc(l.computer || computer?.name || 'Computer')}</strong>${branch}${port}${actions}</div>
    ${summary ? '' : `<div class="machine-path mono">${esc(l.folder)}</div>`}
    <div class="machine-status">${status}</div>
    ${summary ? '' : commit}
    ${seen ? `<small>Visto ${esc(relTime(seen))}</small>` : ''}
  </div>`;
}
function detail(id) {
  $('#listPage').classList.remove('open');
  $('#accountPage').classList.remove('open');
  const p = projects.find(x => x.id === id);
  if (!p) return;
  const tasks = p.tasks || [], locations = (p.locations || []).slice().sort(repoLocationCompare);
  const gitStates = locations.map(l => relayReportFor(l, 'git-status')).filter(r => r && r.data);
  const diverged = !!repoDivergence(p);
  const canEdit = ['owner','editor'].includes(p.member_role);
  const reveal = (label, inner) => canEdit
    ? `<button type="button" class="add-reveal" onclick="this.hidden=true;this.nextElementSibling.hidden=false;this.nextElementSibling.querySelector('input,select')?.focus()">${label}</button><div class="add-line" hidden>${inner}</div>`
    : '';
  $('#detail').innerHTML = `
    <div class="detail-head"><div><h1>${esc(p.name)}</h1></div>${canEdit ? `<div class="detail-actions">${p.member_role === 'owner' ? `<button type="button" class="secondary" onclick="shareProject(${p.id})">Condividi</button>` : ''}<button type="button" class="secondary" onclick="editProject(${p.id})">Modifica progetto</button>${p.member_role === 'owner' ? `<button type="button" class="danger" onclick="deleteProject(${p.id})">Elimina</button>` : ''}</div>` : ''}</div>
    <div class="detail-route">${stampFor(p)}${activityLine(p)}<span class="detail-role">${({owner:'Proprietario',editor:'Editor',viewer:'Visualizzatore'})[p.member_role] || ''}</span></div>
    ${p.description ? `<p class="detail-desc">${esc(p.description)}</p>` : ''}
    <nav class="project-jumps" aria-label="Sezioni del progetto">
      <button type="button" data-target=".detail-tasks"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="2" width="12" height="12" rx="2"/><path d="m5 8 2 2 4-4"/></svg>Task (${tasks.filter(t => !+t.done).length})</button>
      <button type="button" data-target=".detail-links"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 7 4-4a2.8 2.8 0 0 1 4 4l-3 3M10 9l-4 4a2.8 2.8 0 0 1-4-4l3-3"/></svg>Link</button>
      <button type="button" data-target="#docList">${hubIcon('folder')}Documenti</button>
      <button type="button" data-target="#projectMembers">${hubIcon('people')}Persone</button>
    </nav>
    <div class="project-layout"><div class="project-repos"><div class="detail-section repo-section"><h3>${hubIcon('git')} Percorsi e repository${diverged ? ` <span class="git-badge warn" title="${esc(gitStates.map(r => `${r.data.branch || '?'} · ${r.data.last_hash || r.data.last_commit || '?'}`).join('  |  '))}">divergenti</span>` : ''}</h3>
      ${locations.map(l => repoCard(l, p.id, canEdit)).join('') || '<p class="sub">Nessun percorso locale associato.</p>'}
      ${reveal('＋ Associa un percorso', `<select id="locationComputer" aria-label="Macchina">${computers.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select><input id="newFolder" placeholder="/percorso/della/repo"><input id="newPort" placeholder="Porta" inputmode="numeric" style="width:90px"><button type="button" aria-label="Aggiungi percorso" onclick="addLocation(${p.id})">＋</button>`)}
      ${canEdit && !computers.length ? `<button type="button" class="text-button" onclick="addComputer()">Registra prima una macchina →</button>` : ''}
      ${p.repo_url || locations.length ? `<div class="detail-repo"><strong>${p.repo_url ? "Repository remoto" : "Cronologia Git"}</strong>${p.repo_url ? `<a class="link" target="_blank" rel="noopener" href="${esc(safeUrl(p.repo_url))}">${esc(p.repo_url)}</a>` : ''}
        <p class="sub">Ultimo commit registrato: <b>${esc(p.last_commit) || 'non indicato'}</b>${p.commit_date ? ' · ' + esc(fmtDate(p.commit_date)) : ''}${p.default_branch ? ' · <span class="mono">' + esc(p.default_branch) + '</span>' : ''}</p>
        ${canEdit ? `<button type="button" class="secondary" onclick="syncGit(${p.id})">Aggiorna da repository</button>` : ''}<button type="button" class="secondary" onclick="showTree(${p.id})">Git tree</button></div>` : ''}</div></div>
    <div class="project-side"><div class="detail-section detail-tasks"><h3>Task · ${tasks.filter(t => !+t.done).length} da completare</h3>
      ${canEdit ? `<div class="add-line quick-task"><input id="newTask" placeholder="Scrivi un nuovo task…" aria-label="Nuovo task"><select id="newTaskPriority" aria-label="Priorità"><option value="medium">Media</option><option value="high">Alta</option><option value="low">Bassa</option></select><input id="newTaskDue" type="date" aria-label="Scadenza"><button type="button" onclick="addTask(${p.id})">Aggiungi</button></div>` : ''}
      ${[...tasks].sort((a,b) => +a.done - +b.done || (a.due_date || '9999').localeCompare(b.due_date || '9999')).map(t => taskRow(t, p.id)).join('') || '<p class="sub">Nessun task. Aggiungine uno per iniziare.</p>'}</div>
    <div class="detail-section detail-links"><h3>Collegamenti</h3>
      ${projectLinkRows(p) || '<p class="sub">Nessun collegamento registrato.</p>'}
      ${reveal('＋ Aggiungi collegamento', `<input id="newLinkLabel" placeholder="Nome (es. Documentazione)"><input id="newLinkUrl" type="url" placeholder="https://..."><button type="button" aria-label="Aggiungi link" onclick="addProjectLink(${p.id})">＋</button>`)}</div>
    <div class="detail-section"><h3>Documentazione</h3><div id="docList"><p class="sub">Caricamento…</p></div>
      <button type="button" class="text-button" onclick="openProjectDocs(${p.id})">Tutti i documenti →</button>
      ${canEdit ? `<button type="button" class="doc-add" onclick="newProjectDoc(${p.id})">${hubIcon('plus')} Nuovo documento</button>` : ''}</div>
    <section class="detail-section"><h3>${hubIcon('people')} Collaboratori</h3><div id="projectMembers" aria-live="polite">Caricamento…</div></section>
    </div></div>`;
  $('.project-jumps').onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    const section = $('#detailModal').querySelector(button.dataset.target).closest('.detail-section');
    section.tabIndex = -1;
    section.focus({preventScroll:true});
    section.scrollIntoView({block:'start'});
  };
  loadMembers(p);
  loadDocList(p.id);
  $('#detailModal').dataset.projectId = id;
  $('#detailModal').classList.add('open');
  $('#pageTitle').textContent = p.name;
  window.scrollTo(0, 0);
}

async function loadMembers(project) {
  const target = $('#projectMembers');
  if (!target) return;
  try {
    const members = await api('members', {project_id:project.id});
    const roles = {owner:'Proprietario',editor:'Editor',viewer:'Visualizzatore'};
    target.innerHTML = members.map(member => `<div class="member-row"><span class="avatar" aria-hidden="true">${esc(initials(member.name))}</span><div><strong>${esc(member.name)}</strong><small>${roles[member.role] || 'Membro'}</small></div>${project.member_role === 'owner' && +member.id !== +project.user_id ? `<button type="button" class="secondary" onclick="removeProjectMember(${project.id},${member.id})">Rimuovi</button>` : ''}</div>`).join('') || '<p class="sub">Nessun collaboratore registrato.</p>';
  } catch(e) { target.textContent = e.message; }
}
async function removeProjectMember(projectId, userId) {
  if (!await uiConfirm({title:'Rimuovere il collaboratore?', message:'Il collaboratore perderà accesso al progetto.', confirm:'Rimuovi', danger:true})) return;
  try {
    await api('unshare', {project_id:projectId, user_id:userId});
    if ($('#detailModal').dataset.projectId === String(projectId)) loadMembers(projects.find(p => p.id === projectId));
    notice('Accesso rimosso');
  } catch(e) { notice(e.message, true); }
}

/* ---------- azioni ---------- */
async function quickAddTask() {
  const writable = projects.filter(p => ['owner', 'editor'].includes(p.member_role));
  if (!writable.length) return notice('Crea prima un progetto per aggiungere un task.', true);
  const values = await uiPrompt({title:'Nuovo task', message:'Scegli il progetto e descrivi cosa fare.', confirm:'Aggiungi task', fields:[
    {name:'project', label:'Progetto', type:'select', options:writable.map(p => [p.id, p.name])},
    {name:'title', label:'Task', placeholder:'Cosa devi fare?', required:true},
    {name:'priority', label:'Priorità', type:'select', options:[['medium','Media'],['high','Alta'],['low','Bassa']]},
    {name:'due_date', label:'Scadenza', type:'date'}]});
  if (!values) return;
  if (!values.title.trim()) return notice('Scrivi il nome del task.', true);
  try { await api('task', {project_id:+values.project, title:values.title.trim(), priority:values.priority, due_date:values.due_date}); await load(); notice('Task aggiunto'); }
  catch(e) { notice(e.message, true); }
}
async function addTask(pid) {
  const title = $('#newTask').value.trim();
  const priority = $('#newTaskPriority')?.value || 'medium';
  const due_date = $('#newTaskDue')?.value || '';
  if (!title) { $('#newTask').focus(); return notice('Scrivi il nome del task.', true); }
  try { await api('task', {project_id: pid, title, priority, due_date}); await load(); detail(pid); }
  catch(e) { notice(e.message, true); }
}
async function toggleTask(id, pid, done) {
  const t = projects.find(p => p.id === pid).tasks.find(t => t.id === id);
  try { await api('task', {id, project_id: pid, title: t.title, done, priority: t.priority, due_date: t.due_date}); await load(); if ($('#detailModal').classList.contains('open')) detail(pid); }
  catch(e) { notice(e.message, true); }
}
async function editTask(id, pid) {
  const t = projects.find(p => p.id === pid)?.tasks.find(x => x.id === id);
  if (!t) return;
  const v = await uiPrompt({title:'Modifica task', message:'Aggiorna testo, priorità o scadenza.', fields:[
    {name:'title', label:'Task', value:t.title, required:true},
    {name:'priority', label:'Priorità', type:'select', value:t.priority||'medium', options:[['high','Alta'],['medium','Media'],['low','Bassa']]},
    {name:'due_date', label:'Scadenza', type:'date', value:t.due_date||''}]});
  if (!v) return;
  try { await api('task', {id, project_id: pid, title: v.title, done: t.done, priority: v.priority, due_date: v.due_date}); await load();
    if ($('#detailModal').classList.contains('open')) detail(pid);
    notice('Task aggiornato'); } catch(e) { notice(e.message, true); }
}
async function deleteTask(id, pid) {
  if (!await uiConfirm({title:'Eliminare task?', message:'Il task verrà rimosso definitivamente.', confirm:'Elimina', danger:true})) return;
  try { await api('delete-task', {id, project_id: pid}); await load();
    if ($('#detailModal').classList.contains('open')) detail(pid);
    notice('Task eliminato'); } catch(e) { notice(e.message, true); }
}
async function addProjectLink(pid) {
  const label = $('#newLinkLabel')?.value.trim() || '', url = $('#newLinkUrl')?.value.trim() || '';
  if (!url) return notice('Inserisci un URL', true);
  try { await api('project-link', {project_id: pid, label, url}); await load(); detail(pid); notice('Link aggiunto'); }
  catch(e) { notice(e.message, true); }
}
async function removeProjectLink(id, pid) {
  if (!await uiConfirm({title:'Rimuovere link?', message:'Il collegamento verrà rimosso dal progetto.', confirm:'Rimuovi', danger:true})) return;
  try { await api('remove-project-link', {id, project_id: pid}); await load(); detail(pid); notice('Link rimosso'); }
  catch(e) { notice(e.message, true); }
}
async function addComputer() {
  const v = await uiPrompt({title:'Registra computer', message:'Un nome riconoscibile per questa macchina.', fields:[{name:'name', label:'Nome macchina', placeholder:'es. PC fisso', required:true}]});
  if (!v) return;
  try { await api('computer', {name: typeof v === 'string' ? v : v.name}); await load(); notice('Computer registrato'); }
  catch(e) { notice(e.message, true); }
}
async function updateRelay(cid) {
  const c = computers.find(x => +x.id === +cid);
  if (!c) return;
  if (relayLatestVersion && relayVersionFor(cid) && !relayUpdateAvailable(cid)) {
    return notice('Relay già aggiornato · v' + relayVersionFor(cid));
  }
  if (!canLiveUpdateComputer(cid)) {
    if (relayGrants.some(g=>g.id===+cid)) await pollLocalRelay();
  }
  if (!canLiveUpdateComputer(cid)) {
    if (!relayVersionFor(cid) || versionNewer('0.6.0',relayVersionFor(cid))) {
      return notice('Per questa versione apri Project Hub sulla macchina e attiva il relay live.',true);
    }
    try {
      const result = await api('agent-update',{computer_id:+cid});
      if (!result.queued) throw new Error('Aggiornamento remoto non supportato dal server.');
      notice('Aggiornamento richiesto: ' + c.name + ' lo riceverà al prossimo contatto');
      // La card mostra la pipeline (consegna → ricezione → esito): aggiorna i dati.
      for (const delay of [6000, 15000, 30000, 60000]) setTimeout(() => load().catch(() => {}), delay);
    } catch (e) { notice(e.message,true); }
    return;
  }
  if (relayUpdateBusy) return;

  relayUpdateBusy = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    notice('Aggiornamento relay avviato su ' + c.name + '…');
    const response = await fetch(relayEndpoint + '/update', {
      method: 'POST', mode: 'cors', cache: 'no-store', signal: controller.signal,
      redirect:'error', credentials:'omit',
      headers: {'X-Project-Hub-Relay-Token': relayUpdateToken,
        'X-Project-Hub-Proof': await relayProof(activeRelayGrant,'POST','/update')},
      targetAddressSpace: 'loopback'
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error) throw new Error(result.error || 'aggiornamento non riuscito');
    if (!result.update?.changed) return notice('Relay già aggiornato su ' + c.name);
    relayOnline = false;
    render();
    notice('Relay aggiornato, riavvio in corso su ' + c.name);
    clearTimeout(relayTimer);
    relayTimer = setTimeout(pollLocalRelay, 2500);
    setTimeout(() => load().catch(() => {}), 7000);
  } catch(e) {
    notice(e.message || 'Aggiornamento relay non riuscito', true);
  } finally {
    clearTimeout(timeout);
    relayUpdateBusy = false;
  }
}
function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}
function relayInstallCommand(c, token = '') {
  const roots = [...new Set(projects.flatMap(p => (p.locations || [])
    .filter(l => +l.computer_id === +c.id).map(l => l.folder)))];
  const hub = document.body.dataset.authority ? document.body.dataset.authority + '/' : location.origin + location.pathname;
  return 'curl -fsSL ' + shellQuote(hub + '?api=agent-install') + ' | HUB_URL=' + shellQuote(hub) +
    (document.body.dataset.authority && ['localhost','127.0.0.1'].includes(location.hostname)
      ? ' HUB_RELAY_ORIGINS=' + shellQuote(['localhost','127.0.0.1'].map(host=>location.origin.replace(location.hostname,host)).join(',')) : '') +
    (token ? ' HUB_TOKEN=' + shellQuote(token) : '') +
    ' HUB_COMPUTER_ID=' + shellQuote(c.id) +
    (roots.length ? ' HUB_ROOTS=' + shellQuote(roots.join(',')) : '') + ' sh';
}
async function copyRelayCommand(c, cmd, action) {
  try {
    await navigator.clipboard.writeText(cmd);
    notice('Comando di ' + action + ' copiato — incollalo nel terminale di ' + c.name);
  } catch(e) {
    await uiPrompt({title:(action === 'aggiornamento' ? 'Aggiorna' : 'Installa') + ' relay · ' + c.name,
      message:'Sul computer ' + c.name + ' esegui questo comando una tantum (richiede curl e python3):',
      fields:[{name:'cmd', label:'Comando', value:cmd, readonly:true}],
      confirm:'Ho copiato'});
  }
}
async function installRelay(cid) {
  const c = computers.find(x => +x.id === +cid);
  if (!c) return;
  try {
    const t = await api('agent-token-create', {computer_id: c.id});
    await copyRelayCommand(c, relayInstallCommand(c, t.token), 'installazione');
  } catch(e) { notice(e.message, true); }
}
function kitInstallCommand(c, token = '') {
  const hub = document.body.dataset.authority ? document.body.dataset.authority + '/' : location.origin + location.pathname;
  return 'curl -fsSL ' + shellQuote(hub + '?api=relay-kit') + ' | HUB_URL=' + shellQuote(hub) +
    (token ? ' HUB_TOKEN=' + shellQuote(token) : '') + ' sh';
}
async function installKit(cid) {
  const c = computers.find(x => +x.id === +cid);
  if (!c) return;
  try {
    const t = await api('agent-token-create', {computer_id: c.id});
    await copyRelayCommand(c, kitInstallCommand(c, t.token), 'installazione agenti');
  } catch(e) { notice(e.message, true); }
}
async function removeComputer(id) {
  if (!await uiConfirm({title:'Rimuovere computer?', message:'Le associazioni collegate saranno eliminate. L’azione non può essere annullata.', confirm:'Rimuovi', danger:true})) return;
  try { await api('remove-computer', {id}); await load(); } catch(e) { notice(e.message, true); }
}
async function addLocation(pid) {
  const folder = $('#newFolder').value.trim(), computer_id = +$('#locationComputer').value;
  const port = ($('#newPort')?.value || '').trim();
  if (!folder || !computer_id) return;
  try { await api('location', {project_id: pid, computer_id, folder, port}); await load(); detail(pid); }
  catch(e) { notice(e.message, true); }
}
async function editLocation(id, pid) {
  const loc = (projects.find(p => p.id === pid)?.locations || []).find(l => l.id === id) || {};
  const v = await uiPrompt({title:'Modifica percorso', message:'Aggiorna il percorso locale associato a questo progetto.', fields:[{name:'folder', label:'Percorso cartella', value: loc.folder || '', required:true},{name:'port', label:'Porta di sviluppo', value: loc.port ? String(loc.port) : '', type:'number', placeholder:'es. 3000'}]});
  if (v === null || v === undefined) return;
  const input = typeof v === 'string' ? v : v.folder;
  if (!input.trim()) return;
  const port = (typeof v === 'object' && v.port || '').trim();
  try { await api('update-location', {id, project_id: pid, folder: input.trim(), port}); await load(); detail(pid); notice('Percorso aggiornato'); }
  catch(e) { notice(e.message, true); }
}
async function removeLocation(id, pid) {
  try { await api('remove-location', {id, project_id: pid}); await load(); detail(pid); }
  catch(e) { notice(e.message, true); }
}
async function syncGit(id) {
  const p = projects.find(x => x.id === id);
  const locations = p.locations || [];
  const loc = locations.find(l => relayReportFor(l, 'git-status')) || locations[0];
  if (!loc) return notice('Nessun percorso Git: aggiungi una cartella locale nel dettaglio', true);
  const rep = relayReportFor(loc, 'git-status');
  try {
    // percorsi su macchine remote: usa il report dell'agent, non git locale
    const x = rep && rep.data
      ? { last_commit: rep.data.last_commit || '', commit_date: rep.data.commit_date ? String(rep.data.commit_date).slice(0, 10) : '', branch: rep.data.branch || '' }
      : await api('git-info', { path: loc.folder });
    await api('save', {...p, last_commit: x.last_commit, commit_date: x.commit_date ? x.commit_date.slice(0,10) : ''});
    await load(); notice(rep ? 'Dati Git aggiornati dal report del relay' : 'Dati Git aggiornati');
    if ($('#detailModal').classList.contains('open')) detail(id);
  } catch(e) { notice(e.message, true); }
}
function editProject(id) {
  openModal(projects.find(p => p.id === id));
}
async function deleteProject(id) {
  if (!await uiConfirm({title:'Eliminare progetto?', message:'Il progetto e tutti i suoi dati verranno rimossi. L’azione non può essere annullata.', confirm:'Elimina', danger:true})) return;
  try { await api('delete', {id}); $('#detailModal').classList.remove('open'); await load(); }
  catch(e) { notice(e.message, true); }
}
async function shareProject(id) {
  const v = await uiPrompt({title:'Condividi progetto', message:'L’utente deve essere già registrato nel workspace.', fields:[
    {name:'email', label:'Email utente', type:'email', placeholder:'utente@email.it', required:true},
    {name:'role', label:'Ruolo', type:'select', options:[['viewer','Visualizzatore'],['editor','Editor']]}]});
  if (!v) return;
  try { await api('share', {project_id: id, email: v.email, role: v.role}); notice('Progetto condiviso'); if ($('#detailModal').dataset.projectId === String(id)) loadMembers(projects.find(p => p.id === id)); await refreshNotifications(); }
  catch(e) { notice(e.message, true); }
}

/* ---------- modal progetto ---------- */
let modalGeneration = 0, modalOpener;
function trapDialog(e, box) {
  if (e.key !== 'Tab') return;
  const items = [...box.querySelectorAll('button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), a[href]')].filter(el => el.getClientRects().length);
  if (!items.length) { e.preventDefault(); return; }
  if (e.shiftKey && (document.activeElement === items[0] || !box.contains(document.activeElement))) { e.preventDefault(); items[items.length-1].focus(); }
  else if (!e.shiftKey && (document.activeElement === items[items.length-1] || !box.contains(document.activeElement))) { e.preventDefault(); items[0].focus(); }
}
function openModal(p) {
  modalGeneration++; modalOpener = document.activeElement;
  githubPreviewUrl = p?.repo_url || '';
  $('#modal').classList.add('open');
  $('#modalTitle').textContent = p ? 'Modifica progetto' : 'Nuovo progetto';
  $('#modalNo').textContent = p ? waybillNo(p) : 'nuovo';
  $('#projectId').value = p?.id || '';
  $('#gitPreview').hidden = true;
  $('#projectForm').reset();
  ['name','description','status','provider','repo_url'].forEach(k => { if (p?.[k] != null) $('#'+k).value = p[k]; });
  setTimeout(() => $('#name').focus(), 0);
}
async function loadGithubInfo() {
  const url = $('#repo_url').value.trim();
  if (!url || url === githubPreviewUrl || !/^https?:\/\/github\.com\//i.test(url)) return;
  githubPreviewUrl = url;
  const generation = modalGeneration, name = $('#name').value, description = $('#description').value, provider = $('#provider').value;
  try {
    const x = await api('github-info', {url});
    if (generation !== modalGeneration || $('#repo_url').value.trim() !== url || !$('#modal').classList.contains('open')) return;
    if ($('#name').value === name && !name.trim()) $('#name').value = x.name || '';
    if ($('#description').value === description && !description.trim()) $('#description').value = x.description || '';
    if ($('#provider').value === provider) $('#provider').value = 'GitHub';
    const gp = $('#gitPreview');
    gp.hidden = false;
    gp.innerHTML = `<b>✓ GitHub</b> — ${esc(x.branch || 'main')} · ultimo commit: ${esc(x.last_commit || '—')}${x.commit_date ? ' · ' + esc(fmtDate(x.commit_date)) : ''}`;
    notice('Informazioni GitHub recuperate');
  } catch(e) {
    if (generation !== modalGeneration || $('#repo_url').value.trim() !== url || !$('#modal').classList.contains('open')) return;
    githubPreviewUrl = '';
    $('#gitPreview').hidden = true;
    notice('Non è stato possibile leggere il repository GitHub: ' + e.message, true);
  }
}
function closeModal() { modalGeneration++; $('#modal').classList.remove('open'); if (modalOpener?.isConnected) modalOpener.focus(); }

/* ---------- notifiche ---------- */
function formatNotificationDate(v) {
  const d = parseDate(v);
  return d ? d.toLocaleString('it-IT', {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'}) : '';
}
function renderNotificationPanel(items) {
  let panel = $('#notificationPanel');
  if (!panel) { panel = document.createElement('div'); panel.id = 'notificationPanel'; panel.className = 'notification-panel'; document.body.append(panel); }
  panel.innerHTML = '<div class="notification-head"><strong>Notifiche</strong><button type="button" id="readNotifications">Segna tutte lette</button></div>' +
    (items.length
      ? items.map(x => `<button type="button" class="notification-item" data-project="${x.project_id||''}">${esc(x.message)}<small>${esc(x.project||'Progetto')} · ${esc(formatNotificationDate(x.created_at))}${x.read_at ? '' : ' · Nuovo'}</small></button>`).join('')
      : '<div class="notification-empty">Nessuna notifica.</div>');
  panel.querySelector('#readNotifications').onclick = async () => {
    try { await api('notifications-read', {}); items.forEach(x => x.read_at = '1'); renderNotificationPanel(items); updateNotifDot(0); }
    catch(e) { notice(e.message, true); }
  };
  panel.querySelectorAll('.notification-item').forEach(item => item.onclick = () => {
    const id = +item.dataset.project; panel.classList.remove('open'); if (id) detail(id);
  });
}
function updateNotifDot(unread) {
  const dot = $('.notif-dot'), btn = $('#notifBtn');
  dot.hidden = unread === 0;
  btn.title = unread ? unread + ' notifiche non lette' : 'Nessuna nuova notifica';
}
async function refreshNotifications() {
  try {
    const items = await api('notifications');
    updateNotifDot(items.filter(x => !x.read_at).length);
    renderNotificationPanel(items);
  } catch(e) {}
}

/* ---------- dialog ---------- */
function uiDialog({title, message, fields = [], confirm = 'Conferma', cancel = 'Annulla', danger = false, confirmation = false}) {
  return new Promise(resolve => {
    const opener = document.activeElement;
    const wrap = document.createElement('div'); wrap.className = 'ui-dialog-wrap';
    const box = document.createElement('div'); box.className = 'ui-dialog'; box.setAttribute('role','dialog'); box.setAttribute('aria-modal','true');
    const close = () => { wrap.remove(); document.removeEventListener('keydown', key); if (opener?.isConnected) opener.focus(); resolve(null); };
    const key = e => { if (e.key === 'Escape') close(); else trapDialog(e, box); };
    const h = document.createElement('h3'); h.textContent = title; h.id = 'dialog-title-' + Math.random().toString(36).slice(2); box.setAttribute('aria-labelledby', h.id); h.id = 'ui-dialog-title-' + Math.random().toString(36).slice(2); box.setAttribute('aria-labelledby', h.id);
    const p = document.createElement('p'); p.textContent = message || '';
    box.append(h, p);
    const controls = [];
    fields.forEach(f => {
      const label = document.createElement('label'); label.textContent = f.label;
      const input = f.type === 'select' ? document.createElement('select') : (f.readonly ? document.createElement('textarea') : document.createElement('input'));
      input.name = f.name;
      if (f.type !== 'select' && !f.readonly) input.type = f.type || 'text';
      if (f.readonly) { input.readOnly = true; input.rows = 3; }
      input.placeholder = f.placeholder || ''; input.value = f.value || ''; input.required = !!f.required;
      if (f.options) f.options.forEach(o => { const op = document.createElement('option'); op.value = o[0]; op.textContent = o[1]; input.append(op); });
      if (f.value != null) input.value = f.value;
      label.append(input); box.append(label); controls.push(input);
    });
    const actions = document.createElement('div'); actions.className = 'ui-dialog-actions';
    const cancelButton = document.createElement('button'); cancelButton.className = 'secondary'; cancelButton.type = 'button'; cancelButton.textContent = cancel; cancelButton.onclick = close;
    const ok = document.createElement('button'); ok.className = danger ? 'danger' : 'primary'; ok.type = 'button'; ok.textContent = confirm;
    ok.onclick = () => {
      if (controls.some(x => !x.reportValidity())) return;
      const value = fields.length === 1 ? controls[0].value : Object.fromEntries(controls.map(x => [x.name, x.value]));
      wrap.remove(); document.removeEventListener('keydown', key); if (opener?.isConnected) opener.focus();
      resolve(confirmation ? true : value);
    };
    actions.append(cancelButton, ok); box.append(actions); wrap.append(box);
    wrap.onclick = e => { if (e.target === wrap) close(); };
    document.body.append(wrap); document.addEventListener('keydown', key);
    setTimeout(() => {
      const el = controls[0];
      if (fields[0]?.readonly && el && el.select) el.select();
      else (el || cancelButton).focus();
    }, 0);
  });
}
const uiPrompt = o => uiDialog(o);
const uiConfirm = o => uiDialog({...o, confirmation: true});

/* ---------- navigazione ---------- */
function showListPage(title, content, computer = "") {
  const page = $('#listPage');
  page.dataset.computer = computer;
  page.innerHTML = `<button type="button" class="back-button" onclick="closeListPage()">← Torna alla vista precedente</button><h1></h1><div class="list-page-content"></div>`;
  page.querySelector('h1').textContent = title;
  page.querySelector('.list-page-content').innerHTML = content;
  page.classList.add('open');
  window.scrollTo(0, 0);
  page.querySelector('.back-button').focus();
}
function closeListPage() { $('#listPage').classList.remove('open'); }
function showComputerProjects(id) {
  const c = computers.find(item => +item.id === +id);
  if (!c) return;
  const entries = projects.flatMap(p => (p.locations || []).filter(l => +l.computer_id === +id).map(l => ({p, l})));
  const rows = entries.map(({p, l}) => `<li><button type="button" class="port-link" onclick="detail(${p.id})">${esc(p.name)}</button><span class="mono">${esc(l.folder)}</span></li>`).join('');
  showListPage('Progetti su ' + c.name, `<ul class="port-ormeggi list-page-projects">${rows}</ul>`, id);
}
function activateView(view) {
  $('#listPage').classList.remove('open');
  currentView = view;
  $('#detailModal').classList.remove('open');
  $('#accountPage').classList.remove('open');
  $('#adminPage').classList.remove('open');
  if (typeof destroyDocs === 'function') destroyDocs();
  $('#search').value = '';
  $('.filters').open = false;
  document.querySelectorAll('.nav').forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  render();
  window.scrollTo(0,0);
}

/* ---------- wiring ---------- */
document.querySelectorAll('.nav').forEach(n => n.onclick = () => activateView(n.dataset.view));
$('#newBtn').onclick = () => openModal();
for (const id of ['#newBtn','#quickTaskBtn']) $(id).insertAdjacentHTML('afterbegin',hubIcon('plus'));
$('#quickTaskBtn').onclick = quickAddTask;
$('#close').onclick = closeModal;
$('#cancel').onclick = closeModal;
$('#detailClose').onclick = () => { $('#detailModal').classList.remove('open'); render(); };
$('#search').oninput = render;
$('#filter').onchange = () => {
  if (matchMedia('(max-width: 700px)').matches) $('.filters').open = false;
  render();
};
$('#projectSort').onchange = e => { sortKey = e.target.value; sortDir = sortKey === 'name' ? 1 : -1; render(); };
$('#repo_url').addEventListener('blur', loadGithubInfo);

$('#projectForm').onsubmit = async e => {
  e.preventDefault();
  const p = projects.find(x => x.id === +$('#projectId').value);
  const d = {
    id: +$('#projectId').value,
    name: $('#name').value, description: $('#description').value,
    status: $('#status').value, provider: $('#provider').value, repo_url: $('#repo_url').value,
    last_commit: p?.last_commit || '', commit_date: p?.commit_date || '', default_branch: p?.default_branch || ''
  };
  try {
    const x = await api('save', d);
    closeModal(); await load();
    if (p && $('#detailModal').classList.contains('open')) detail(x.id);
    notice(x.remote ? 'Progetto salvato (dati GitHub aggiornati)' : 'Progetto salvato');
  } catch(x) { notice(x.message, true); }
};

$('#authForm').onsubmit = async e => {
  e.preventDefault();
  const d = {email: $('#authEmail').value, password: $('#authPassword').value};
  if (registerMode) d.name = $('#authName').value;
  try {
    const x = await api(registerMode ? 'register' : 'login', d);
    csrfToken = x.csrf || csrfToken;
    currentUser = x.user; showApp(); await load();
  } catch(x) { $('#authError').textContent = x.message; }
};
$('#authSwitch').onclick = () => {
  registerMode = !registerMode;
  $('#authTitle').textContent = registerMode ? 'Nuovo account' : 'Accedi';
  $('#authNameWrap').hidden = !registerMode;
  $('#authForm .primary').textContent = registerMode ? 'Registrati' : 'Accedi';
  $('#authSwitch').textContent = registerMode ? 'Hai già un account? Accedi' : 'Non hai un account? Registrati';
};

/* account */
function openAccount(page = 0) {
  personalPage(Number.isInteger(page) ? page : 0);
  $('#detailModal').classList.remove('open');
  $('#adminButton').hidden = !+currentUser.is_admin;
  $('#accountIdentity').textContent = initials(currentUser.name);
  $('#accountName').value = currentUser.name;
  $('#accountEmail').value = currentUser.email;
  $('#passwordForm').reset();
  $('#accountPage').classList.add('open');
  $('#pageTitle').textContent = 'Personale';
  window.scrollTo(0, 0);
}
$('#profileMore').onclick = openAccount;
$('#headerAvatar').onclick = openAccount;
$('#accountBack').onclick = () => activateView(currentView);
$('#accountForm').onsubmit = async e => { e.preventDefault(); try { const x = await api('account-name', {name:$('#accountName').value}); currentUser = x.user; showApp(); notice('Nome aggiornato'); } catch(err) { notice(err.message, true); } };
$('#passwordForm').onsubmit = async e => { e.preventDefault(); if ($('#newPassword').value !== $('#confirmPassword').value) return notice('Le nuove password non coincidono.', true); try { await api('account-password', {current_password:$('#currentPassword').value, new_password:$('#newPassword').value}); e.target.reset(); notice('Password aggiornata'); } catch(err) { notice(err.message, true); } };
$('#logoutBtn').onclick = async () => { await api('logout', {}); location.reload(); };
$('#themeToggle').onclick = () => {
  document.body.classList.toggle('light');
  const light = document.body.classList.contains('light');
  $('#themeToggle').textContent = light ? 'Tema scuro' : 'Tema chiaro';
  $('#themeToggle').title = $('#themeToggle').textContent;
  localStorage.theme = light ? 'light' : 'dark';
};
if (localStorage.theme !== 'dark') { document.body.classList.add('light'); $('#themeToggle').textContent = 'Tema scuro'; }

/* notifiche click */
$('#notifBtn').onclick = () => $('#notificationPanel')?.classList.toggle('open');

/* chiusure: click fuori, Escape */
document.addEventListener('click', e => {
  const menuBtn = e.target.closest('[data-menu]');
  document.querySelectorAll('.card-menu.open').forEach(m => {
    if (menuBtn && m.id === 'cardMenu' + menuBtn.dataset.menu) return;
    m.classList.remove('open');
  });
  if (menuBtn) {
    const m = $('#cardMenu' + menuBtn.dataset.menu);
    if (m) { m.classList.toggle('open'); e.stopPropagation(); }
  }
  const panel = $('#notificationPanel'), bell = $('#notifBtn');
  if (panel?.classList.contains('open') && !panel.contains(e.target) && !bell.contains(e.target)) panel.classList.remove('open');
});
document.addEventListener('keydown', e => {
  if (document.querySelector('.ui-dialog-wrap')) return;
  if ($('#modal').classList.contains('open') && e.key === 'Tab') { trapDialog(e, $('#modal .modal')); return; }
  if (e.key !== 'Escape') return;
  if ($('#modal').classList.contains('open')) { closeModal(); return; }
  if ($('#listPage').classList.contains('open')) closeListPage();
  else if ($('#accountPage').classList.contains('open')) activateView('overview');
  else if ($('#docModal')?.classList.contains('open')) { if (typeof closeDocs === 'function') closeDocs(); }
  else if ($('#detailModal').classList.contains('open')) { $('#detailModal').classList.remove('open'); render(); }
});
$('#modal').addEventListener('click', e => { if (e.target === e.currentTarget) closeModal(); });

/* Reuse the same navigation on small screens. */
const mobileNav = $('.app > aside nav').cloneNode(true);
mobileNav.className = 'mobile-nav';
const mobileHome = mobileNav.querySelector('[data-view="overview"]');
mobileHome.replaceChildren(mobileHome.querySelector('svg'), 'Home');
mobileHome.setAttribute('aria-label', 'Spazio di lavoro');
mobileNav.querySelectorAll('button').forEach(button => {
  button.onclick = () => activateView(button.dataset.view);
});
document.body.append(mobileNav);
mobileNav.querySelector('button[data-view="overview"]').classList.add('active');

/* OIDC opzionale */
if (!document.body.dataset.authority) api('oidc-config').then(x => {
  if (x.enabled) {
    const b = document.createElement('a');
    b.href = '?oidc=1'; b.className = 'auth-switch'; b.textContent = 'Accedi con Authentik';
    $('#authForm').after(b);
  }
}).catch(() => {});

const urlAuthError = new URLSearchParams(location.search).get('auth_error');
if (urlAuthError) $('#authError').textContent = urlAuthError;
start();

async function openAdmin() {
  try {
    const users = await api('admin-users');
    $('#accountPage').classList.remove('open'); $('#adminPage').classList.add('open');
    $('#adminUsers').innerHTML = users.map(u => `<div class="admin-user"><div><strong>${esc(u.name)}</strong><small>${esc(u.email)}</small></div><span>${+u.is_admin ? 'Amministratore' : 'Utente'} · ${+u.disabled ? 'Disattivato' : 'Attivo'}</span>${+u.id === +currentUser.id ? '' : `<button class="secondary" type="button" onclick="adminAccess(${+u.id},${+u.disabled ? 0 : 1},${+u.disabled ? +u.is_admin : 0})">${+u.disabled ? 'Riattiva' : 'Disattiva'}</button><button class="secondary" type="button" ${+u.disabled ? 'disabled' : ''} onclick="adminAccess(${+u.id},0,${+u.is_admin ? 0 : 1})">${+u.is_admin ? 'Revoca amministratore' : 'Rendi amministratore'}</button>`}</div>`).join('');
    window.scrollTo(0,0);
  } catch(e) { notice(e.message, true); }
}
async function adminAccess(id, disabled, isAdmin) {
  if (!await uiConfirm({title:'Modificare accesso?', message:'La modifica ha effetto immediato.', confirm:'Conferma'})) return;
  try { await api('admin-access',{id,disabled,is_admin:isAdmin}); await openAdmin(); } catch(e) { notice(e.message,true); }
}
$('#adminButton').onclick = openAdmin;

$('#adminCreate').onclick = async () => {
  const values = await uiPrompt({title:'Nuovo utente', message:'Crea un account con una password iniziale da comunicare alla persona.', confirm:'Crea utente', fields:[
    {name:'name',label:'Nome',required:true}, {name:'email',label:'Email',type:'email',required:true},
    {name:'password',label:'Password iniziale (almeno 8 caratteri)',type:'password',required:true},
    {name:'role',label:'Ruolo',type:'select',options:[['user','Utente'],['admin','Amministratore']]}
  ]});
  if (!values) return;
  try { await api('admin-create',{name:values.name,email:values.email,password:values.password,is_admin:values.role === 'admin'}); notice('Utente creato'); await openAdmin(); } catch(e) { notice(e.message,true); }
};
for (const [selector, icon] of [['#adminCreate','plus'],['#adminButton','people'],['#accountForm button','edit'],['#passwordForm button','lock'],['#themeToggle','theme'],['#logoutBtn','arrow']]) {
  document.querySelector(selector)?.insertAdjacentHTML('afterbegin',hubIcon(icon));
}
