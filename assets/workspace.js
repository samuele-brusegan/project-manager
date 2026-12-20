const hubIcons = {
  lock:'<rect x="3" y="7" width="10" height="7" rx="2"/><path d="M5 7V5a3 3 0 0 1 6 0v2"/>',
  theme:'<circle cx="8" cy="8" r="3"/><path d="M8 1v2m0 10v2M1 8h2m10 0h2M3 3l1.5 1.5m7 7L13 13M13 3l-1.5 1.5m-7 7L3 13"/>',
  plus:'<path d="M8 3v10M3 8h10"/>',
  arrow:'<path d="M3 8h10m-4-4 4 4-4 4"/>',
  pin:'<path d="m5 2 6 1-1 4 2 3-9-1 2-2zM7 10l-1 4"/>',
  folder:'<path d="M2 5V3h5l2 2h5v8H2z"/>',
  machine:'<rect x="2" y="2" width="12" height="9" rx="2"/><path d="M5 14h6M8 11v3"/>',
  people:'<circle cx="6" cy="5" r="2"/><path d="M2 13v-1a4 4 0 0 1 8 0v1m1-10a2 2 0 0 1 0 4m1 2a4 4 0 0 1 2 4"/>',
  edit:'<path d="m3 11 8-8 2 2-8 8H3zM9 5l2 2"/>',
  clock:'<circle cx="8" cy="8" r="6"/><path d="M8 5v3l2 1"/>',
  search:'<circle cx="7" cy="7" r="4"/><path d="m10 10 4 4"/>',
  git:'<circle cx="4.5" cy="4" r="2"/><circle cx="4.5" cy="12" r="2"/><circle cx="11.5" cy="5.5" r="2"/><path d="M4.5 6v4M11.5 7.5c0 2.5-3.5 2.5-5.2 3.7"/>',
  warning:'<path d="M8 2 15 14H1L8 2zM8 6v3m0 2v.2"/>',
  branch:'<g transform="scale(.666667)"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></g>'
};
function hubIcon(name) {
  return '<svg viewBox="0 0 16 16" aria-hidden="true">' + hubIcons[name] + '</svg>';
}
function hubPreferenceKey() {
  const authority = document.body.dataset.authority;
  return 'hub-prefs-' + (authority ? authority + ':' : '') + currentUser.id;
}
function hubPrefs() {
  try { return JSON.parse(localStorage.getItem(hubPreferenceKey())) || {}; }
  catch { return {}; }
}
function hubSet(key, value) {
  localStorage.setItem(hubPreferenceKey(), JSON.stringify({...hubPrefs(), [key]:value}));
  render();
}
function togglePin(id) {
  const pins = hubPrefs().pins || [];
  hubSet('pins', pins.includes(id) ? pins.filter(p => p !== id) : [...pins, id]);
}
let agendaFilter = 'due';
let agendaLimit = 8;
let agendaPriority = '';
function setAgenda(value) {
  agendaFilter = value;
  agendaLimit = 8;
  render();
  document.querySelector('.agenda-tabs [aria-pressed="true"]')?.focus();
}
function projectTile(p, pins, compact = false) {
  const open = (p.tasks || []).filter(t => !+t.done);
  const late = open.filter(t => t.due_date && t.due_date < isoToday()).length;
  const machines = new Set((p.locations || []).map(l => l.computer_id).filter(Boolean)).size;
  const pinned = pins.includes(p.id);
  const repo = p.repo_url ? '<a class="tile-link" href="' + esc(safeUrl(p.repo_url)) + '" target="_blank" rel="noopener noreferrer">Repository ↗</a>' : '';
  return `<article data-project="${p.id}" class="hub-project ${compact ? 'compact' : ''}">
    <div class="hub-project-top"><span class="entity project-entity">${hubIcon('folder')}</span>
      <button class="icon-btn pin-control" type="button" aria-pressed="${pinned}" aria-label="${pinned ? 'Sblocca' : 'Fissa'} ${esc(p.name)}" title="${pinned ? 'Rimuovi dai preferiti' : 'Fissa nei preferiti'}" onclick="togglePin(${p.id})">${hubIcon('pin')}</button></div>
    <h3><button type="button" onclick="detail(${p.id})">${esc(p.name)}</button></h3>
    ${!compact && p.description ? `<p class="tile-description">${esc(p.description)}</p>` : ''}
    ${activityLine(p)}
    <div class="tile-status">${stampFor(p)}${p.member_role !== 'owner' ? '<span title="Progetto condiviso">' + hubIcon('people') + ' Condiviso</span>' : ''}</div>
    ${repoDivergence(p) ? '<strong class="machine-change">Commit diversi sullo stesso branch</strong>' : ''}
    ${(p.locations || []).slice().sort(repoLocationCompare).map(l => repoCard(l, p.id, false, true)).join('')}
    <div class="tile-meta"><span class="${late ? 'urgent' : ''}">${open.length} task aperti${late ? ' · ' + late + ' scaduti' : ''}</span><span>${hubIcon('machine')} ${machines}</span>${repo}</div>
  </article>`;
}
function agendaRow(t) {
  const editable = ['owner','editor'].includes(t.project.member_role);
  return `<article class="agenda-row">
    <input type="checkbox" aria-label="Completa ${esc(t.title)}" ${editable ? '' : 'disabled'} onchange="toggleTask(${t.id},${t.project.id},this.checked)">
    <div><strong>${esc(t.title)}</strong><button class="agenda-project" type="button" onclick="detail(${t.project.id})">${esc(t.project.name)}</button></div>
    <span class="agenda-priority ${t.priority === 'high' ? 'urgent' : ''}">${PRIORITY[t.priority] || 'Media'}</span>
    ${taskDue(t) || '<small class="task-due">Senza data</small>'}
    ${editable ? `<button type="button" class="icon-btn" title="Modifica task" aria-label="Modifica ${esc(t.title)}" onclick="editTask(${t.id},${t.project.id})">${hubIcon('edit')}</button>` : ''}
  </article>`;
}
function repoAttentionEntries(matching) {
  const rows = [], seen = new Set();
  const keyFor = (computerId, path) => (+computerId) + '|' + normRepoPath(path);
  const enrich = (rep, project, location) => {
    const d = rep && rep.data ? rep.data : null;
    if (!d || d.missing || d.error) return null;
    const unpushed = +(d.unpushed ?? d.ahead) || 0;
    const behind = +d.behind || 0;
    const staged = +d.staged || 0, unstaged = +d.unstaged || 0, untracked = +d.untracked || 0;
    const changes = staged + unstaged + untracked;
    const dirty = !!d.dirty || changes > 0;
    if (!unpushed && !dirty) return null;
    const has_diff_stats = d.additions !== undefined || d.deletions !== undefined;
    return {project, location, report:rep, data:d, unpushed, behind, staged, unstaged, untracked,
      changes, dirty, has_diff_stats, additions:+d.additions || 0, deletions:+d.deletions || 0};
  };
  for (const p of projects) {
    if (matching && !matching.has(p.id)) continue;
    for (const l of p.locations || []) {
      const rep = relayReportFor(l, 'git-status');
      if (!rep) continue;
      const key = keyFor(l.computer_id, l.folder);
      if (seen.has(key)) continue;
      seen.add(key);
      const row = enrich(rep, p, l);
      if (row) rows.push(row);
    }
  }
  for (const rep of relayReports) {
    if (rep.kind !== 'git-status' || !rep.path) continue;
    const key = keyFor(rep.computer_id, rep.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const computer = computers.find(c => +c.id === +rep.computer_id);
    const row = enrich(rep, null, {folder:rep.path, computer:computer?.name || 'Computer'});
    if (row) rows.push(row);
  }
  const label = row => row.project ? row.project.name : normRepoPath(row.location.folder).split('/').pop();
  return rows.sort((a,b) =>
    Number(!!b.report.local_relay) - Number(!!a.report.local_relay) ||
    b.unpushed - a.unpushed ||
    b.changes - a.changes ||
    label(a).localeCompare(label(b)));
}
function repoAttentionChanges(row) {
  const details = [];
  if (row.staged) details.push(row.staged + ' in staging');
  if (row.unstaged) details.push(row.unstaged + ' modificati');
  if (row.untracked) details.push(row.untracked + ' nuovi');
  if (row.has_diff_stats) {
    const title = [details.join(' · '), row.additions + ' righe aggiunte', row.deletions + ' righe eliminate'].filter(Boolean).join(' · ');
    return `<span class="repo-diff" title="${esc(title)}"><b class="add">+${row.additions}</b><b class="del">-${row.deletions}</b></span>`;
  }
  return row.dirty ? `<span class="git-badge warn" role="img" aria-label="Modifiche presenti; righe non disponibili" title="Modifiche presenti; righe non disponibili${details.length ? ' · ' + esc(details.join(' · ')) : ''}">${hubIcon('warning')}</span>` : '';
}
function repoAttentionBadges(row) {
  return (row.unpushed ? `<span class="git-badge sync" title="${row.unpushed} commit presenti in locale ma non sui remote" aria-label="${row.unpushed} commit non pushati">↑${row.unpushed}</span>` : '') +
    (row.behind ? `<span class="git-badge muted" title="Il remote ha commit che mancano in locale" aria-label="${row.behind} commit da remoto">↓${row.behind}</span>` : '');
}
function repoDivergence(project) {
  if (!project) return '';
  const states = (project.locations || []).map(location => {
    const data = relayReportFor(location, 'git-status')?.data;
    return {computer: location.computer_id, branch: data?.branch, hash: data?.last_hash};
  }).filter(x => x.computer && x.branch && x.hash);
  for (let i = 0; i < states.length; i++) for (let j = i + 1; j < states.length; j++) {
    const a = states[i], b = states[j];
    if (+a.computer !== +b.computer && a.branch === b.branch && a.branch !== 'HEAD' && a.hash !== b.hash) return 'Stesso branch su macchine diverse con commit differenti; verifica prima di unire';
  }
  return '';
}
function repoAttentionRow(row) {
  const divergence = repoDivergence(row.project);
  const live = !!row.report.local_relay && relayOnline;
  const branch = row.data.branch ? `<span class="repo-branch">${hubIcon('branch')}<span>${esc(row.data.branch)}</span></span>` : '';
  const seen = row.report.observed_at || row.report.received_at;
  const fallbackName = normRepoPath(row.location.folder).split('/').pop() || row.location.folder;
  const title = row.project
    ? `<button type="button" onclick="detail(${row.project.id})">${esc(row.project.name)}</button>`
    : `<strong>${esc(fallbackName)}</strong>`;
  const source = live ? 'relay locale live' : (row.report.local_relay ? 'ultimo relay locale' : 'snapshot server');
  return `<article class="repo-attention-card${live ? ' live' : ''}">
    <div class="repo-card-top"><div class="repo-card-title">${title}<span>${esc(row.location.computer || 'Computer')}</span></div><small class="repo-card-seen">${esc(source)} · visto ${esc(relTime(seen))}</small></div>
    <div class="repo-card-path mono" title="${esc(row.location.folder)}">${esc(row.location.folder)}</div>
    <div class="repo-card-meta">${branch}${repoAttentionChanges(row)}${repoAttentionBadges(row)}${divergence ? `<span class="git-badge warn" role="img" aria-label="${esc(divergence)}" title="${esc(divergence)}">${hubIcon('warning')}</span>` : ''}</div>
  </article>`;
}
let attentionRows = [];
let attentionQuery = '';
function attentionSearchText(row) {
  return [row.project?.name, row.project?.description, row.project?.repo_url,
    row.location?.computer, row.location?.folder, row.data?.branch, row.data?.upstream,
    row.data?.last_commit].filter(Boolean).join(' ').toLocaleLowerCase();
}
function repoAttentionFilter(rows) {
  const query = attentionQuery.trim().toLocaleLowerCase();
  return query ? rows.filter(row => attentionSearchText(row).includes(query)) : rows;
}
function attentionSearchInput(id) {
  return `<label class="repo-attention-search">${hubIcon('search')}<input id="${id}" type="search" placeholder="Filtra per progetto, computer o branch" value="${esc(attentionQuery)}" autocomplete="off" aria-label="Filtra repository da allineare" oninput="setAttentionQuery(this)"></label>`;
}
function setAttentionQuery(input) {
  attentionQuery = input.value;
  const inPage = !!input.closest('#listPage');
  if (inPage) showAttentionPage(); else render();
  const next = document.querySelector(inPage ? '#attentionPageSearch' : '#attentionSearch');
  if (next) {
    next.focus();
    next.setSelectionRange(next.value.length, next.value.length);
  }
}
function showAttentionPage() {
  const rows = repoAttentionFilter(attentionRows);
  const query = attentionQuery.trim();
  const summary = query
    ? `${rows.length} risultati per “${esc(query)}”`
    : `${rows.length} repository con modifiche o commit da inviare.`;
  showListPage('Repository da allineare', `${attentionSearchInput('attentionPageSearch')}<p class="sub">${summary}</p><div class="repo-attention-list">${rows.map(repoAttentionRow).join('') || '<p class="hub-empty">' + (query ? 'Nessun repository corrisponde alla ricerca.' : 'Nessun repository da allineare.') + '</p>'}</div>`);
}
function repoAttentionSection(rows) {
  attentionRows = rows;
  const hasReports = projects.some(p => (p.locations || []).some(l => {
    const rep = relayReportFor(l, 'git-status');
    return rep && rep.data && !rep.data.missing && !rep.data.error;
  }));
  if (!rows.length && !hasReports) return '';
  const filtered = repoAttentionFilter(rows);
  const query = attentionQuery.trim();
  const liveCount = rows.filter(row => row.report.local_relay && relayOnline).length;
  const summary = rows.length
    ? (query ? `${filtered.length} risultati per “${esc(query)}” · ` : '') + rows.length + ' repository con commit non pushati o modifiche non committate'
    : 'Nessun repository con commit non pushati o modifiche non committate';
  return `<section class="repo-attention"><div class="hub-section-head repo-attention-head"><div><h2>Repository da allineare</h2><p>${summary}</p></div><div class="repo-attention-tools">${attentionSearchInput('attentionSearch')}<span class="relay-state${liveCount ? ' online' : ''}">${liveCount ? 'relay locale attivo' : 'dati dal server'}</span></div></div>
    <div class="repo-attention-list">${filtered.slice(0, 4).map(repoAttentionRow).join('') || '<p class="hub-empty">' + (query ? 'Nessun repository corrisponde alla ricerca.' : 'Tutti i repository osservati sono allineati al proprio remote.') + '</p>'}</div>${filtered.length > 4 ? `<button type="button" class="text-button repo-more-button" onclick="showAttentionPage()">Mostra tutti i ${filtered.length} repository →</button>` : ''}
  </section>`;
}
function renderHome(host, tasks, matching, prefs) {
  const today = isoToday(), week = isoAfter(7);
  const open = tasks.filter(t => !+t.done);
  const windows = [
    ['late','Scaduti', open.filter(t => t.due_date && t.due_date < today)],
    ['today','Oggi', open.filter(t => t.due_date === today)],
    ['week','Prossimi 7 giorni', open.filter(t => t.due_date > today && t.due_date <= week)]
  ];
  const selected = windows.find(([key]) => key === agendaFilter);
  const urgent = windows.flatMap(([, , rows]) => rows);
  const queue = selected ? selected[2] : agendaFilter === 'all' ? open : agendaFilter === 'undated' ? open.filter(t => !t.due_date) : urgent;
  const agenda = queue.filter(t => matching.has(t.project.id) && (!agendaPriority || t.priority === agendaPriority)).sort((a,b) =>
    (a.due_date || '9999').localeCompare(b.due_date || '9999') || Number(b.priority === 'high') - Number(a.priority === 'high'));
  const pins = prefs.pins || [];
  const shortlist = projects.filter(p => matching.has(p.id)).sort((a,b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id))).slice(0, 4);
  const max = Math.max(1, ...windows.map(([, , rows]) => rows.length));
  const attention = repoAttentionEntries(null);
  host.innerHTML = `${repoAttentionSection(attention)}<div class="command-layout">
    <section class="command-agenda"><div class="hub-section-head"><div><h2>Da fare</h2><p>${open.length} task aperti nei progetti a cui hai accesso</p></div>
      <label class="priority-filter">Priorità <select id="agendaPriority"><option value="">Tutte</option>${Object.entries(PRIORITY).map(([value,label]) => `<option value="${value}" ${value === agendaPriority ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    </div>
      <div class="agenda-tabs" role="group" aria-label="Scadenze">
        ${[['due','Entro 7 giorni'], ...windows, ['undated','Senza data'], ['all','Tutti']].map(([key,label]) => `<button type="button" aria-pressed="${key === agendaFilter}" onclick="setAgenda('${key}')">${label}${key === 'late' && windows[0][2].length ? ` <b class="urgent">${windows[0][2].length}</b>` : ''}</button>`).join('')}
      </div>
      <div class="agenda-list">${agenda.slice(0,agendaLimit).map(agendaRow).join('') || '<p class="hub-empty">Nessun task con questi criteri. Seleziona Tutti per vedere anche quelli senza scadenza.</p>'}</div>
      ${agenda.length > agendaLimit ? '<button class="text-button" type="button" onclick="agendaLimit+=8;render()">Mostra altri task</button>' : ''}
    </section>
    <aside class="command-side">
      ${prefs.chart === false ? '<button class="text-button" type="button" onclick="hubSet(\'chart\',true)">Mostra scadenze</button>' : `<section class="deadline-chart"><div class="hub-section-head"><h2>Scadenze</h2><button class="text-button" type="button" onclick="hubSet('chart',false)">Nascondi</button></div>
      ${windows.map(([key,label,rows]) => `<button type="button" class="chart-row ${key}" onclick="setAgenda('${key}')"><span>${label}</span><span class="chart-track"><i style="width:${rows.length / max * 100}%"></i></span><b>${rows.length}</b></button>`).join('')}</section>`}
      <section class="resume-projects"><div class="hub-section-head"><h2>Riprendi un progetto</h2><button class="icon-btn" title="Tutti i progetti" aria-label="Tutti i progetti" onclick="activateView('projects')">${hubIcon('arrow')}</button></div>
        ${shortlist.map(p => `<div class="resume-row"><button type="button" onclick="detail(${p.id})">${hubIcon('folder')}<span>${esc(p.name)}</span></button><button type="button" class="icon-btn pin-control" aria-pressed="${pins.includes(p.id)}" aria-label="${pins.includes(p.id) ? 'Sblocca' : 'Fissa'} ${esc(p.name)}" onclick="togglePin(${p.id})">${hubIcon('pin')}</button></div>`).join('') || '<p class="hub-empty">Nessun progetto da mostrare.</p>'}
      </section>
    </aside></div>`;
  $('#agendaPriority').onchange = e => {
    agendaPriority = e.target.value;
    agendaLimit = 8;
    render();
    $('#agendaPriority').focus();
  };
}
function render() {
  const host = $('#projectGrid');
  const view = currentView;
  const prefs = hubPrefs();
  const query = $('#search').value.trim().toLocaleLowerCase();
  const state = $('#filter').value;
  const matches = p => [p.name, p.description, p.repo_url, ...(p.locations || []).flatMap(l => [l.computer,l.folder]), ...(p.tasks || []).map(t => t.title)]
    .some(value => String(value ?? '').toLocaleLowerCase().includes(query));
  const list = projects.filter(p => matches(p) && (view !== 'projects' || state === 'all' || p.status === state));
  const title = {overview:'Spazio di lavoro',projects:'Progetti',map:'Mappa',ports:'Porte',agents:'Relays',aiagents:'Agenti AI'}[view];
  $('#pageTitle').textContent = title;
  $('#greeting').textContent = title;
  $('#fleetLine').textContent = {
    overview:'Scadenze, attività e progetti da riprendere.',
    projects:'Cerca per nome, task, repository o percorso.',
    map:'Esplora le associazioni tra progetti e macchine.',
    ports:'Tutte le associazioni macchina, progetto e porta di sviluppo.',
    agents:'Macchine registrate e stato dei loro relay.',
    aiagents:'Collega agenti AI alle tue macchine.'
  }[view];
  $('#navCount').textContent = projects.length;
  $('.section-head').hidden = view === 'map' || view === 'ports' || view === 'agents' || view === 'aiagents';
  $('.filters').hidden = view !== 'projects';
  $('#projectSort').hidden = view !== 'projects';
  $('#quickTaskBtn').hidden = view !== 'overview';
  $('.home-actions').hidden = view === 'map' || view === 'ports' || view === 'agents' || view === 'aiagents';
  if (view === 'map') { renderMap(); return; }
  if (view === 'ports') { renderPorts(host); return; }
  if (view === 'agents') { renderComputers(host, 0); return; }
  if (view === 'aiagents') { renderAiAgents(host); return; }
  if (view === 'overview') {
    const tasks = projects.flatMap(p => (p.tasks || []).map(t => ({...t, project:p})));
    renderHome(host, tasks, new Set(list.map(p => p.id)), prefs);
    return;
  }
  const pins = prefs.pins || [];
  const compact = !!prefs.compact;
  const sorted = sortKey === 'stamp' ? sortList(list) : sortList(list).sort((a,b) => Number(pins.includes(b.id)) - Number(pins.includes(a.id)));
  host.innerHTML = `<div class="catalog-head"><span>${sorted.length} di ${projects.length} progetti</span><button type="button" class="secondary" aria-pressed="${compact}" onclick="hubSet('compact',${!compact})">Vista compatta</button></div>
    <div class="hub-catalog ${compact ? 'dense' : ''}">${sorted.map(p => projectTile(p,pins,compact)).join('') || '<p class="hub-empty">Nessun progetto corrisponde alla ricerca.</p>'}</div>`;
}
