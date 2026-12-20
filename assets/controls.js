// Merge observed commit graphs by full object ID, retaining machine provenance.
function historyGraph(sources) {
  const commits = new Map(), refs = new Map(), machines = new Set();
  const known = new Set(sources.flatMap(s=>(s.data?.graph||[]).map(row=>row[0])));
  let partial = false;
  for (const {name,data} of sources) {
    machines.add(name);
    if (!data?.graph || data.truncated) partial = true;
    for (const [label,hash] of Object.entries(data?.branches || {})) {
      if (!refs.has(hash)) refs.set(hash,new Set());
      refs.get(hash).add(label);
    }
    const rows = data?.graph || (data?.commits || []).map(line => {
      const [id,date,author,labels,...subject] = line.split('|');
      const matches = [...known].filter(hash=>hash.startsWith(id));
      return [matches.length===1 ? matches[0] : id,[],date,author,subject.join('|'),labels];
    });
    for (const [id,parents,date,author,subject,labels] of rows) {
      if (!commits.has(id)) commits.set(id,{id,parents,date,author,subject,labels,seen:new Set(),children:0});
      commits.get(id).seen.add(name);
    }
  }
  for (const c of commits.values()) for (const id of c.parents) {
    if (commits.has(id)) commits.get(id).children++;
  }
  // Emit children before parents even when clocks disagree across machines.
  const ready = [...commits.values()].filter(c => !c.children);
  const lanes = [], rows = [];
  let width = 1;
  while (ready.length) {
    ready.sort((a,b) => a.date.localeCompare(b.date));
    const c = ready.pop();
    let lane = lanes.indexOf(c.id);
    if (lane < 0) { lane = lanes.indexOf(null); if (lane < 0) lane = lanes.length; }
    const before = lanes.slice();
    lanes[lane] = null;
    const edges = [];
    for (const id of c.parents) {
      const parent = commits.get(id);
      if (!parent) { partial = true; continue; }
      if (!--parent.children) ready.push(parent);
      let target = lanes.indexOf(id);
      if (target < 0) {
        target = lanes[lane] === null ? lane : lanes.indexOf(null);
        if (target < 0) target = lanes.length;
        lanes[target] = id;
      }
      edges.push(target);
    }
    width = Math.max(width,lanes.length);
    rows.push({c,lane,edges,before});
  }
  const x = n => 12 + n*17;
  const color = n => ['var(--blue)','var(--green)','var(--amber)','var(--red)'][n%4];
  const w = x(width);
  const branchList = [...refs].flatMap(([id,names]) => [...names].map(label => ({id,label})));
  return `<section class="history-panel"><div class="history-head"><h2>Git Tree</h2>
    <select aria-label="Vai al branch" onchange="jumpBranch(this)"><option value="">${branchList.length} branch</option>
    ${branchList.map(({id,label}) => `<option value="${esc(id)}" ${commits.has(id)?'':'disabled'}>${esc(label)}${commits.has(id)?'':' · fuori cronologia'}</option>`).join('')}</select>
    <button class="icon-btn" title="Chiudi albero" aria-label="Chiudi albero" onclick="this.closest('.history-panel').remove()">×</button></div>
    <p class="sub">${rows.length} commit · ${esc([...machines].join(' · '))}${partial ? ' · Cronologia parziale. Le macchine indicate sono quelle che hanno riportato il commit.' : ''}</p>
    <div class="history-scroll">${rows.map(({c,lane,edges,before}) => {
      const paths = before.map((id,i) => id ? `<path d="M${x(i)} 0V${i===lane?34:68}" stroke="${color(i)}"/>` : '').join('');
      const links = edges.map(i => `<path d="M${x(lane)} 34 C${x(lane)} 53 ${x(i)} 49 ${x(i)} 68" stroke="${color(i)}"/>`).join('');
      const labels = [...(refs.get(c.id)||[])].join(' · ') || c.labels;
      const seen = c.seen.size === machines.size ? 'Tutte' : [...c.seen].join(', ');
      return `<div class="history-row" data-commit="${esc(c.id)}"><svg width="${w}" height="68" fill="none" stroke-width="2">${paths}${links}<circle cx="${x(lane)}" cy="34" r="${c.parents.length>1?6:4}" fill="var(--panel)" stroke="${color(lane)}"/></svg>
        <div><strong title="${esc(c.subject)}">${c.parents.length>1?'Merge · ':''}${esc(c.subject)}</strong>
        <small>${esc(c.id.slice(0,8))} · ${esc(c.date.slice(0,10))} · ${esc(c.author)}</small>
        <span title="${esc(labels || '')}">${esc(labels || '')}</span></div>
        <b class="${c.seen.size===machines.size?'':'machine-change'}" title="Rilevato su ${esc([...c.seen].join(', '))}">${esc(seen)}</b></div>`;
    }).join('') || '<p>Nessun commit disponibile.</p>'}</div></section>`;
}
function jumpBranch(select) {
  for (const row of select.closest('section').querySelectorAll('[data-commit]')) {
    row.classList.toggle('chosen',row.dataset.commit === select.value);
    if (row.classList.contains('chosen')) row.scrollIntoView({block:'center'});
  }
}
async function showTree(id) {
  const p = projects.find(x => x.id === id);
  const sources = (p.locations || []).map(l => ({name:l.computer || String(l.computer_id),data:relayReportFor(l,'git-log')?.data}));
  if (!sources.length) return notice('Associa una cartella Git al progetto.',true);
  if (!sources.some(s => s.data)) {
    try { sources[0].data = await api('git-tree',{path:p.locations[0].folder}); }
    catch (e) { return notice(e.message,true); }
  }
  if (+$('#detailModal').dataset.projectId !== +id) return;
  $('#detail .history-panel')?.remove();
  $('#detail .project-layout').insertAdjacentHTML('beforebegin',historyGraph(sources));
  $('#detail .history-panel').scrollIntoView({block:'start'});
}

