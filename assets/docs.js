/* Documentazione di progetto — editor markdown (Toast UI, lazy-loaded)
   con versionamento implicito (ogni salvataggio) ed esplicito (tag). */
(function () {
    var state = {
        projectId: 0, project: null, docId: 0,
        rev: 0, hash: '', versions: [],
        dirty: false, saving: false, readOnly: false,
        editor: null, historyOpen: false, suppress: false
    };

    function el(id) { return document.getElementById(id); }
    function setStatus(text, cls) {
        var s = el('docStatus');
        if (!s) return;
        s.textContent = text;
        s.className = 'doc-status' + (cls ? ' ' + cls : '');
    }

    /* ---------- lazy-load Toast UI (assets locali, rispettano la CSP) ---------- */
    var tuiPromise = null;
    function loadTui() {
        if (tuiPromise) return tuiPromise;
        tuiPromise = new Promise(function (resolve, reject) {
            var l1 = document.createElement('link');
            l1.rel = 'stylesheet'; l1.href = 'assets/vendor/toastui-editor.min.css';
            var l2 = document.createElement('link');
            l2.rel = 'stylesheet'; l2.href = 'assets/vendor/toastui-editor-dark.min.css';
            document.head.append(l1, l2);
            var s = document.createElement('script');
            s.src = 'assets/vendor/toastui-editor-all.min.js';
            s.onload = function () { resolve(window.toastui); };
            s.onerror = function () { reject(new Error('Editor non caricato')); };
            document.body.append(s);
        });
        return tuiPromise;
    }

    /* ---------- callout colorati > [!tipo] + note [^n] (decorazioni ProseMirror) ---------- */
    var CALLOUTS = [
        { t: 'nota',       label: 'Nota',       bg: '#dbe5f1', fg: '#1f3864' },
        { t: 'attenzione', label: 'Attenzione', bg: '#fff2cc', fg: '#5f4300' },
        { t: 'ok',         label: 'OK',         bg: '#e2efda', fg: '#2f4d1a' },
        { t: 'errore',     label: 'Errore',     bg: '#fce4e4', fg: '#7a1010' },
        { t: 'formula',    label: 'Formula',    bg: '#f2f2f2', fg: '#333333' }
    ];
    var editor; // riferimento per i callback dei callout

    function calloutBtn() {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'callout-btn toastui-editor-toolbar-icons';
        b.style.cssText = 'background:none;font-size:15px;line-height:1';
        b.textContent = '❕';
        return b;
    }
    function calloutPopup() {
        var pop = document.createElement('div');
        pop.className = 'callout-popup';
        CALLOUTS.forEach(function (c) {
            var b = document.createElement('button');
            b.className = 'callout-opt';
            b.style.background = c.bg;
            b.style.color = c.fg;
            b.textContent = c.label;
            b.addEventListener('click', function () {
                applyCallout(c.t);
                if (editor && editor.eventEmitter) editor.eventEmitter.emit('closePopup');
            });
            pop.appendChild(b);
        });
        return pop;
    }
    function applyCallout(type) {
        if (editor.mode === 'markdown') { editor.insertText('> [!' + type + '] '); return; }
        var v = editor.wwEditor.view;
        if (!v) return;
        var $from = v.state.selection.$from, bq = null;
        for (var d = $from.depth; d >= 0; d--) {
            var n = $from.node(d);
            if (n && n.type && /block.?quote/i.test(n.type.name)) { bq = { n: n, pos: $from.before(d) }; break; }
        }
        if (bq) {
            var found = null;
            bq.n.descendants(function (node, pos) {
                if (found !== null) return false;
                if (!node.isText) return true;
                var m = node.text.match(/\[!(\w+)\]/);
                if (m) { found = { at: bq.pos + 1 + pos + m.index, len: m[0].length }; return false; }
                return true;
            });
            if (found) v.dispatch(v.state.tr.insertText('[!' + type + ']', found.at, found.at + found.len));
            else v.dispatch(v.state.tr.insertText('[!' + type + '] ', bq.pos + 2));
        } else {
            v.dispatch(v.state.tr.insertText('[!' + type + '] ', $from.pos));
            editor.exec('blockQuote');
        }
        editor.focus();
    }
    function calloutPlugin(context) {
        if (!context.pmState || !context.pmView) return {};
        var Plugin = context.pmState.Plugin;
        var Decoration = context.pmView.Decoration;
        var DecorationSet = context.pmView.DecorationSet;
        function supWidget(label, cls) {
            var s = document.createElement('sup');
            s.className = cls; s.textContent = label;
            return s;
        }
        return {
            wysiwygPlugins: [function () {
                return new Plugin({
                    props: {
                        decorations: function (st) {
                            var decos = [];
                            var sel = st.selection;
                            st.doc.descendants(function (node, pos) {
                                var end = pos + node.nodeSize;
                                var inside = sel.from >= pos && sel.to <= end;
                                var m;
                                if (node.type.name === 'blockQuote' &&
                                    (m = node.textContent.match(/^\[!(\w+)\] ?/))) {
                                    decos.push(Decoration.node(pos, end,
                                        { class: 'callout callout-' + m[1].toLowerCase() }));
                                    if (!inside) {
                                        decos.push(Decoration.inline(pos + 2, pos + 2 + m[0].length,
                                            { style: 'display:none' }));
                                    }
                                }
                                if (node.isText && node.text.indexOf('[^') >= 0) {
                                    var re = /\[\^([^\]]+)\](:? ?)/g, fm;
                                    while ((fm = re.exec(node.text))) {
                                        var fpos = pos + fm.index;
                                        if (sel.from >= fpos && sel.to <= fpos + fm[0].length) continue;
                                        decos.push(Decoration.inline(fpos, fpos + fm[0].length,
                                            { style: 'display:none' }));
                                        decos.push(Decoration.widget(fpos,
                                            supWidget(fm[1], fm[2] ? 'fn-def' : 'fn-ref'),
                                            { key: 'fn' + fpos }));
                                    }
                                }
                            });
                            return DecorationSet.create(st.doc, decos);
                        }
                    }
                });
            }]
        };
    }

    /* ---------- zoom ---------- */
    var zoomFit = true, zoomLevel = 1;
    var PAGE_W = 816 + 168;
    function applyZoom() {
        var t = document.querySelector('#docEditor .toastui-editor-main');
        if (!t) return;
        var w = t.clientWidth || document.querySelector('.doc-body').clientWidth;
        var z = zoomFit ? (w < 720 ? 1 : Math.min(1.6, w / PAGE_W)) : zoomLevel;
        t.style.zoom = z;
        var l = el('docZoomLabel');
        if (l) l.textContent = Math.round(z * 100) + '%';
    }
    function setZoom(z) {
        zoomFit = false;
        zoomLevel = Math.min(2.5, Math.max(0.4, z));
        applyZoom();
    }

    /* ---------- switch Pagina / Codice ---------- */
    function currentView() {
        return editor.mode === 'markdown' ? editor.mdEditor.view : editor.wwEditor.view;
    }
    function switchMode(mode) {
        if (editor.mode === mode) return;
        var norm = function (s) {
            s = s.replace(/\s+/g, ' ').replace(/[*_~`]/g, '').trim();
            s = s.replace(/^\[!?\w+\]\s*/, '');
            return s.replace(/^[\s#>\-+*\[\]()!]+/, '');
        };
        var isHead = function (n) {
            return n.type.name === 'heading' || /^\s*#{1,6}\s/.test(n.textContent);
        };
        var v = currentView(), anchor = null;
        if (v) {
            var pos = v.state.selection.from;
            v.state.doc.forEach(function (n, o, i) {
                if (anchor === null && pos >= o && pos < o + n.nodeSize) {
                    anchor = { i: i, off: pos - o, head: isHead(n), txt: norm(n.textContent).slice(0, 40) };
                }
            });
        }
        editor.changeMode(mode);
        setTimeout(function () {
            var nv = currentView();
            if (!nv || !anchor) return;
            var target = null, tsize = 2, firstHit = null;
            nv.state.doc.forEach(function (n, o, i) {
                if (!anchor.txt || norm(n.textContent).indexOf(anchor.txt) !== 0) return;
                if (firstHit === null) firstHit = { o: o, s: n.nodeSize };
                if (target === null && isHead(n) === anchor.head) { target = o; tsize = n.nodeSize; }
            });
            if (target === null && firstHit) { target = firstHit.o; tsize = firstHit.s; }
            if (target === null) nv.state.doc.forEach(function (n, o, i) {
                if (target === null && anchor.txt && norm(n.textContent).indexOf(anchor.txt) >= 0) { target = o; tsize = n.nodeSize; }
            });
            if (target === null) nv.state.doc.forEach(function (n, o, i) {
                if (i === anchor.i) { target = o; tsize = n.nodeSize; }
            });
            if (target !== null) {
                var caretPos = Math.min(target + 1 + anchor.off, target + tsize - 1);
                var scrollTo = function () {
                    try {
                        nv.dispatch(nv.state.tr.setSelection(
                            nv.state.selection.constructor.create(nv.state.doc, caretPos)));
                        var d = nv.domAtPos(caretPos);
                        var node = d.node.nodeType === 3 ? d.node.parentElement : d.node;
                        node.scrollIntoView({ block: 'center' });
                    } catch (e) {}
                };
                scrollTo();
                setTimeout(scrollTo, 500);
            }
        }, 450);
        applyZoom();
    }

    /* ---------- anchor interni #slug → heading (stessa logica di pandoc) ---------- */
    function slug(s) {
        return s.trim().toLowerCase()
            .replace(/^\d+(\.\d+)*\.?\s+/, '')
            .replace(/[^\p{L}\p{N}\s-]/gu, '')
            .replace(/\s+/g, '-');
    }
    function bindAnchorScroll() {
        el('docEditor').addEventListener('click', function (e) {
            var a = e.target.closest('a[href^="#"]');
            if (!a || editor.mode !== 'wysiwyg') return;
            e.preventDefault();
            var target = decodeURIComponent(a.getAttribute('href').slice(1));
            var occ = 0, m = target.match(/-(\d+)$/);
            if (m) { occ = +m[1]; target = target.slice(0, -m[0].length); }
            var heads = document.querySelectorAll(
                '#docEditor .toastui-editor-ww-container h1,#docEditor .toastui-editor-ww-container h2,' +
                '#docEditor .toastui-editor-ww-container h3,#docEditor .toastui-editor-ww-container h4,' +
                '#docEditor .toastui-editor-ww-container h5,#docEditor .toastui-editor-ww-container h6');
            var seen = 0;
            for (var i = 0; i < heads.length; i++) {
                if (heads[i].offsetParent === null) continue;
                if (slug(heads[i].textContent) !== target) continue;
                if (seen++ === occ) {
                    heads[i].scrollIntoView({ behavior: 'smooth', block: 'start' });
                    heads[i].classList.add('anchor-flash');
                    setTimeout(function (h) { h.classList.remove('anchor-flash'); }, 1600, heads[i]);
                    break;
                }
            }
        });
    }

    /* ---------- larghezze immagini da alt "w=NN" ---------- */
    function fixImgWidths() {
        document.querySelectorAll('#docEditor img[alt^="w="]').forEach(function (img) {
            var w = parseInt(img.alt.slice(2), 10);
            if (w > 0 && w <= 100) img.style.width = w + '%';
        });
    }

    /* ---------- salvataggio versionato ---------- */
    function saveDoc() {
        if (state.saving || !state.docId || state.readOnly) return;
        state.saving = true;
        setStatus('salvataggio…');
        var content = editor.getMarkdown();
        api('document-save', { document_id: state.docId, content: content, base_rev: state.rev })
            .then(function (x) {
                if (x.conflict) {
                    setStatus('esiste una versione più recente', 'error');
                    state.dirty = true;
                    return uiConfirm({
                        title: 'Conflitto di versione',
                        message: 'Il documento è stato salvato da un\'altra sessione (rev ' + x.rev + '). Ricaricare la versione più recente? Le modifiche locali andranno perse.',
                        confirm: 'Ricarica', danger: true
                    }).then(function (ok) { if (ok) reloadCurrentDoc(); });
                }
                state.rev = x.rev;
                if (x.hash) state.hash = x.hash;
                if (!x.unchanged) {
                    state.dirty = false;
                    refreshVersions();
                }
                setStatus('salvato · rev ' + state.rev + (x.hash ? ' · ' + x.hash : ''), 'saved');
            })
            .catch(function (e) { setStatus(e.message, 'error'); })
            .finally(function () { state.saving = false; });
    }
    // autosave periodico in stile Google Docs
    setInterval(function () {
        if (state.dirty && !state.saving && !state.readOnly) saveDoc();
    }, 6000);

    function refreshVersions() {
        if (!state.docId) return;
        api('document', { document_id: state.docId }).then(function (x) {
            if (!x.ok) return;
            state.rev = x.rev; state.hash = x.hash; state.versions = x.versions || [];
            renderVersions();
            var m = el('docMeta');
            if (m) m.textContent = state.projectId + ' · rev ' + x.rev +
                (x.hash ? ' · ' + x.hash : '') + ' · ' + state.versions.length + ' versioni';
        }).catch(function () {});
    }

    /* ---------- cronologia versioni ---------- */
    function renderVersions() {
        var host = el('docVersions');
        if (!host) return;
        host.innerHTML = state.versions.map(function (v) {
            return '<div class="doc-ver">' +
                '<div class="doc-ver-main"><b>rev ' + v.rev + '</b>' +
                (v.tag ? ' <span class="doc-tag">' + esc(v.tag) + '</span>' : '') +
                ' <code>' + esc(v.hash) + '</code></div>' +
                '<small>' + esc(v.author || '—') + ' · ' + esc(fmtDate(v.created_at)) + ' · ' + esc(relTime(v.created_at)) + '</small>' +
                '<div class="doc-ver-actions">' +
                (state.readOnly ? '' :
                    '<button type="button" class="text-button" data-tag="' + v.rev + '">Tag</button>' +
                    '<button type="button" class="text-button" data-restore="' + v.rev + '">Ripristina</button>') +
                '</div></div>';
        }).join('') || '<p class="sub">Nessuna versione.</p>';
        host.querySelectorAll('[data-tag]').forEach(function (b) {
            b.onclick = function () { tagVersion(+b.dataset.tag); };
        });
        host.querySelectorAll('[data-restore]').forEach(function (b) {
            b.onclick = function () { restoreVersion(+b.dataset.restore); };
        });
    }
    function toggleHistory() {
        state.historyOpen = !state.historyOpen;
        var p = el('docHistory');
        if (p) p.hidden = !state.historyOpen;
        var b = el('docHistoryBtn');
        if (b) b.classList.toggle('active', state.historyOpen);
        if (state.historyOpen) renderVersions();
    }
    async function tagVersion(rev) {
        var cur = (state.versions.find(function (v) { return v.rev === rev; }) || {}).tag || '';
        var v = await uiPrompt({
            title: 'Tag versione',
            message: 'Nome per la revisione ' + rev + ' (lascia vuoto per rimuovere).',
            fields: [{ name: 'tag', label: 'Tag', value: cur, placeholder: 'es. v1.0, bozza, release' }]
        });
        if (v === null || v === undefined) return;
        var tag = (typeof v === 'string' ? v : v.tag || '').trim();
        try {
            await api('document-tag', { document_id: state.docId, rev: rev, tag: tag });
            notice(tag ? 'Tag "' + tag + '" assegnato alla rev ' + rev : 'Tag rimosso');
            refreshVersions();
            if (state.projectId) loadDocList(state.projectId);
        } catch (e) { notice(e.message, true); }
    }
    async function restoreVersion(rev) {
        var ok = await uiConfirm({
            title: 'Ripristinare la revisione ' + rev + '?',
            message: 'Verrà creata una nuova versione con il contenuto della rev ' + rev + '. La cronologia resta intatta.',
            confirm: 'Ripristina'
        });
        if (!ok) return;
        try {
            var x = await api('document-restore', { document_id: state.docId, rev: rev });
            notice('Versione ripristinata come rev ' + x.rev);
            await reloadCurrentDoc();
        } catch (e) { notice(e.message, true); }
    }
    function reloadCurrentDoc() {
        if (state.docId) openProjectDoc(state.docId, state.projectId);
    }

    /* ---------- struttura della pagina ---------- */
    function renderDocShell() {
        el('docModal').innerHTML =
            '<button type="button" class="back-button" id="docBack">← Torna al progetto</button>' +
            '<div class="doc-home" id="docHome"></div>' +
            '<div class="doc-editor-view" id="docEditorView" hidden>' +
            '<div class="doc-head">' +
            '<div class="doc-head-main"><p class="sub doc-crumb"><button type="button" class="text-button" id="docCrumb">← Documenti</button></p>' +
            '<h1 id="docTitle"></h1><p class="sub" id="docMeta"></p></div>' +
            '<div class="doc-actions">' +
            '<div class="doc-mode" role="tablist">' +
            '<button class="doc-mode-btn active" data-mode="wysiwyg" type="button">Pagina</button>' +
            '<button class="doc-mode-btn" data-mode="markdown" type="button">Codice</button></div>' +
            '<div class="zoom-ctl">' +
            '<button type="button" id="docZoomOut" title="Riduci">−</button>' +
            '<span id="docZoomLabel">100%</span>' +
            '<button type="button" id="docZoomIn" title="Aumenta">+</button>' +
            '<button type="button" id="docZoomFit" title="Adatta">Adatta</button></div>' +
            '<button type="button" class="secondary" id="docHistoryBtn">Cronologia</button>' +
            '<span id="docStatus" class="doc-status"></span>' +
            '<button type="button" class="primary" id="docSaveBtn">Salva</button>' +
            '</div></div>' +
            '<div class="doc-body">' +
            '<div id="docEditor"></div>' +
            '<aside id="docHistory" hidden><div class="doc-history-head"><strong>Cronologia</strong><button type="button" id="docHistoryClose" aria-label="Chiudi">×</button></div><div id="docVersions"></div></aside>' +
            '</div></div>';
        el('docBack').onclick = closeDocs;
        el('docCrumb').onclick = function () { teardownEditor(); renderDocHome(); };
        el('docEditorView').querySelectorAll('.doc-mode-btn').forEach(function (b) {
            b.onclick = function () {
                el('docEditorView').querySelectorAll('.doc-mode-btn').forEach(function (x) { x.classList.remove('active'); });
                b.classList.add('active');
                switchMode(b.dataset.mode);
            };
        });
        el('docZoomIn').onclick = function () { setZoom(zoomLevel >= 1 ? zoomLevel + 0.1 : zoomLevel + 0.05); };
        el('docZoomOut').onclick = function () { setZoom(zoomLevel - (zoomLevel > 1 ? 0.1 : 0.05)); };
        el('docZoomFit').onclick = function () { zoomFit = true; applyZoom(); };
        el('docZoomLabel').addEventListener('dblclick', function () { zoomFit = true; applyZoom(); });
        el('docHistoryBtn').onclick = toggleHistory;
        el('docHistoryClose').onclick = toggleHistory;
        el('docSaveBtn').onclick = function () { if (state.dirty) saveDoc(); else setStatus('nessuna modifica', ''); };
        document.addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && state.docId) {
                e.preventDefault();
                saveDoc();
            }
        });
        if (window.ResizeObserver) {
            new ResizeObserver(applyZoom).observe(el('docEditorView'));
        }
        window.addEventListener('resize', applyZoom);
    }

    /* ---------- home: elenco documenti del progetto ---------- */
    function renderDocHome() {
        var host = el('docHome');
        var p = state.project;
        var canEdit = p && ['owner', 'editor'].includes(p.member_role);
        host.innerHTML =
            '<h1>Documentazione</h1>' +
            '<p class="sub">' + esc(p ? p.name : '') + ' · documenti markdown versionati</p>' +
            '<div id="docRows" class="doc-rows"><p class="sub">Caricamento…</p></div>' +
            (canEdit ? '<button type="button" class="doc-new" id="docNewBtn"><span class="doc-new-icon">' + hubIcon('plus') + '</span><span class="doc-new-text"><b>Nuovo documento</b><small>Markdown versionato · autosalvataggio</small></span></button>' : '');
        el('docEditorView').hidden = true;
        el('docHome').hidden = false;
        if (canEdit) el('docNewBtn').onclick = newProjectDocFromModal;
        loadDocRows();
    }
    async function loadDocRows() {
        var host = el('docRows');
        if (!host || !state.projectId) return;
        try {
            var docs = await api('documents', { project_id: state.projectId });
            var p = state.project;
            var canEdit = p && ['owner', 'editor'].includes(p.member_role);
            host.innerHTML = docs.length ? docs.map(function (d) {
                return '<div class="doc-row">' +
                    '<button type="button" class="doc-open" data-doc="' + d.id + '">' +
                    '<b>' + esc(d.title) + '</b>' +
                    '<small>' + d.revs + ' versioni' + (d.latest_tag ? ' · tag ' + esc(d.latest_tag) : '') + ' · ' + esc(relTime(d.updated_at)) + '</small></button>' +
                    (canEdit ? '<span class="doc-row-actions">' +
                        '<button type="button" class="icon-btn" data-rename="' + d.id + '" title="Rinomina">✎</button>' +
                        '<button type="button" class="icon-btn" data-del="' + d.id + '" title="Elimina">×</button></span>' : '') +
                    '</div>';
            }).join('') : '<p class="sub">Nessun documento. Crea la specifica o la documentazione del progetto.</p>';
            host.querySelectorAll('.doc-open').forEach(function (b) {
                b.onclick = function () { openProjectDoc(+b.dataset.doc, state.projectId); };
            });
            host.querySelectorAll('[data-rename]').forEach(function (b) {
                b.onclick = function () { renameProjectDoc(+b.dataset.rename); };
            });
            host.querySelectorAll('[data-del]').forEach(function (b) {
                b.onclick = function () { deleteProjectDoc(+b.dataset.del); };
            });
        } catch (e) { host.innerHTML = '<p class="sub">' + esc(e.message) + '</p>'; }
    }

    async function newProjectDocFromModal() {
        var v = await uiPrompt({
            title: 'Nuovo documento',
            message: 'Titolo del documento (es. Specifica, Architettura, Note).',
            fields: [{ name: 'title', label: 'Titolo', placeholder: 'es. Specifica funzionale', required: true }]
        });
        if (v === null || v === undefined) return;
        var title = (typeof v === 'string' ? v : v.title || '').trim();
        if (!title) return notice('Inserisci un titolo.', true);
        try {
            var x = await api('document-create', { project_id: state.projectId, title: title });
            await loadDocRows();
            openProjectDoc(x.id, state.projectId);
        } catch (e) { notice(e.message, true); }
    }
    async function renameProjectDoc(docId) {
        var d = null;
        try {
            var x = await api('document', { document_id: docId });
            d = x.document;
        } catch (e) { return notice(e.message, true); }
        var v = await uiPrompt({
            title: 'Rinomina documento',
            fields: [{ name: 'title', label: 'Titolo', value: d.title, required: true }]
        });
        if (v === null || v === undefined) return;
        var title = (typeof v === 'string' ? v : v.title || '').trim();
        if (!title) return;
        try { await api('document-rename', { document_id: docId, title: title }); await loadDocRows(); if (state.docId === docId) el('docTitle').textContent = title; }
        catch (e) { notice(e.message, true); }
    }
    async function deleteProjectDoc(docId) {
        if (!await uiConfirm({ title: 'Eliminare il documento?', message: 'Tutte le versioni andranno perse. L’azione non può essere annullata.', confirm: 'Elimina', danger: true })) return;
        try {
            await api('document-delete', { document_id: docId });
            if (state.docId === docId) { teardownEditor(); renderDocHome(); }
            await loadDocRows();
            loadDocList(state.projectId);
        } catch (e) { notice(e.message, true); }
    }

    /* ---------- apertura documenti ---------- */
    function teardownEditor() {
        if (state.editor) { try { state.editor.destroy(); } catch (e) {} state.editor = null; }
        state.docId = 0; state.dirty = false; state.saving = false; state.historyOpen = false;
    }
    function closeDocs() {
        teardownEditor();
        el('docModal').classList.remove('open');
        var pid = state.projectId;
        state.projectId = 0; state.project = null;
        if (pid) detail(pid);
    }
    function destroyDocs() {
        teardownEditor();
        el('docModal').classList.remove('open');
        state.projectId = 0; state.project = null;
    }
    window.destroyDocs = destroyDocs;
    window.getDocumentLocation = () => ({projectId: state.projectId, docId: state.docId});

    // elenco nella vista dettaglio progetto (chiamata da app.js)
    async function loadDocList(pid) {
        var host = el('docList');
        if (!host) return;
        try {
            var docs = await api('documents', { project_id: pid });
            var p = projects.find(function (x) { return x.id === pid; });
            var canEdit = p && ['owner', 'editor'].includes(p.member_role);
            host.innerHTML = docs.length ? docs.map(function (d) {
                return '<div class="doc-row"><button type="button" class="doc-open" onclick="openProjectDoc(' + d.id + ',' + pid + ')">' +
                    '<b>' + esc(d.title) + '</b>' +
                    '<small>' + d.revs + ' versioni' + (d.latest_tag ? ' · tag ' + esc(d.latest_tag) : '') + ' · ' + esc(relTime(d.updated_at)) + '</small></button>' +
                    (canEdit ? '<span class="doc-row-actions">' +
                        '<button type="button" class="icon-btn" title="Rinomina" onclick="event.stopPropagation();renameProjectDoc(' + d.id + ')">✎</button>' +
                        '<button type="button" class="icon-btn" title="Elimina" onclick="event.stopPropagation();deleteProjectDoc(' + d.id + ')">×</button></span>' : '') +
                    '</div>';
            }).join('') : '<p class="sub">Nessun documento. Crea la specifica o la documentazione del progetto.</p>';
        } catch (e) { host.innerHTML = '<p class="sub">' + esc(e.message) + '</p>'; }
    }

    // nuovo documento dalla vista dettaglio
    async function newProjectDoc(pid) {
        var v = await uiPrompt({
            title: 'Nuovo documento',
            message: 'Titolo del documento (es. Specifica, Architettura, Note).',
            fields: [{ name: 'title', label: 'Titolo', placeholder: 'es. Specifica funzionale', required: true }]
        });
        if (v === null || v === undefined) return;
        var title = (typeof v === 'string' ? v : v.title || '').trim();
        if (!title) return notice('Inserisci un titolo.', true);
        try {
            await api('document-create', { project_id: pid, title: title });
            loadDocList(pid);
            openProjectDocs(pid);
        } catch (e) { notice(e.message, true); }
    }

    // vista documenti del progetto (galleria + editor)
    async function openProjectDocs(pid) {
        var p = projects.find(function (x) { return x.id === pid; });
        if (!p) return;
        $('#detailModal').classList.remove('open');
        state.projectId = pid; state.project = p;
        el('docModal').classList.add('open');
        $('#pageTitle').textContent = 'Documentazione · ' + p.name;
        window.scrollTo(0, 0);
        if (!el('docModal').dataset.ready) {
            renderDocShell();
            el('docModal').dataset.ready = '1';
        }
        renderDocHome();
    }

    // apertura di un singolo documento nell'editor
    async function openProjectDoc(docId, pid) {
        if (pid) { state.projectId = pid; state.project = projects.find(function (x) { return x.id === pid; }) || state.project; }
        $('#detailModal').classList.remove('open');
        el('docModal').classList.add('open');
        if (!el('docModal').dataset.ready) {
            renderDocShell();
            el('docModal').dataset.ready = '1';
        }
        el('docHome').hidden = true;
        el('docEditorView').hidden = false;
        setStatus('caricamento…');
        try {
            var x = await api('document', { document_id: docId });
            if (!x.ok) throw new Error('Documento non disponibile');
            state.docId = docId;
            state.projectId = x.document.project_id;
            state.project = projects.find(function (p) { return p.id === state.projectId; }) || state.project;
            state.readOnly = !state.project || !['owner', 'editor'].includes(state.project.member_role);
            state.rev = x.rev; state.hash = x.hash; state.versions = x.versions || [];
            el('docTitle').textContent = x.document.title;
            el('docMeta').textContent = x.document.project_id + ' · rev ' + x.rev +
                (x.hash ? ' · ' + x.hash : '') + ' · ' + x.versions.length + ' versioni';
            await loadTui();
            teardownEditorSoft();
            var dark = !document.body.classList.contains('light');
            editor = new toastui.Editor({
                el: el('docEditor'),
                initialEditType: 'wysiwyg',
                hideModeSwitch: true,
                previewStyle: 'tab',
                height: '100%',
                usageStatistics: false,
                toolbarItems: [
                    ['heading', 'bold', 'italic', 'strike'],
                    ['hr', 'quote'],
                    ['ul', 'ol', 'task'],
                    ['table', 'link', 'image'],
                    ['code', 'codeblock'],
                    [{ name: 'callout', tooltip: 'Callout colorato', el: calloutBtn(), popup: { body: calloutPopup(), className: 'callout-pop', style: { width: 'auto' } } }]
                ],
                plugins: [calloutPlugin],
                events: { change: function () {
                    if (state.suppress) return;
                    state.dirty = true;
                    setStatus('modifiche non salvate', 'dirty');
                } }
            });
            state.editor = editor;
            window.__docEditor = editor; // debug / automazione
            el('docEditor').classList.toggle('toastui-editor-dark', dark);
            el('docEditorView').classList.toggle('doc-readonly', state.readOnly);
            el('docSaveBtn').hidden = state.readOnly;
            state.suppress = true;
            editor.setMarkdown(x.content || '', false);
            setTimeout(function () { state.suppress = false; }, 300);
            bindAnchorScroll();
            setTimeout(fixImgWidths, 100);
            if (window.MutationObserver) {
                new MutationObserver(fixImgWidths).observe(el('docEditor'), { childList: true, subtree: true });
            }
            setStatus('rev ' + state.rev + (state.hash ? ' · ' + state.hash : ''), 'saved');
            setTimeout(applyZoom, 50);
            if (state.readOnly) setStatus('sola lettura', '');
        } catch (e) {
            setStatus(e.message, 'error');
        }
    }
    // come teardownEditor ma senza azzerare docId/rev (già impostati)
    function teardownEditorSoft() {
        if (state.editor) { try { state.editor.destroy(); } catch (e) {} state.editor = null; }
        state.dirty = false; state.saving = false;
    }

    /* ---------- beforeunload ---------- */
    window.addEventListener('beforeunload', function (e) {
        if (state.dirty && state.docId) { e.preventDefault(); e.returnValue = ''; }
    });

    // esporta per l'uso inline nelle viste
    window.openProjectDocs = openProjectDocs;
    window.openProjectDoc = openProjectDoc;
    window.closeDocs = closeDocs;
    window.newProjectDoc = newProjectDoc;
    window.renameProjectDoc = renameProjectDoc;
    window.deleteProjectDoc = deleteProjectDoc;
    window.loadDocList = loadDocList;
    window.__docSave = function () { saveDoc(); };
})();
