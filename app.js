'use strict';

/* ============================================================
   SUBJECT CONFIG
============================================================ */
const SUBJECTS = {
    physics:   { name: 'Physics',     icon: '⚛️', color: '#5b9cf6', chIcon: '📘' },
    chemistry: { name: 'Chemistry',   icon: '🧪', color: '#10d9a0', chIcon: '📗' },
    math:      { name: 'Mathematics', icon: '📐', color: '#ffb74d', chIcon: '📙' }
};

/* ============================================================
   INDEXEDDB LAYER
============================================================ */
const DB = {
    db: null,
    NAME: 'PCMStudyOrganizer',
    VER:  1,

    init() {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(this.NAME, this.VER);
            req.onupgradeneeded = e => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('chapters')) {
                    const ch = db.createObjectStore('chapters', { keyPath: 'id', autoIncrement: true });
                    ch.createIndex('subjectId', 'subjectId', { unique: false });
                }
                if (!db.objectStoreNames.contains('slides')) {
                    const sl = db.createObjectStore('slides', { keyPath: 'id', autoIncrement: true });
                    sl.createIndex('chapterId', 'chapterId', { unique: false });
                }
            };
            req.onsuccess = e => { this.db = e.target.result; resolve(); };
            req.onerror   = e => reject(e.target.error);
        });
    },

    _store(name, mode = 'readonly') {
        return this.db.transaction(name, mode).objectStore(name);
    },

    _p(req) {
        return new Promise((res, rej) => {
            req.onsuccess = () => res(req.result);
            req.onerror   = () => rej(req.error);
        });
    },

    get(store, id)       { return this._p(this._store(store).get(id)); },
    getAll(store)        { return this._p(this._store(store).getAll()); },
    add(store, data)     { return this._p(this._store(store, 'readwrite').add(data)); },
    put(store, data)     { return this._p(this._store(store, 'readwrite').put(data)); },
    del(store, id)       { return this._p(this._store(store, 'readwrite').delete(id)); },

    getAllByIndex(store, idx, val) {
        return this._p(this._store(store).index(idx).getAll(val));
    },

    /* --- Chapters --- */
    async getChapters(subjectId) {
        const all = await this.getAllByIndex('chapters', 'subjectId', subjectId);
        return all.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    },
    async addChapter(subjectId, name) {
        const ex = await this.getChapters(subjectId);
        return this.add('chapters', { subjectId, name, order: ex.length, createdAt: Date.now() });
    },
    async updateChapter(id, updates) {
        const ch = await this.get('chapters', id);
        return this.put('chapters', { ...ch, ...updates });
    },
    async deleteChapter(id) {
        const slides = await this.getAllByIndex('slides', 'chapterId', id);
        for (const s of slides) await this.del('slides', s.id);
        return this.del('chapters', id);
    },
    async reorderChapters(ids) {
        for (let i = 0; i < ids.length; i++) {
            const ch = await this.get('chapters', ids[i]);
            if (ch) await this.put('chapters', { ...ch, order: i });
        }
    },

    /* --- Slides --- */
    async getSlides(chapterId, type = null) {
        const all = await this.getAllByIndex('slides', 'chapterId', chapterId);
        const fil = type ? all.filter(s => s.type === type) : all;
        return fil.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    },
    async addSlide(chapterId, type, imageBlob, name = '') {
        const ex = await this.getSlides(chapterId, type);
        return this.add('slides', { chapterId, type, imageBlob, name, order: ex.length, createdAt: Date.now() });
    },
    async deleteSlide(id)       { return this.del('slides', id); },
    async reorderSlides(ids) {
        for (let i = 0; i < ids.length; i++) {
            const sl = await this.get('slides', ids[i]);
            if (sl) await this.put('slides', { ...sl, order: i });
        }
    }
};

/* ============================================================
   STATE
============================================================ */
const state = {
    subject:     null,
    chapterId:   null,
    tab:         'questions',
    uploadType:  'questions',
    pdfDoc:      null,
    pdfType:     'questions',   // which tab PDF was opened for
    selectedPages: new Set(),
    lbSlides:    [],
    lbIndex:     0,
    sortableChapters: null,
    sortableSlides:   null,
    objectURLs:  []             // to revoke on next render
};