function activity(p) {
  let best = 0, label = 'Nessuna attività';
  function consider(value,reason) {
    const date = parseDate(value)?.getTime();
    if (date > best) { best = date; label = reason; }
  }
  if (p.updated_at !== p.created_at) consider(p.updated_at,'Progetto modificato');
  consider(p.activity_at,'Attività progetto');
  consider(p.commit_date,'Commit');
  for (const t of p.tasks || []) consider(t.updated_at || t.created_at,'Task');
  for (const l of p.locations || []) {
    const d = locationGitData(l);
    consider(d.commit_date,'Commit · ' + l.computer);
    consider(d.modified_at,'Modifiche · ' + l.computer);
    const log = relayReportFor(l,'git-log')?.data;
    if (log?.graph) for (const row of log.graph) consider(row[2],'Commit · ' + l.computer);
    else for (const row of log?.commits || []) consider(row.split('|')[1],'Commit · ' + l.computer);
  }
  return {best,label};
}
// Solo commit e modifiche ai file: ignora updated_at/activity_at e i task in PH.
function codeActivity(p) {
  let best = 0;
  const consider = value => { const t = parseDate(value)?.getTime(); if (t && t > best) best = t; };
  consider(p.commit_date);
  for (const l of p.locations || []) {
    const d = locationGitData(l);
    consider(d.commit_date);
    consider(d.modified_at);
    const log = relayReportFor(l,'git-log')?.data;
    if (log?.graph) for (const row of log.graph) consider(row[2]);
    else for (const row of log?.commits || []) consider(row.split('|')[1]);
  }
  return best;
}
function activityLine(p) {
  const {best,label} = activity(p);
  const age = (Date.now()-best)/86400000;
  return `<div class="activity-line ${age<1?'today':age<7?'week':''}">${hubIcon('clock')}<span>${esc(label)}</span>${best?`<time title="${new Date(best).toLocaleString('it-IT')}">${esc(relTime(new Date(best).toISOString()))}</time>`:''}</div>`;
}

function liveCookie() { return 'hub_live_' + currentUser.id; }
function alwaysLive() { return document.cookie.split('; ').includes(liveCookie()+'=1'); }
function setAlwaysLive(enabled) {
  document.cookie = liveCookie()+'='+(enabled?'1':'')+'; Path=/; Max-Age='+(enabled?31536000:0)+'; SameSite=Strict'+(location.protocol==='https:'?'; Secure':'');
  if (enabled) pollLocalRelay();
}
function livePreference() {
  return `<label class="live-choice"><input type="checkbox" onchange="setAlwaysLive(this.checked)" ${alwaysLive()?'checked':''}> Attiva sempre aggiornamento live su questa macchina</label>`;
}
function personalPage(page) {
  const host = $('#accountPage');
  if (!host.querySelector('.personal-nav')) {
    host.querySelector('.account-layout').insertAdjacentHTML('beforebegin',
      '<nav class="personal-nav" aria-label="Personale">'+['Profilo','Sicurezza','Preferenze','Attività','Dispositivi'].map((name,i)=>`<button onclick="personalPage(${i})">${name}</button>`).join('')+'</nav>');
    host.querySelector('.account-layout').insertAdjacentHTML('beforeend','<section class="account-section"></section><section class="account-section"></section>');
    host.querySelectorAll('.account-section')[1].append($('#logoutBtn'));
    $('#themeToggle').insertAdjacentHTML('afterend','<div id="personalLive"></div>');
  }
  host.dataset.page = page;
  host.querySelectorAll('.personal-nav button').forEach((el,i)=>el.setAttribute('aria-pressed',String(i===page)));
  const panels = host.querySelectorAll('.account-section');
  panels.forEach((el,i)=>el.hidden = i!==page);
  $('#personalLive').innerHTML = livePreference() + `<label class="live-choice"><input type="checkbox" onchange="hubSet('compact',this.checked)" ${hubPrefs().compact?'checked':''}> Vista compatta dei progetti</label>
    <label class="live-choice"><input type="checkbox" onchange="hubSet('chart',this.checked)" ${hubPrefs().chart!==false?'checked':''}> Mostra il grafico delle scadenze</label>`;
  panels[3].innerHTML = '<h2>Progetti recenti</h2>'+[...projects].sort((a,b)=>codeActivity(b)-codeActivity(a)).slice(0,8).map(p=>`<button class="personal-row" onclick="detail(${p.id})">${esc(p.name)}${activityLine(p)}</button>`).join('') + (projects.length?'':'Nessun progetto');
  panels[4].innerHTML = '<h2>Macchine e connessione</h2><p>'+esc(document.body.dataset.authority || location.origin)+'</p>'+computers.map(c=>`<button class="personal-row" onclick="activateView('map');selectMachine(${c.id})">${esc(c.name)}<small>${esc(relayTag(c,true).text)}</small></button>`).join('')+'<button class="secondary" onclick="activateView(\'agents\')">Gestisci relay</button>';
}

Object.assign(hubIcons,{
  save:'<path d="M2 2h10l2 2v10H2zM5 2v4h6V2M5 14V9h6v5"/>',
  refresh:'<path d="M14 6a6 6 0 1 0 0 4M14 2v4h-4"/>',
  share:'<circle cx="3" cy="8" r="2"/><circle cx="12" cy="3" r="2"/><circle cx="12" cy="13" r="2"/><path d="M5 7l5-3M5 9l5 3"/>',
  remove:'<path d="M2 4h12M6 4V2h4v2M4 4l1 10h6l1-10M7 7v4m2-4v4"/>',
  link:'<path d="M7 5l2-2a3 3 0 0 1 4 4l-2 2M5 7L3 9a3 3 0 0 0 4 4l2-2M6 10l4-4"/>',
  copy:'<rect x="6" y="6" width="8" height="8" rx="1"/><path d="M10 4V2H2v8h2"/>',
  task:'<rect x="2" y="2" width="12" height="12" rx="2"/><path d="m5 8 2 2 4-4"/>',
  fit:'<path d="M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4"/>',
  close:'<path d="M3 3l10 10M13 3 3 13"/>',
  compact:'<path d="M2 3h12M2 8h12M2 13h12"/>',
  file:'<path d="M3 1h7l3 3v11H3zM6 8h4m-4 3h4"/>'
});
const actionIcons = new Map([
  ['Salva','save'],['Salva progetto','save'],['Rimuovi','remove'],['Condividi','share'],['Modifica progetto','edit'],['Elimina','remove'],['Nuovo progetto','plus'],
  ['Nuovo task','task'],['Associa progetto','link'],['Copia installazione','copy'],['Registra computer','plus'],
  ['Aggiorna da repository','refresh'],['Git tree','git'],['Nuovo documento','file'],['Aggiungi','plus'],
  ['Centra','fit'],['Vista compatta','compact'],['Cronologia','clock'],['Adatta','fit'],
  ['Aggiungi collegamento','link'],['Associa un percorso','link'],['Rinomina','edit']
]);
function decorateAction(button) {
  if (button.closest('[contenteditable],.toastui-editor-defaultUI')) return;
  const text = button.textContent.trim().replace(/^＋\s*/,'');
  const label = button.getAttribute('aria-label') || button.title || text;
  const icon = button.matches('.detail-actions button,.detail-repo button,.home-actions button,.port-actions button,.computer-toolbar button,.map-intro button,.catalog-head button,.add-reveal,.doc-add,.quick-task button,[data-graph-action],.member-row button,#docSaveBtn,.form-actions .primary,#docHistoryBtn,#docZoomFit,[data-rename],[data-del]') ? actionIcons.get(text) : null;
  const symbol = icon || (button.matches('[aria-label],[title],.close,.icon-btn') && (text==='✎'?'edit':text==='×'?(label.startsWith('Rimuovi')||label.startsWith('Elimina')?'remove':'close'):null));
  if (symbol && label) {
    button.setAttribute('aria-label',label);
    button.classList.add('action-icon');
    button.innerHTML = hubIcon(symbol);
  }
  if (!button.title && label && (button.querySelector('svg') || button.hasAttribute('aria-label'))) button.title = label;
}
function decorate(root) {
  if (root.nodeType !== 1) return;
  if (root.matches('button')) decorateAction(root);
  root.querySelectorAll('button').forEach(decorateAction);
}
document.addEventListener('DOMContentLoaded',()=>{
  decorate(document.body);
  new MutationObserver(changes=>changes.forEach(change=>change.addedNodes.forEach(decorate)))
    .observe(document.body,{childList:true,subtree:true});
});