/* ============================================================
   UTILITIES
============================================================ */
function showToast(msg, type = 'info', ms = 3200) {
    const c = document.getElementById('toast-container');
    const t = document.createElement('div');
    t.className = `toast ${type}`;
    const icons = { success: '✅', error: '❌', info: 'ℹ️' };
    t.innerHTML = `<span>${icons[type] || ''}</span><span>${msg}</span>`;
    c.appendChild(t);
    setTimeout(() => {
        t.style.animation = 'toastOut 0.25s ease forwards';
        setTimeout(() => t.remove(), 260);
    }, ms);
}

function showLoading(txt = 'Loading…') {
    document.getElementById('loading-text').textContent = txt;
    document.getElementById('loading-overlay').classList.remove('hidden');
}
function hideLoading() {
    document.getElementById('loading-overlay').classList.add('hidden');
}

function fmtBytes(b) {
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b/1024).toFixed(1)} KB`;
    return `${(b/1048576).toFixed(1)} MB`;
}

async function updateStorage() {
    try {
        if (!navigator.storage?.estimate) return;
        const { usage, quota } = await navigator.storage.estimate();
        const pct = Math.min(100, (usage / quota) * 100);
        document.getElementById('storage-fill').style.width = `${pct.toFixed(1)}%`;
        document.getElementById('storage-text').textContent  = `${fmtBytes(usage)} / ${fmtBytes(quota)}`;
    } catch(_) {}
}

function revokeOldURLs() {
    state.objectURLs.forEach(u => URL.revokeObjectURL(u));
    state.objectURLs = [];
}

/* ============================================================
   VIEW SWITCHING
============================================================ */
function setView(id) {
    document.querySelectorAll('.view').forEach(v => {
        v.classList.remove('active');
        v.style.display = 'none';
    });
    const v = document.getElementById(id);
    v.style.display = 'block';
    // Force reflow so animation triggers
    void v.offsetHeight;
    v.classList.add('active');
}

/* ============================================================
   NAVIGATION
============================================================ */
const Nav = {
    async showHome() {
        state.subject   = null;
        state.chapterId = null;
        document.querySelectorAll('.subject-btn').forEach(b => b.classList.remove('active'));
        document.getElementById('breadcrumb').classList.add('hidden');
        setView('view-home');
        await this._updateHomeCounts();
        await this._updateSidebarCounts();
    },

    async showSubject(sid) {
        state.subject   = sid;
        state.chapterId = null;

        // Sidebar active
        document.querySelectorAll('.subject-btn').forEach(b =>
            b.classList.toggle('active', b.dataset.subject === sid));

        // Breadcrumb
        this._breadcrumb([{ label: 'Home', fn: () => this.showHome() }, { label: SUBJECTS[sid].name }]);

        // Header
        document.getElementById('subject-title').textContent = `${SUBJECTS[sid].icon} ${SUBJECTS[sid].name}`;
        document.getElementById('subject-subtitle').textContent = 'Your chapters — drag to reorder';

        setView('view-subject');
        await this.renderChapters();
    },

    async showChapter(id) {
        state.chapterId = id;
        const ch = await DB.get('chapters', id);
        if (!ch) return;
        const sub = SUBJECTS[state.subject];

        this._breadcrumb([
            { label: 'Home',    fn: () => this.showHome() },
            { label: sub.name,  fn: () => this.showSubject(state.subject) },
            { label: ch.name }
        ]);

        document.getElementById('chapter-title').textContent    = ch.name;
        document.getElementById('chapter-subtitle').textContent = `${sub.name} · Questions & Solutions`;

        setView('view-chapter');
        await this.renderSlides();
    },

    _breadcrumb(items) {
        const bc = document.getElementById('breadcrumb');
        bc.classList.remove('hidden');
        bc.innerHTML = items.map((it, i) => {
            if (i < items.length - 1) {
                return `<span class="breadcrumb-item" onclick="(${it.fn.toString()})()">${it.label}</span><span class="breadcrumb-sep">›</span>`;
            }
            return `<span class="breadcrumb-current">${it.label}</span>`;
        }).join('');
    },

    async renderChapters() {
        const grid       = document.getElementById('chapter-grid');
        const noChapters = document.getElementById('no-chapters');
        const chapters   = await DB.getChapters(state.subject);

        grid.innerHTML = '';

        if (chapters.length === 0) {
            noChapters.classList.remove('hidden');
            grid.style.display = 'none';
        } else {
            noChapters.classList.add('hidden');
            grid.style.display  = 'grid';
        }

        const color   = SUBJECTS[state.subject].color;
        const chIcon  = SUBJECTS[state.subject].chIcon;

        for (const ch of chapters) {
            const qSlides = await DB.getSlides(ch.id, 'questions');
            const sSlides = await DB.getSlides(ch.id, 'solutions');

            const card = document.createElement('div');
            card.className   = 'chapter-card';
            card.dataset.id  = ch.id;
            card.style.color = color;
            card.innerHTML   = `
                <div class="chapter-drag-handle" title="Drag to reorder">⠿</div>
                <div class="chapter-card-actions">
                    <button class="icon-btn" title="Rename" onclick="event.stopPropagation();showRenameModal(${ch.id},${JSON.stringify(ch.name)})">✏️</button>
                    <button class="icon-btn danger" title="Delete" onclick="event.stopPropagation();confirmDeleteChapter(${ch.id},${JSON.stringify(ch.name)})">🗑️</button>
                </div>
                <span class="chapter-card-icon">${chIcon}</span>
                <div class="chapter-card-name">${escHtml(ch.name)}</div>
                <div class="chapter-card-meta">
                    <span class="chapter-card-badge">❓ ${qSlides.length} Q</span>
                    <span class="chapter-card-badge">✅ ${sSlides.length} Sol</span>
                </div>
            `;
            card.addEventListener('click', () => Nav.showChapter(ch.id));
            grid.appendChild(card);
        }

        // Sortable
        if (state.sortableChapters) state.sortableChapters.destroy();
        state.sortableChapters = Sortable.create(grid, {
            handle:      '.chapter-drag-handle',
            animation:   200,
            ghostClass:  'sortable-ghost',
            chosenClass: 'sortable-chosen',
            onEnd: async () => {
                const ids = [...grid.querySelectorAll('.chapter-card')].map(el => +el.dataset.id);
                await DB.reorderChapters(ids);
            }
        });

        await this._updateSidebarCounts();
    },

    async renderSlides() {
        revokeOldURLs();

        const grid     = document.getElementById('slide-grid');
        const noSlides = document.getElementById('no-slides');
        const slides   = await DB.getSlides(state.chapterId, state.tab);

        grid.innerHTML = '';

        // Update tab counts
        const qCount = (await DB.getSlides(state.chapterId, 'questions')).length;
        const sCount = (await DB.getSlides(state.chapterId, 'solutions')).length;
        document.getElementById('tab-count-questions').textContent = qCount;
        document.getElementById('tab-count-solutions').textContent = sCount;

        if (slides.length === 0) {
            noSlides.classList.remove('hidden');
            grid.style.display = 'none';
        } else {
            noSlides.classList.add('hidden');
            grid.style.display  = 'grid';
        }

        state.lbSlides = slides;

        for (let i = 0; i < slides.length; i++) {
            const sl  = slides[i];
            const url = URL.createObjectURL(sl.imageBlob);
            state.objectURLs.push(url);

            const item = document.createElement('div');
            item.className  = 'slide-item';
            item.dataset.id = sl.id;
            item.setAttribute('role', 'listitem');
            item.innerHTML  = `
                <div class="slide-drag-handle" title="Drag to reorder">⠿</div>
                <button class="slide-delete-btn" title="Delete slide" onclick="event.stopPropagation();confirmDeleteSlide(${sl.id})">🗑</button>
                <img src="${url}" alt="${escHtml(sl.name || `Slide ${i+1}`)}">
                <div class="slide-overlay">
                    <span class="slide-number">Slide ${i + 1}</span>
                    <span class="slide-name">${escHtml(sl.name || `Slide ${i+1}`)}</span>
                </div>
            `;
            item.addEventListener('click', e => {
                if (e.target.closest('.slide-delete-btn') || e.target.closest('.slide-drag-handle')) return;
                openLightbox(i);
            });
            grid.appendChild(item);
        }

        // Sortable
        if (state.sortableSlides) state.sortableSlides.destroy();
        state.sortableSlides = Sortable.create(grid, {
            handle:      '.slide-drag-handle',
            animation:   200,
            ghostClass:  'sortable-ghost',
            chosenClass: 'sortable-chosen',
            onEnd: async () => {
                const ids = [...grid.querySelectorAll('.slide-item')].map(el => +el.dataset.id);
                await DB.reorderSlides(ids);
                state.lbSlides = await DB.getSlides(state.chapterId, state.tab);
            }
        });
    },

    async _updateHomeCounts() {
        for (const sid of Object.keys(SUBJECTS)) {
            const chs = await DB.getChapters(sid);
            const n   = chs.length;
            const el  = document.getElementById(`home-count-${sid}`);
            if (el) el.textContent = `${n} chapter${n !== 1 ? 's' : ''}`;
        }
    },

    async _updateSidebarCounts() {
        for (const sid of Object.keys(SUBJECTS)) {
            const chs = await DB.getChapters(sid);
            const el  = document.getElementById(`count-${sid}`);
            if (el) el.textContent = chs.length;
        }
    }
};

function escHtml(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/* ============================================================
   TABS
============================================================ */
async function switchTab(tab) {
    state.tab = tab;
    document.getElementById('tab-questions').classList.toggle('active', tab === 'questions');
    document.getElementById('tab-questions').setAttribute('aria-selected', tab === 'questions');
    document.getElementById('tab-solutions').classList.toggle('active', tab === 'solutions');
    document.getElementById('tab-solutions').setAttribute('aria-selected', tab === 'solutions');
    setUploadType(tab);
    await Nav.renderSlides();
}

/* ============================================================
   MODALS
============================================================ */
function showModal(id) {
    document.getElementById('modal-overlay').classList.remove('hidden');
    document.getElementById(id).classList.remove('hidden');
}

function closeAllModals() {
    document.getElementById('modal-overlay').classList.add('hidden');
    document.querySelectorAll('.modal').forEach(m => m.classList.add('hidden'));
}

function closeModal(e) {
    if (e.target === document.getElementById('modal-overlay')) closeAllModals();
}

/* Add chapter */
function showAddChapterModal() {
    document.getElementById('chapter-name-input').value = '';
    showModal('modal-add-chapter');
    setTimeout(() => document.getElementById('chapter-name-input').focus(), 80);
}

async function addChapter() {
    const name = document.getElementById('chapter-name-input').value.trim();
    if (!name) { showToast('Enter a chapter name', 'error'); return; }
    try {
        await DB.addChapter(state.subject, name);
        closeAllModals();
        await Nav.renderChapters();
        showToast(`Chapter "${name}" created!`, 'success');
    } catch(e) { showToast('Failed to add chapter', 'error'); console.error(e); }
}

/* Rename chapter */
function showRenameModal(id, name) {
    document.getElementById('rename-input').value      = name;
    document.getElementById('rename-chapter-id').value = id;
    showModal('modal-rename-chapter');
    setTimeout(() => {
        const inp = document.getElementById('rename-input');
        inp.focus(); inp.select();
    }, 80);
}

async function renameChapter() {
    const name = document.getElementById('rename-input').value.trim();
    const id   = +document.getElementById('rename-chapter-id').value;
    if (!name) { showToast('Name cannot be empty', 'error'); return; }
    try {
        await DB.updateChapter(id, { name });
        closeAllModals();
        await Nav.renderChapters();
        showToast('Chapter renamed!', 'success');
    } catch(e) { showToast('Rename failed', 'error'); }
}

/* Delete chapter */
function confirmDeleteChapter(id, name) {
    document.getElementById('delete-confirm-message').textContent =
        `Delete chapter "${name}" and all its slides? This cannot be undone.`;
    document.getElementById('delete-confirm-btn').onclick = async () => {
        try {
            await DB.deleteChapter(id);
            closeAllModals();
            await Nav.renderChapters();
            showToast('Chapter deleted', 'info');
        } catch(e) { showToast('Delete failed', 'error'); }
    };
    showModal('modal-delete-confirm');
}

/* Delete slide */
function confirmDeleteSlide(id) {
    document.getElementById('delete-confirm-message').textContent =
        'Delete this slide? This cannot be undone.';
    document.getElementById('delete-confirm-btn').onclick = async () => {
        try {
            await DB.deleteSlide(id);
            closeAllModals();
            await Nav.renderSlides();
            showToast('Slide deleted', 'info');
            await updateStorage();
        } catch(e) { showToast('Delete failed', 'error'); }
    };
    showModal('modal-delete-confirm');
}

/* ============================================================
   UPLOAD
============================================================ */
function showUploadModal() {
    setUploadType(state.tab);
    document.getElementById('file-input').value = '';
    document.getElementById('pdf-input').value  = '';
    showModal('modal-upload');
}

function setUploadType(type) {
    state.uploadType = type;
    document.getElementById('upload-type-questions').classList.toggle('active', type === 'questions');
    document.getElementById('upload-type-solutions').classList.toggle('active', type === 'solutions');
}

/* Image files */
async function handleImageFiles(files) {
    if (!files || files.length === 0) return;
    showLoading(`Saving ${files.length} image(s)…`);
    let count = 0;
    for (const f of files) {
        if (!f.type.startsWith('image/')) continue;
        try {
            await DB.addSlide(state.chapterId, state.uploadType, f, f.name.replace(/\.[^.]+$/, ''));
            count++;
        } catch(e) { console.error(e); }
    }
    hideLoading();
    closeAllModals();
    await Nav.renderSlides();
    if (count) {
        showToast(`${count} slide${count !== 1 ? 's' : ''} added!`, 'success');
        await updateStorage();
    }
}

/* PDF */
async function handlePDFFile(file) {
    if (!file) return;
    state.pdfType = state.uploadType;
    showLoading('Loading PDF…');
    try {
        const buf = await file.arrayBuffer();
        const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
        state.pdfDoc = pdf;
        hideLoading();
        closeAllModals();
        await showPDFPicker(pdf);
    } catch(e) {
        hideLoading();
        showToast('Could not load PDF', 'error');
        console.error(e);
    }
}

async function showPDFPicker(pdf) {
    state.selectedPages = new Set();
    const total = pdf.numPages;
    document.getElementById('pdf-page-count-label').textContent = `${total} page${total !== 1 ? 's' : ''}`;
    document.getElementById('pdf-selected-count').textContent   = '0 selected';
    document.getElementById('import-pages-btn').textContent     = 'Import Selected';

    const grid = document.getElementById('pdf-pages-grid');
    grid.innerHTML = '';
    showModal('modal-pdf-picker');

    for (let i = 1; i <= total; i++) {
        const thumb = document.createElement('div');
        thumb.className   = 'pdf-page-thumb';
        thumb.dataset.page = i;
        thumb.innerHTML   = `
            <div class="pdf-loading-thumb">⏳</div>
            <div class="pdf-page-check">✓</div>
            <div class="pdf-page-num">Page ${i}</div>
        `;
        thumb.addEventListener('click', () => togglePdfPage(thumb, i));
        grid.appendChild(thumb);
        // Render lazily
        setTimeout(() => renderPDFThumb(pdf, i, thumb), (i - 1) * 30);
    }
}

async function renderPDFThumb(pdf, pageNum, thumbEl) {
    try {
        const page     = await pdf.getPage(pageNum);
        const viewport = page.getViewport({ scale: 0.38 });
        const canvas   = document.createElement('canvas');
        canvas.width   = viewport.width;
        canvas.height  = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        thumbEl.querySelector('.pdf-loading-thumb').replaceWith(canvas);
    } catch(e) { console.warn(`Page ${pageNum} render failed`, e); }
}

function togglePdfPage(thumb, n) {
    if (state.selectedPages.has(n)) {
        state.selectedPages.delete(n);
        thumb.classList.remove('selected');
    } else {
        state.selectedPages.add(n);
        thumb.classList.add('selected');
    }
    document.getElementById('pdf-selected-count').textContent = `${state.selectedPages.size} selected`;
}

function selectAllPages() {
    document.querySelectorAll('.pdf-page-thumb').forEach(t => {
        const n = +t.dataset.page;
        state.selectedPages.add(n);
        t.classList.add('selected');
    });
    document.getElementById('pdf-selected-count').textContent = `${state.selectedPages.size} selected`;
}

function clearPageSelection() {
    state.selectedPages.clear();
    document.querySelectorAll('.pdf-page-thumb').forEach(t => t.classList.remove('selected'));
    document.getElementById('pdf-selected-count').textContent = '0 selected';
}

async function importSelectedPages() {
    if (state.selectedPages.size === 0) { showToast('Select at least one page', 'error'); return; }
    const pages = [...state.selectedPages].sort((a,b) => a - b);
    closeAllModals();
    showLoading(`Importing ${pages.length} page(s) at high resolution…`);

    let count = 0;
    for (const n of pages) {
        try {
            const page     = await state.pdfDoc.getPage(n);
            const viewport = page.getViewport({ scale: 2.2 }); // High-res
            const canvas   = document.createElement('canvas');
            canvas.width   = viewport.width;
            canvas.height  = viewport.height;
            const ctx      = canvas.getContext('2d');
            await page.render({ canvasContext: ctx, viewport }).promise;
            const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
            await DB.addSlide(state.chapterId, state.pdfType, blob, `Page ${n}`);
            count++;
        } catch(e) { console.error(`Failed page ${n}`, e); }
    }

    hideLoading();
    // Switch to the correct tab if needed
    if (state.pdfType !== state.tab) {
        await switchTab(state.pdfType);
    } else {
        await Nav.renderSlides();
    }
    showToast(`${count} page${count !== 1 ? 's' : ''} imported!`, 'success');
    await updateStorage();
}

/* ============================================================
   SCREEN CAPTURE
============================================================ */
async function captureScreen() {
    if (!navigator.mediaDevices?.getDisplayMedia) {
        showToast('Screen capture is not supported in this browser', 'error');
        return;
    }
    try {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });

        const video     = document.createElement('video');
        video.srcObject = stream;
        await video.play();

        // Build overlay UI
        const overlay = document.createElement('div');
        overlay.id = 'snap-overlay';
        overlay.style.cssText = `
            position:fixed;inset:0;z-index:9000;
            background:rgba(0,0,0,0.55);backdrop-filter:blur(6px);
            display:flex;align-items:center;justify-content:center;
        `;
        overlay.innerHTML = `
            <div style="background:#111120;border:1px solid rgba(255,255,255,0.12);border-radius:22px;padding:36px 40px;text-align:center;max-width:420px;box-shadow:0 24px 80px rgba(0,0,0,0.6)">
                <div style="font-size:36px;margin-bottom:14px">📷</div>
                <p style="font-size:17px;font-weight:700;color:#eaeaf5;margin-bottom:8px">Screen sharing active</p>
                <p style="font-size:13.5px;color:#8a8aaa;line-height:1.6;margin-bottom:28px">Navigate to the PDF page you want to capture,<br>then click <strong style="color:#a78bfa">Capture Now</strong>.</p>
                <div style="display:flex;gap:12px;justify-content:center">
                    <button id="do-snap" style="background:linear-gradient(135deg,#7c6af0,#a78bfa);color:white;border:none;padding:13px 28px;border-radius:12px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit">📷 Capture Now</button>
                    <button id="cancel-snap" style="background:transparent;color:#8a8aaa;border:1px solid rgba(255,255,255,0.1);padding:13px 22px;border-radius:12px;font-size:14px;cursor:pointer;font-family:inherit">Cancel</button>
                </div>
                <p style="font-size:11px;color:#50506a;margin-top:20px">Adding to: <strong style="color:#7c6af0">${state.tab === 'questions' ? '❓ Questions' : '✅ Solutions'}</strong></p>
            </div>
        `;
        document.body.appendChild(overlay);

        const doSnap = async () => {
            const canvas   = document.createElement('canvas');
            canvas.width   = video.videoWidth;
            canvas.height  = video.videoHeight;
            canvas.getContext('2d').drawImage(video, 0, 0);
            stop();
            const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
            const ts   = new Date().toLocaleTimeString();
            await DB.addSlide(state.chapterId, state.tab, blob, `Capture ${ts}`);
            await Nav.renderSlides();
            showToast('Screenshot saved!', 'success');
            await updateStorage();
        };

        const stop = () => {
            stream.getTracks().forEach(t => t.stop());
            video.srcObject = null;
            overlay.remove();
        };

        overlay.querySelector('#do-snap').addEventListener('click', doSnap);
        overlay.querySelector('#cancel-snap').addEventListener('click', stop);
        stream.getVideoTracks()[0].addEventListener('ended', () => overlay.remove());

    } catch(e) {
        if (e.name !== 'NotAllowedError') {
            showToast('Screen capture failed: ' + e.message, 'error');
            console.error(e);
        }
    }
}

/* ============================================================
   LIGHTBOX
============================================================ */
function openLightbox(index) {
    if (!state.lbSlides.length) return;
    state.lbIndex = index;
    document.getElementById('lightbox').classList.remove('hidden');
    updateLightboxSlide();
    document.addEventListener('keydown', lbKeyHandler);
}

function updateLightboxSlide() {
    const sl  = state.lbSlides[state.lbIndex];
    if (!sl) return;
    const url = URL.createObjectURL(sl.imageBlob);
    const img = document.getElementById('lightbox-img');
    img.onload = () => URL.revokeObjectURL(url);
    img.src    = url;
    document.getElementById('lightbox-caption').textContent =
        `${sl.name || 'Slide'} · ${state.lbIndex + 1} of ${state.lbSlides.length}`;
    document.getElementById('lb-prev').classList.toggle('hidden', state.lbIndex <= 0);
    document.getElementById('lb-next').classList.toggle('hidden', state.lbIndex >= state.lbSlides.length - 1);
}

function lightboxNav(dir) {
    const n = state.lbIndex + dir;
    if (n < 0 || n >= state.lbSlides.length) return;
    state.lbIndex = n;
    updateLightboxSlide();
}

function handleLightboxClick(e) {
    if (e.target === document.getElementById('lightbox')) closeLightbox();
}

function closeLightbox() {
    document.getElementById('lightbox').classList.add('hidden');
    document.getElementById('lightbox-img').src = '';
    document.removeEventListener('keydown', lbKeyHandler);
}

function lbKeyHandler(e) {
    if (e.key === 'ArrowLeft')  lightboxNav(-1);
    if (e.key === 'ArrowRight') lightboxNav(1);
    if (e.key === 'Escape')     closeLightbox();
}

/* ============================================================
   DRAG-AND-DROP FILE UPLOAD INTO DROP ZONES
============================================================ */
function initDragDrop() {
    const setup = (zoneId, isImg) => {
        const z = document.getElementById(zoneId);
        if (!z) return;
        z.addEventListener('dragover',  e => { e.preventDefault(); z.classList.add('dragover'); });
        z.addEventListener('dragleave', () => z.classList.remove('dragover'));
        z.addEventListener('drop', e => {
            e.preventDefault(); z.classList.remove('dragover');
            const files = e.dataTransfer.files;
            if (isImg) {
                handleImageFiles(files);
            } else {
                if (files[0]?.type === 'application/pdf') handlePDFFile(files[0]);
                else showToast('Please drop a PDF file', 'error');
            }
        });
    };
    setup('drop-zone',     true);
    setup('pdf-drop-zone', false);
}

/* ============================================================
   KEYBOARD SHORTCUTS (global)
============================================================ */
document.addEventListener('keydown', e => {
    if (document.activeElement?.tagName === 'INPUT') return;
    if (e.key === 'Escape') closeAllModals();
    if (e.key === 'Enter') {
        if (!document.getElementById('modal-add-chapter').classList.contains('hidden')) addChapter();
        if (!document.getElementById('modal-rename-chapter').classList.contains('hidden')) renameChapter();
    }
});

/* ============================================================
   HOME CARD KEYBOARD
============================================================ */
document.querySelectorAll('.subject-hero-card').forEach(card => {
    card.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            card.click();
        }
    });
});

/* ============================================================
   PDF.js WORKER
============================================================ */
if (typeof pdfjsLib !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

/* ============================================================
   INIT
============================================================ */
async function init() {
    showLoading('Initializing database…');
    try {
        await DB.init();
        hideLoading();
        await Nav.showHome();
        initDragDrop();
        updateStorage();
        setInterval(updateStorage, 60_000);
    } catch(e) {
        hideLoading();
        showToast('Failed to open database — try refreshing', 'error');
        console.error(e);
    }
}

init();