const contextBox = document.createElement('div');
contextBox.className = 'context-box';
function closeContext() { contextBox.remove(); }
document.addEventListener('contextmenu', event=>{
  closeContext();
  if (event.target.closest('input,textarea,a,[contenteditable]') || String(getSelection())) return;
  const node = event.target.closest('[data-project],[data-machine],[data-commit],.machine-repo');
  if (!node) return;
  const actions = [];
  if (node.dataset.project) {
    const p = projects.find(p=>+p.id===+node.dataset.project);
    if (!p) return;
    actions.push(['Apri progetto',()=>detail(p.id)],[hubPrefs().pins?.includes(p.id)?'Sblocca':'Fissa',()=>togglePin(p.id)]);
    if (p.locations?.length) actions.push(['Git Tree',()=>{detail(p.id);showTree(p.id);}]);
    if (['owner','editor'].includes(p.member_role)) actions.push(['Modifica',()=>editProject(p.id)]);
    if (p.member_role==='owner') actions.push(['Condividi',()=>shareProject(p.id)]);
  } else if (node.dataset.machine) {
    const id = +node.dataset.machine;
    if (!computers.some(c=>+c.id===id)) return;
    actions.push(['Mostra progetti',()=>showComputerProjects(id)],['Associa progetto',()=>moorToPort(id)],['Aggiorna relay',()=>updateRelay(id)]);
  } else {
    actions.push([node.dataset.commit?'Copia hash':'Copia percorso',()=>navigator.clipboard.writeText(node.dataset.commit || node.title).catch(()=>notice('Copia non disponibile',true))]);
    const tile = node.closest('[data-project]');
    if (tile) actions.push(['Apri progetto',()=>detail(+tile.dataset.project)]);
  }
  event.preventDefault();
  contextBox.replaceChildren();
  for (const [label,action] of actions) {
    const button = document.createElement('button');
    button.textContent = label;
    button.onclick = action;
    contextBox.append(button);
  }
  document.body.append(contextBox);
  contextBox.style.left = Math.max(0,Math.min(event.clientX,innerWidth-contextBox.offsetWidth-6))+'px';
  contextBox.style.top = Math.max(0,Math.min(event.clientY,innerHeight-contextBox.offsetHeight-6))+'px';
  contextBox.firstChild.focus();
});
document.addEventListener('click',closeContext);
window.addEventListener('scroll',closeContext,true);
document.addEventListener('keydown',e=>{
  if (e.key==='Escape' && contextBox.isConnected) { e.stopImmediatePropagation(); closeContext(); }
},true);
