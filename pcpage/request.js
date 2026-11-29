// =============================================
// request.js
// Handles: barangaydocs_request.html
// =============================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";
import {
    getFirestore,
    doc,
    getDoc,
    collection,
    addDoc,
    query,
    where,
    orderBy,
    onSnapshot,
    getDocs,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { baseValues, effectiveValues, paintDocument } from "./admin/docoverrides.js";
import { loadTemplateForType, createTemplateView } from "./admin/doctemplate.js";
import { checkFace, preloadFaceCheck, FACE_CHECK_MESSAGES } from "./facecheck.js";

// =============================================
// Firebase Config & Init
// =============================================
const firebaseConfig = {
    apiKey: "AIzaSyDqRAX7DEFl2r6JbDpdsEOkip3jblgRTag",
    authDomain: "barangaydocs-df957.firebaseapp.com",
    projectId: "barangaydocs-df957",
    storageBucket: "barangaydocs-df957.firebasestorage.app",
    messagingSenderId: "1006488581565",
    appId: "1:1006488581565:web:b1269001298ff935838ed4",
    measurementId: "G-YG0Y575BRD"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const el = (id) => document.getElementById(id);

// Live map of documentName → icon filename, populated from Firestore
const docsIconMap = {};

// Home page cards link here with ?doc=<document id>; used once to preselect + open the modal
let deepLinkDocId = new URLSearchParams(location.search).get('doc');

// Shows the admin-made template (documentTemplates/{documentId}) through the shared
// doctemplate.js — the SAME renderer the admin preview/print uses.
// null → no template for this document type, the built-in certificate is shown.
let templateView = null;

// =============================================
// Helpers
// =============================================
function formatDate(val) {
    if (!val) return '—';
    const d = val?.toDate ? val.toDate() : new Date(val);
    return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
}

function generateRef() {
    const year = new Date().getFullYear();
    const rand = String(Math.floor(10000 + Math.random() * 90000));
    return `BRY-${year}-${rand}`; // Format: BRY-2026-XXXXX
}

function getInitials(name) {
    if (!name) return '?';
    const parts = name.trim().split(' ');
    return (parts[0][0] + (parts[parts.length - 1][0] || '')).toUpperCase();
}

// =============================================
// Auth Guard
// =============================================
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = 'barangaydocs_login.html';
        return;
    }

    const userDoc = await getDoc(doc(db, 'residents', user.uid));
    if (!userDoc.exists()) {
        await signOut(auth);
        window.location.href = 'barangaydocs_login.html';
        return;
    }

    const userData = userDoc.data();

    if (userData.status === 'pending') {
        alert('Your account is still pending admin approval.');
        await signOut(auth);
        window.location.href = 'barangaydocs_login.html';
        return;
    }

    if (userData.status === 'rejected') {
        alert('Your account was rejected. Please contact the barangay office.');
        await signOut(auth);
        window.location.href = 'barangaydocs_login.html';
        return;
    }

    // Passed — init the page
    initPage(user, userData);
});

// =============================================
// Init Page
// =============================================
function initPage(user, userData) {
    priorityUid = user.uid;

    const fullName = [
        userData.firstName,
        userData.middleName ? userData.middleName.charAt(0) + '.' : '',
        userData.lastName
    ].filter(Boolean).join(' ');

    // Populate sidebar
    const avatar = el('sidebarAvatar');
    const name = el('sidebarName');
    const role = el('sidebarRole');
    if (avatar) avatar.textContent = getInitials(fullName);
    if (name) name.textContent = fullName.toUpperCase();   // display only
    if (role) role.textContent = 'Resident';

    // Load active document types from Firestore (real-time)
    listenDocumentTypes();

    // Query without orderBy to avoid composite index requirement
    const q = query(
        collection(db, 'requests'),
        where('uid', '==', user.uid)
    );

    onSnapshot(q, (snapshot) => {
        // Sort client-side by createdAt descending
        const sorted = snapshot.docs.slice().sort((a, b) => {
            const aTime = a.data().createdAt?.toMillis?.() || 0;
            const bTime = b.data().createdAt?.toMillis?.() || 0;
            return bTime - aTime;
        });
        renderRequestList(sorted, snapshot.empty);
    });

    // Submit request button
    wireRequestPhoto();
    wirePregnancy();
    wireRequestSteps();
    el('submitRequestBtn')?.addEventListener('click', () => {
        submitRequest(user, userData, fullName);
    });

    // New request button
    document.querySelector('.new-req-btn')?.addEventListener('click', openModal);

    // Logout
    el('logoutBtn')?.addEventListener('click', (e) => {
        e.preventDefault();
        el('logoutModal')?.classList.add('show');
    });

    el('confirmLogout')?.addEventListener('click', async () => {
        await signOut(auth);
        window.location.href = 'barangaydocs_login.html';
    });
}

// =============================================
// Render Request List
// =============================================
function renderRequestList(sortedDocs, isEmpty) {
    const listEl = el('requestList');
    if (!listEl) return;

    listEl.querySelectorAll('.request-card').forEach(c => c.remove());

    const emptyState = el('emptyState');

    if (isEmpty || sortedDocs.length === 0) {
        if (emptyState) emptyState.classList.add('show');
        return;
    }
    if (emptyState) emptyState.classList.remove('show');

    sortedDocs.forEach(docSnap => {
        const card = buildRequestCard(docSnap.id, docSnap.data());
        listEl.insertBefore(card, emptyState);
    });

    const activeTab = document.querySelector('.tab.active');
    if (activeTab) filterByStatus(activeTab.dataset.status || 'all');
}

// =============================================
// Build Request Card
// =============================================
function buildRequestCard(id, r) {
    const statusConfig = {
        pending: { label: 'Submitted', cls: 'pending' },
        processing: { label: 'Processing', cls: 'processing' },
        approved: { label: 'Approved', cls: 'processing' },
        ready: { label: 'Ready for Pickup', cls: 'ready' },
        released: { label: 'Released', cls: 'ready' },
        rejected: { label: 'Rejected', cls: 'rejected' }
    };

    const cfg = statusConfig[r.status] || statusConfig.pending;
    const submitted = r.createdAt ? formatDate(r.createdAt) : '—';
    const pickup = r.readyAt ? formatDate(r.readyAt) : '—';

    // Priority tag (label only - the proof is never shown to residents)
    let prTag = '';
    if (r.prioritySector && PRIORITY_LABELS[r.prioritySector] && r.priorityStatus !== 'denied') {
        prTag = `<span class="pr-tag">Priority: ${PRIORITY_LABELS[r.prioritySector]}${r.priorityStatus === 'declared' ? ' (for review)' : ''}</span>`;
    }

    const card = document.createElement('div');
    card.className = 'request-card';
    card.dataset.status = r.status;
    card.dataset.id = id;

    card.innerHTML = `
        <div class="card-top">
            <div class="req-icon">
                <img src="${docIcon(r.documentType)}" alt=""
                     onerror="this.style.display='none'; this.nextElementSibling.style.display='block'">
                <div class="req-ph" style="display:none;"></div>
            </div>
            <div class="req-name">
                <h3>${r.documentType || '—'}${prTag}</h3>
                <p>Ref: ${r.referenceNo || '—'} &bull; ${submitted}</p>
            </div>
            <span class="badge ${cfg.cls}">${cfg.label}</span>
        </div>
        <div class="card-details">
            <div class="detail-pair">
                <div>
                    <div class="d-label">Submitted</div>
                    <div class="d-val">${submitted}</div>
                </div>
                <div>
                    <div class="d-label">Purpose</div>
                    <div class="d-val">${r.purpose || '—'}</div>
                </div>
                ${r.status === 'ready' || r.status === 'released' ? `
                <div>
                    <div class="d-label">Ready For Pickup</div>
                    <div class="d-val">${pickup}</div>
                </div>
                <div>
                    <div class="d-label">Document Code</div>
                    <div class="d-val" style="font-family:'Poppins',sans-serif;color:var(--primary);font-weight:800;">${r.docCode || r.referenceNo || '—'}</div>
                </div>
                <div>
                    <div class="d-label">Reference No</div>
                    <div class="d-val" style="font-family:'Poppins',sans-serif;color:var(--primary);font-weight:800;">${r.referenceNo || '—'}</div>
                </div>` : ''}
                ${r.status === 'rejected' && r.rejectReason ? `
                <div>
                    <div class="d-label">Reason</div>
                    <div class="d-val" style="color:var(--red);">${escapeHtml(r.rejectReason)}</div>
                </div>` : ''}
            </div>
            <button class="track-btn" data-id="${id}">Track Progress</button>
            ${(r.status === 'ready' || r.status === 'released') ? `<button class="view-doc-btn">View Document</button>` : ''}
        </div>
        <div class="progress-track" id="track-${id}">
            <div class="track-row">${buildTrackSteps(r.status)}</div>
        </div>
    `;

    // Wire track button
    card.querySelector('.track-btn').addEventListener('click', (e) => {
        const track = el(`track-${id}`);
        const btn = e.currentTarget;
        track.classList.toggle('show');
        btn.textContent = track.classList.contains('show') ? 'Hide' : 'Track Progress';
    });

    // Wire View Document button (only for ready/released)
    card.querySelector('.view-doc-btn')?.addEventListener('click', () => {
        openDocumentPreview(id, r);
    });

    return card;
}

// =============================================
// Build Track Steps
// =============================================
function buildTrackSteps(status) {
    const isRejected = status === 'rejected';

    const steps = isRejected
        ? [
            { label: 'Submitted', done: true, active: false, rejected: false },
            { label: 'Processing', done: false, active: false, rejected: true },
            { label: 'Rejected', done: false, active: true, rejected: true }
        ]
        : [
            { label: 'Submitted', done: ['processing', 'approved', 'ready', 'released'].includes(status), active: status === 'pending' },
            { label: 'Processing', done: ['approved', 'ready', 'released'].includes(status), active: status === 'processing' },
            { label: 'Approved', done: ['ready', 'released'].includes(status), active: status === 'approved' },
            { label: 'Ready for Pickup', done: status === 'released', active: status === 'ready' },
            { label: 'Released', done: false, active: status === 'released' }
        ];

    let html = '';
    steps.forEach((s, i) => {
        let dotClass = '';
        let content = i + 1;

        if (s.rejected) { dotClass = 'rejected'; content = '✕'; }
        else if (s.done) { dotClass = 'done'; content = '✓'; }
        else if (s.active) { dotClass = 'active'; }

        html += `
            <div class="track-step">
                <div class="track-dot ${dotClass}">${content}</div>
                <div class="track-label">${s.label}</div>
            </div>`;

        if (i < steps.length - 1) {
            html += `<div class="track-connector ${s.done && !isRejected ? 'done' : ''}"></div>`;
        }
    });

    return html;
}

// =============================================
// Listen to Active Document Types (real-time)
// =============================================
function listenDocumentTypes() {
    const q = query(
        collection(db, 'documents'),
        where('status', '==', 'active')
    );

    onSnapshot(q, (snapshot) => {
        const grid = el('docTypeGrid');
        if (!grid) return;

        // Rebuild the icon map
        Object.keys(docsIconMap).forEach(k => delete docsIconMap[k]);

        // Oldest first = the order the admin added them (same as the home page)
        const docs = snapshot.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .sort((a, b) => {
                const at = a.createdAt?.toMillis?.() ?? 0;
                const bt = b.createdAt?.toMillis?.() ?? 0;
                return (at - bt) || (a.name || '').localeCompare(b.name || '');
            });

        if (docs.length === 0) {
            grid.innerHTML = '<div class="doc-type-grid-empty">No documents available at this time.</div>';
            return;
        }

        // Rebuild icon map
        docs.forEach(d => { docsIconMap[d.name] = d.icon || 'Icons/barangayclearance.png'; });

        // Preserve the currently selected doc name (if any) across re-renders
        let prevSelected = grid.querySelector('.doc-type-btn.selected')?.dataset.name || null;

        // Deep link from the home page card: select that document and open the modal (once)
        let openAfterRender = false;
        if (deepLinkDocId) {
            const target = docs.find(d => d.id === deepLinkDocId);
            if (target) { prevSelected = target.name; openAfterRender = true; }
            deepLinkDocId = null;
            history.replaceState(null, '', location.pathname);
        }

        // Render buttons
        grid.innerHTML = docs.map((d, i) => {
            const icon = d.icon || 'Icons/barangayclearance.png';
            const isFirst = i === 0;
            // Re-select previously selected doc; fall back to first
            const isSelected = prevSelected ? d.name === prevSelected : isFirst;
            return `
                <div class="doc-type-btn${isSelected ? ' selected' : ''}"
                     data-name="${escapeHtml(d.name)}"
                     onclick="selectDoc(this)">
                    <img class="doc-type-icon"
                         src="${icon}"
                         alt="${d.name}"
                         onerror="this.src='Icons/barangayclearance.png'">
                    ${escapeHtml(d.name)}
                </div>`;
        }).join('');

        if (openAfterRender) window.openModal();
    });
}

// =============================================
// Required current photo (camera / upload -> Cloudinary)
// =============================================
const CLOUDINARY_CLOUD_NAME = 'ddizbxtdd';
const CLOUDINARY_UPLOAD_PRESET = 'barangaydocs_preset';

async function uploadToCloudinary(file, folder = 'barangaydocs/request_photos') {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('upload_preset', CLOUDINARY_UPLOAD_PRESET);
    formData.append('folder', folder);
    const res = await fetch(
        `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/image/upload`,
        { method: 'POST', body: formData }
    );
    if (!res.ok) throw new Error('Photo upload failed');
    const data = await res.json();
    return { url: data.secure_url, publicId: data.public_id };
}

let reqPhotoBlob = null;      // the captured / chosen photo (JPEG blob)
let reqPhotoStream = null;    // live camera stream while open
let reqPhotoPreviewUrl = null;
let reqFaceCheck = null;      // 'passed' | 'skipped' for the accepted photo
let reqPhotoSeq = 0;          // changes when the camera stops, so a late check result is ignored

function reqPhotoError(msg) {
    const e = el('reqPhotoErr'); if (e) e.textContent = msg || '';
    el('reqPhotoBox')?.classList.toggle('err', !!msg);
}

function reqPhotoStopStream() {
    reqPhotoSeq++;
    const snap = el('reqPhotoSnapBtn'); if (snap) { snap.disabled = false; snap.textContent = 'Capture'; }
    if (reqPhotoStream) { reqPhotoStream.getTracks().forEach(t => t.stop()); reqPhotoStream = null; }
    const v = el('reqPhotoVideo'); if (v) v.srcObject = null;
}

function reqPhotoRender(state) {
    const box = el('reqPhotoBox'); if (!box) return;
    box.dataset.state = state;
    box.classList.toggle('has-photo', state === 'done');
    const cam = el('reqPhotoCamBtn'), snap = el('reqPhotoSnapBtn');
    if (cam)  { cam.hidden = state === 'live'; cam.textContent = state === 'done' ? 'Retake' : 'Open Camera'; }
    if (snap) snap.hidden = state !== 'live';
}

function reqPhotoReset() {
    reqPhotoStopStream();
    reqPhotoBlob = null;
    reqFaceCheck = null;
    if (reqPhotoPreviewUrl) { URL.revokeObjectURL(reqPhotoPreviewUrl); reqPhotoPreviewUrl = null; }
    const img = el('reqPhotoImg'); if (img) img.removeAttribute('src');
    reqPhotoError('');
    const box = el('reqPhotoBox'); if (box) { box.style.aspectRatio = ''; box.style.width = ''; }
    reqPhotoRender('idle');
}

function reqPhotoSet(blob) {
    reqPhotoStopStream();
    reqPhotoBlob = blob;
    if (reqPhotoPreviewUrl) URL.revokeObjectURL(reqPhotoPreviewUrl);
    reqPhotoPreviewUrl = URL.createObjectURL(blob);
    el('reqPhotoImg').src = reqPhotoPreviewUrl;
    reqPhotoError('');
    reqPhotoRender('done');
}

/** Draw the full camera frame to a canvas (max 900px) and return a normal JPEG blob - no oval, no cropping */
function reqPhotoToBlob(source, w, h) {
    const scale = Math.min(1, 900 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.round(w * scale); c.height = Math.round(h * scale);
    c.getContext('2d').drawImage(source, 0, 0, c.width, c.height);
    return new Promise((resolve, reject) =>
        c.toBlob(b => b ? resolve(b) : reject(new Error('Could not read photo')), 'image/jpeg', 0.85));
}

/** Match the preview box to the camera's real shape, then size the oval guide inside it */
function reqPhotoLayoutOval() {
    const box = el('reqPhotoBox'), v = el('reqPhotoVideo');
    if (!box || !v || !v.videoWidth) return;
    const aspect = v.videoWidth / v.videoHeight;
    box.style.aspectRatio = v.videoWidth + ' / ' + v.videoHeight;
    box.style.width = '';
    requestAnimationFrame(() => {
        let r = box.getBoundingClientRect();
        const maxH = window.innerHeight * 0.55;          // keep tall phone cameras on screen
        if (r.height > maxH) { box.style.width = Math.round(maxH * aspect) + 'px'; r = box.getBoundingClientRect(); }
        let oh = r.height * 0.8, ow = oh * 0.75;          // face-shaped oval (3:4)
        if (ow > r.width * 0.85) { ow = r.width * 0.85; oh = ow / 0.75; }
        box.style.setProperty('--ow', ow + 'px');
        box.style.setProperty('--oh', oh + 'px');
    });
}
window.addEventListener('resize', () => { if (el('reqPhotoBox')?.dataset.state === 'live') reqPhotoLayoutOval(); });

/** Opens the front camera (live only - no file uploads, so the photo is taken right now) */
async function reqPhotoStartCamera() {
    const video = el('reqPhotoVideo');
    reqPhotoError('');
    reqPhotoBlob = null;          // retaking: the old photo no longer counts
    reqFaceCheck = null;
    preloadFaceCheck();
    if (!navigator.mediaDevices?.getUserMedia) {
        return reqPhotoError('Camera is not available on this device or browser. Open BarangayDocs in a browser with camera support (HTTPS).');
    }
    try {
        reqPhotoStopStream();
        reqPhotoStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
        video.srcObject = reqPhotoStream;
        await video.play();
        reqPhotoRender('live');
        reqPhotoLayoutOval();
    } catch (err) {
        console.error('Camera error:', err);
        reqPhotoStopStream();
        reqPhotoRender('idle');
        reqPhotoError('Could not open the camera. Please allow camera access, then tap "Open Camera".');
    }
}

function wireRequestPhoto() {
    const camBtn = el('reqPhotoCamBtn'), snapBtn = el('reqPhotoSnapBtn'), video = el('reqPhotoVideo');
    if (!camBtn || !snapBtn) return;

    camBtn.addEventListener('click', reqPhotoStartCamera);   // also serves as "Retake"

    snapBtn.addEventListener('click', async () => {
        if (!video.videoWidth) return reqPhotoError('Camera is still starting. Try again.');
        const seq = reqPhotoSeq;
        snapBtn.disabled = true; snapBtn.textContent = 'Checking…';
        reqPhotoError('');
        try {
            const blob = await reqPhotoToBlob(video, video.videoWidth, video.videoHeight);
            const result = await checkFace(blob);
            if (seq !== reqPhotoSeq) return;          // closed or restarted while checking
            if (FACE_CHECK_MESSAGES[result]) {
                reqPhotoError(FACE_CHECK_MESSAGES[result]);   // camera stays on for another try
            } else {
                reqFaceCheck = result;
                reqPhotoSet(blob);
            }
        } catch (err) {
            if (seq === reqPhotoSeq) reqPhotoError('Could not capture the photo. Please try again.');
        }
        if (seq === reqPhotoSeq) { snapBtn.disabled = false; snapBtn.textContent = 'Capture'; }
    });
}

// ---- Request flow: details popup  ->  (Next)  ->  photo popup ----
function wireRequestSteps() {
    if (!el('reqNextBtn')) return;
    el('reqNextBtn').addEventListener('click', () => {
        if (!document.querySelector('.doc-type-btn.selected')) return alert('Please select a document type.');
        if (!el('purposeSelect')?.value) return alert('Please select a purpose.');
        const pregErr = pregnancyError();
        if (pregErr) {
            setPregnancyError(pregErr);
            el('pregnantRow')?.scrollIntoView?.({ block: 'center' });
            return;
        }
        el('modalOverlay')?.classList.remove('show');
        el('photoOverlay')?.classList.add('show');
        // Next popup = take picture: start the camera right away (unless a photo is already taken)
        if (!reqPhotoBlob) reqPhotoStartCamera();
    });
    el('reqBackBtn')?.addEventListener('click', () => {
        reqPhotoStopStream();
        el('photoOverlay')?.classList.remove('show');
        el('modalOverlay')?.classList.add('show');
    });
}

// =============================================
// Priority: verified PWD / Senior come from the resident record,
// pregnancy is declared per request with proof + due date
// =============================================
const PRIORITY_LABELS = { pwd: 'PWD', senior: 'Senior Citizen', pregnant: 'Pregnant' };
const PREGNANCY_PROOF_LABEL = 'Proof: medical certificate or prenatal record';   // change here if the barangay accepts something else
const PREGNANCY_MAX_MONTHS = 10;
const PROOF_MAX_BYTES = 5 * 1024 * 1024;       // stored proof must end up under 5MB
const PROOF_MAX_SOURCE_BYTES = 25 * 1024 * 1024; // refuse absurdly large originals before decoding
const PROOF_MAX_DIMENSION = 1600;
const PRIORITY_PROOF_FOLDER = 'barangaydocs/priority_proofs';

const NO_PRIORITY = {
    prioritySector: null,
    priorityStatus: null,
    priorityRank: 0,
    priorityProofUrl: null,
    priorityProofPublicId: null,
    priorityExpiresAt: null
};

let priorityUid = null;
let pregnantProofBlob = null;
let pregnantProofPreviewUrl = null;

/** PWD first, then Senior - only a status staff marked 'verified' counts */
function verifiedSectorOf(r) {
    if (r.pwdStatus === 'verified') {
        return { sector: 'pwd', proofUrl: r.pwdProofUrl || null, proofPublicId: r.pwdProofPublicId || null };
    }
    if (r.seniorStatus === 'verified') {
        return { sector: 'senior', proofUrl: r.seniorProofUrl || null, proofPublicId: r.seniorProofPublicId || null };
    }
    return null;
}

function isMaleResident(r) {
    return String(r.sex || '').trim().toLowerCase() === 'male';
}

function toDateStr(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** "YYYY-MM-DD" -> local Date at midnight (no timezone shift), or null if invalid */
function parseLocalDate(str) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(str || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const date = new Date(y, mo - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
    return date;
}

function pregnancyDueRange() {
    const now = new Date();
    const min = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const max = new Date(now.getFullYear(), now.getMonth() + PREGNANCY_MAX_MONTHS, now.getDate());
    return { min, max };
}

function setPregnancyDueLimits() {
    const due = el('pregnantDue'); if (!due) return;
    const { min, max } = pregnancyDueRange();
    due.min = toDateStr(min);
    due.max = toDateStr(max);
}

function setPregnancyError(msg) {
    const e = el('pregnantErr'); if (e) e.textContent = msg || '';
}

/** '' when the pregnancy part is fine (or not ticked); otherwise the message to show */
function pregnancyError() {
    if (!el('pregnantCheck')?.checked) return '';
    const due = parseLocalDate(el('pregnantDue')?.value);
    if (!due) return 'Enter your expected due date.';
    const { min, max } = pregnancyDueRange();
    if (due < min) return 'That due date has already passed. Priority only applies until your due date.';
    if (due > max) return `Your due date must be within ${PREGNANCY_MAX_MONTHS} months from today.`;
    if (!pregnantProofBlob) return 'Upload your proof of pregnancy.';
    return '';
}

/** Shrink a chosen photo to a JPEG (max 1600px) so phone photos stay well under 5MB */
function resizeProofImage(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const w = img.naturalWidth, h = img.naturalHeight;
            if (!w || !h) return reject(new Error('Could not read the image'));
            const scale = Math.min(1, PROOF_MAX_DIMENSION / Math.max(w, h));
            const c = document.createElement('canvas');
            c.width = Math.max(1, Math.round(w * scale));
            c.height = Math.max(1, Math.round(h * scale));
            c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
            c.toBlob(b => b ? resolve(b) : reject(new Error('Could not read the image')), 'image/jpeg', 0.85);
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read the image')); };
        img.src = url;
    });
}

async function handlePregnantProof(file) {
    setPregnancyError('');
    if (!file) return;
    if (!/^image\//.test(file.type || '')) {
        return setPregnancyError('Please choose a photo (JPG or PNG), not another kind of file.');
    }
    if (file.size > PROOF_MAX_SOURCE_BYTES) {
        return setPregnancyError('That photo is too large. Choose a smaller one.');
    }
    try {
        const blob = await resizeProofImage(file);
        if (blob.size > PROOF_MAX_BYTES) {
            return setPregnancyError('That photo is too large. Choose a smaller one.');
        }
        pregnantProofBlob = blob;
        if (pregnantProofPreviewUrl) URL.revokeObjectURL(pregnantProofPreviewUrl);
        pregnantProofPreviewUrl = URL.createObjectURL(blob);
        const prev = el('pregnantProofPrev');
        if (prev) { prev.src = pregnantProofPreviewUrl; prev.classList.add('show'); }
        const btn = el('pregnantProofBtn'); if (btn) btn.textContent = 'Change photo';
    } catch (err) {
        console.error('Proof read error:', err);
        setPregnancyError('Could not read that photo. Please try another one.');
    }
}

function pregnancyReset() {
    const check = el('pregnantCheck'); if (check) check.checked = false;
    const fields = el('pregnantFields'); if (fields) fields.hidden = true;
    const due = el('pregnantDue'); if (due) due.value = '';
    pregnantProofBlob = null;
    if (pregnantProofPreviewUrl) { URL.revokeObjectURL(pregnantProofPreviewUrl); pregnantProofPreviewUrl = null; }
    const prev = el('pregnantProofPrev'); if (prev) { prev.removeAttribute('src'); prev.classList.remove('show'); }
    const btn = el('pregnantProofBtn'); if (btn) btn.textContent = 'Choose photo';
    setPregnancyError('');
    setPregnancyDueLimits();
}

function wirePregnancy() {
    const check = el('pregnantCheck'); if (!check) return;
    const label = el('pregnantProofLabel'); if (label) label.textContent = PREGNANCY_PROOF_LABEL;
    setPregnancyDueLimits();

    check.addEventListener('change', () => {
        const fields = el('pregnantFields'); if (fields) fields.hidden = !check.checked;
        setPregnancyError('');
    });
    el('pregnantDue')?.addEventListener('input', () => setPregnancyError(''));
    el('pregnantProofBtn')?.addEventListener('click', () => el('pregnantProofInput')?.click());
    el('pregnantProofInput')?.addEventListener('change', async (e) => {
        const input = e.target;
        const file = input.files?.[0];
        await handlePregnantProof(file);
        input.value = '';
    });
}

/** Reads the resident record fresh and shows the right priority UI in the request form */
async function refreshPriorityUI() {
    const section = el('prioritySection');
    if (!section || !priorityUid) return;
    let r = {};
    try {
        const snap = await getDoc(doc(db, 'residents', priorityUid));
        if (snap.exists()) r = snap.data();
    } catch (err) {
        console.warn('Could not read priority status:', err);   // submit re-checks anyway
    }
    const verified = verifiedSectorOf(r);
    const showPregnant = !verified && !isMaleResident(r);

    el('priorityVerified').hidden = !verified;
    if (verified) el('priorityVerifiedChip').textContent = `${PRIORITY_LABELS[verified.sector]} (verified)`;
    el('pregnantRow').hidden = !showPregnant;
    if (!showPregnant) pregnancyReset();
    section.hidden = !(verified || showPregnant);
}

/**
 * Priority fields for the new request. Re-reads the resident record at submit time,
 * so a sector revoked/verified since the page loaded is honoured. Verified PWD/Senior
 * wins over pregnancy.
 */
async function buildPriorityFields(uid) {
    const snap = await getDoc(doc(db, 'residents', uid));
    const r = snap.exists() ? snap.data() : {};

    const verified = verifiedSectorOf(r);
    if (verified) {
        return {
            prioritySector: verified.sector,
            priorityStatus: 'verified',
            priorityRank: 1,
            priorityProofUrl: verified.proofUrl,
            priorityProofPublicId: verified.proofPublicId,
            priorityExpiresAt: null
        };
    }

    if (el('pregnantCheck')?.checked && !isMaleResident(r)) {
        const err = pregnancyError();
        if (err) throw new Error(err);
        let proof;
        try {
            proof = await uploadToCloudinary(pregnantProofBlob, `${PRIORITY_PROOF_FOLDER}/pregnant`);
        } catch (e) {
            throw new Error('Could not upload your proof of pregnancy. Please try again.');
        }
        const due = parseLocalDate(el('pregnantDue').value);
        return {
            prioritySector: 'pregnant',
            priorityStatus: 'declared',
            priorityRank: 1,
            priorityProofUrl: proof.url,
            priorityProofPublicId: proof.publicId,
            // priority ends at the end of the due date
            priorityExpiresAt: new Date(due.getFullYear(), due.getMonth(), due.getDate(), 23, 59, 59)
        };
    }

    return { ...NO_PRIORITY };
}

// =============================================
// Submit Request
// =============================================
let isSubmittingRequest = false;

async function submitRequest(user, userData, fullName) {
    if (isSubmittingRequest) return;            // ignore double-clicks while saving

    const selected = document.querySelector('.doc-type-btn.selected');
    if (!selected) return alert('Please select a document type.');

    const purpose = el('purposeSelect')?.value;
    if (!purpose) return alert('Please select a purpose.');

    if (!reqPhotoBlob) {
        reqPhotoError('Please take a live photo to continue.');
        return alert('Please take a live picture of yourself before requesting a document.');
    }

    // Pregnancy fields live on step 1: if they are incomplete, send the resident back there
    const pregErr = pregnancyError();
    if (pregErr) {
        reqPhotoStopStream();
        el('photoOverlay')?.classList.remove('show');
        el('modalOverlay')?.classList.add('show');
        setPregnancyError(pregErr);
        return alert(pregErr);
    }

    const notes = el('notesInput')?.value.trim() || '';
    const docName = selected.dataset.name;
    const ref = generateRef();

    isSubmittingRequest = true;
    const submitBtn = el('submitRequestBtn');
    const submitLabel = submitBtn?.textContent;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Submitting…'; }

    try {
        if (submitBtn) submitBtn.textContent = 'Uploading photo…';
        const priority = await buildPriorityFields(user.uid);   // may upload the pregnancy proof
        const photo = await uploadToCloudinary(reqPhotoBlob);
        if (submitBtn) submitBtn.textContent = 'Submitting…';

        await addDoc(collection(db, 'requests'), {
            uid: user.uid,
            residentName: fullName,
            requestPhotoUrl: photo.url,
            requestPhotoPublicId: photo.publicId,
            faceCheck: reqFaceCheck,
            documentType: docName,
            purpose,
            notes,
            referenceNo: ref,
            status: 'pending',
            barangay: userData.barangay || 'Barangay Banicain',
            city: userData.city || 'Olongapo City',
            createdAt: serverTimestamp(),
            readyAt: null,
            rejectReason: null,
            docCode: null,
            qrContent: null,
            ...priority
        });

        closeModal();
        if (el('successRef')) el('successRef').textContent = `Ref: ${ref}`;
        el('successOverlay')?.classList.add('show');

    } catch (err) {
        console.error('Submit error:', err);
        alert('Failed to submit request: ' + err.message);
    } finally {
        isSubmittingRequest = false;
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = submitLabel; }
    }
}

// =============================================
// View Document Preview Modal
// =============================================
async function openDocumentPreview(requestId, cachedData) {
    // Fetch latest to get docCode, qrContent, expiresAt
    const snap = await getDoc(doc(db, 'requests', requestId));
    const r    = snap.exists() ? snap.data() : cachedData;

    // Fetch resident profile for age/occupation
    let residentData = {};
    if (r.uid) {
        const resSnap = await getDoc(doc(db, 'residents', r.uid));
        if (resSnap.exists()) residentData = resSnap.data();
    }

    const overlay = el('doc-preview-modal');
    if (!overlay) return;

    // ── Admin-made template for this document type? Use it. Otherwise fall through
    //    to the original hardcoded certificate below (unchanged).
    const legacyEl = el('doc-preview-content');
    const wrapEl   = overlay.querySelector('.doc-preview-wrapper');
    let tplEl      = el('doc-preview-template');
    // Always read the latest saved template straight from Firestore each time the preview opens
    // (falls back to the shared loader if nothing is found or the read fails)
    let tpl = null;
    try {
        const tSnap = await getDocs(query(collection(db, 'documentTemplates'), where('documentName', '==', r.documentType)));
        if (!tSnap.empty) tpl = { id: tSnap.docs[0].id, ...tSnap.docs[0].data() };
    } catch (err) {
        console.warn('Could not fetch latest template:', err);
    }
    if (!tpl) tpl = await loadTemplateForType(db, r.documentType);

    if (tpl && legacyEl) {
        if (!tplEl) {
            tplEl = document.createElement('div');
            tplEl.id = 'doc-preview-template';
            legacyEl.parentNode.insertBefore(tplEl, legacyEl);
        }
        if (!templateView || templateView.container !== tplEl) {
            templateView = createTemplateView(tplEl);
            templateView.container = tplEl;
        }
        legacyEl.style.display = 'none';
        if (wrapEl) wrapEl.style.maxWidth = '1000px';

        overlay.classList.add('show');
        el('dp-close').onclick = () => overlay.classList.remove('show');
        el('dp-print').onclick = () => printDocument();

        // fixed-size pages, header/footer/background, and the admin's corrections (docOverrides)
        await templateView.show({
            template: tpl, request: r, resident: residentData, overrides: r.docOverrides
        });
        return;
    }

    // No template → make sure the built-in certificate is the one visible
    if (templateView) templateView.hide();
    if (tplEl) tplEl.style.display = 'none';
    legacyEl.style.display = '';
    if (wrapEl) wrapEl.style.maxWidth = '';

    const issueDate = r.readyAt?.toDate ? r.readyAt.toDate() : new Date();
    const day    = issueDate.getDate();
    const month  = issueDate.toLocaleString('en-PH', { month: 'long' }).toUpperCase();
    const year   = issueDate.getFullYear();

    // Age — compute from dateOfBirth if present, else read direct age field
    const age = resolveAge(residentData);

    // Occupation — fall back chain
    const occupation = residentData.occupation
        || residentData.work
        || residentData.jobTitle
        || residentData.job
        || residentData.civilStatus
        || '—';

    // "Issued in" = formatted issue date (e.g. "MAY 11, 2026")
    const issuedInDate = issueDate.toLocaleDateString('en-PH', {
        year: 'numeric', month: 'long', day: 'numeric'
    }).toUpperCase();

    const setText = (id, val) => {
        const node = el(id);
        if (node) node.textContent = (val !== undefined && val !== null) ? String(val) : '—';
    };

    setText('dp-cert-title',  r.documentType  || '(CERTIFICATE NAME)');
    setText('dp-name',        r.residentName  || '—');
    setText('dp-age',         age);
    setText('dp-occupation',  occupation);
    setText('dp-day',         ordinal(day));
    setText('dp-month',       month);
    setText('dp-year',        year);
    setText('dp-doc-code',    r.docCode       || '—');
    setText('dp-ref-no',      r.referenceNo   || '—');
    setText('dp-issued-in',   issuedInDate);
    setText('dp-expiration',  formatExpiryDate(r.expiresAt));
    setText('dp-issued-in-2', issuedInDate);

    // Apply admin corrections stored on the request (docOverrides).
    // These live on the request only — the resident profile is never changed.
    paintDocument(effectiveValues(baseValues(r, residentData), r.docOverrides));

    // Generate QR
    const qrWrap = el('dp-qr-wrap');
    if (qrWrap) {
        qrWrap.innerHTML = '';
        const canvas = document.createElement('canvas');
        canvas.id = 'dp-qr-canvas';
        qrWrap.appendChild(canvas);
        setTimeout(() => {
            new QRious({
                element: canvas,
                value:   r.qrContent || r.referenceNo || 'NO-QR',
                size:    100,
                backgroundAlpha: 1,
                foreground: '#1B3A6B',
                background: '#ffffff',
                level: 'H'
            });
        }, 120);
    }

    overlay.classList.add('show');

    // Assigned (not added) so re-opening the preview never stacks duplicate handlers
    el('dp-close').onclick = () => overlay.classList.remove('show');
    el('dp-print').onclick = () => printDocument();
}

// =============================================
// Print / Save PDF
// Embeds all certificate CSS + converts QR
// canvas to a static <img> so it prints correctly
// =============================================
function printDocument() {
    // Admin-made template: print the exact same pages that are shown in the preview
    if (templateView && templateView.active) {
        templateView.print('Barangay Document');
        return;
    }

    const content = el('doc-preview-content');
    if (!content) return;

    // 1. Capture the QR canvas as a PNG data URL BEFORE opening the new window
    //    (canvas pixels are lost when transferred via innerHTML/outerHTML)
    const qrCanvas = el('dp-qr-canvas');
    let qrDataUrl = '';
    if (qrCanvas) {
        try { qrDataUrl = qrCanvas.toDataURL('image/png'); } catch (e) { /* tainted canvas — skip */ }
    }

    // 2. Deep-clone the certificate so we can safely mutate it
    const clone = content.cloneNode(true);

    // 3. Replace the <canvas> inside the clone with a static <img>
    if (qrDataUrl) {
        const cloneCanvas = clone.querySelector('#dp-qr-canvas');
        if (cloneCanvas) {
            const img = document.createElement('img');
            img.src = qrDataUrl;
            img.style.cssText = 'width:100px;height:100px;display:block;';
            cloneCanvas.replaceWith(img);
        }
    }

    // 4. Also grab the barangay seal src so it resolves in the new window
    const sealImg = content.querySelector('.bry-seal img');
    const sealSrc = sealImg ? sealImg.src : ''; // absolute URL — safe to reuse

    // 5. Open a clean print window with all certificate styles embedded
    const win = window.open('', '_blank', 'width=900,height=750');
    if (!win) {
        alert('Pop-up blocked. Please allow pop-ups for this site and try again.');
        return;
    }

    win.document.write(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <title>Barangay Document</title>
  <link
    href="https://fonts.googleapis.com/css2?family=Nunito:wght@400;600;700;800&family=Poppins:wght@600;700;800&display=swap"
    rel="stylesheet"
  >
  <style>
    /* ── Reset ── */
    * { margin: 0; padding: 0; box-sizing: border-box; }

    /* ── Page ── */
    body {
      background: #fff;
      display: flex;
      justify-content: center;
      padding: 30px;
      font-family: 'Palatino Linotype', 'Book Antiqua', Palatino, serif;
    }

    /* ── Certificate Paper ── */
    .bry-doc {
      background: #fff;
      border: 3px solid #111;
      padding: 48px 56px 38px;
      font-family: 'Palatino Linotype', 'Book Antiqua', Palatino, serif;
      color: #111;
      width: 720px;
      max-width: 100%;
    }

    /* ── Header ── */
    .bry-header {
      display: flex;
      align-items: center;
      gap: 20px;
      margin-bottom: 18px;
    }
    .bry-seal {
      width: 84px;
      height: 84px;
      flex-shrink: 0;
    }
    .bry-seal img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .bry-header-text {
      text-align: center;
      flex: 1;
      padding-right: 100px;
    }
    .bry-republic {
      font-size: 12px;
      letter-spacing: 0.04em;
      line-height: 1.7;
      font-variant: small-caps;
    }
    .bry-name {
      font-size: 32px;
      font-weight: 900;
      letter-spacing: 0.02em;
      margin-top: 4px;
    }

    /* ── Divider ── */
    .bry-divider {
      height: 5px;
      background: #111;
      margin: 14px 0 26px;
    }

    /* ── Office label ── */
    .bry-office {
      text-align: center;
      font-size: 12px;
      letter-spacing: 0.16em;
      font-family: Arial, sans-serif;
      margin-bottom: 10px;
    }

    /* ── Certificate title ── */
    .bry-cert-title {
      text-align: center;
      font-size: 26px;
      font-weight: 900;
      text-decoration: underline;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin-bottom: 24px;
    }

    /* ── "To Whom It May Concern" ── */
    .bry-subject {
      font-size: 13px;
      font-weight: 900;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      margin-bottom: 16px;
      font-family: Arial, sans-serif;
    }

    /* ── Body text ── */
    .bry-body {
      text-align: center;
      font-size: 13px;
      line-height: 1.9;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin-bottom: 20px;
    }
    .bry-field { text-decoration: underline; }

    /* ── Footer ── */
    .bry-footer {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      margin-top: 26px;
      gap: 20px;
    }
    .bry-meta {
      font-size: 11px;
      line-height: 2;
      font-family: Arial, sans-serif;
      letter-spacing: 0.03em;
      margin-bottom: 8px;
    }

    /* ── QR box ── */
    .bry-qr-box {
      width: 100px;
      height: 100px;
      background: #d8d8d8;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .bry-qr-label {
      font-size: 10px;
      font-family: Arial, sans-serif;
      font-weight: 700;
      letter-spacing: 0.08em;
      margin-top: 5px;
      margin-left: 20px;
    }

    /* ── Signature block ── */
    .bry-sign { text-align: center; }
    .bry-sign-name {
      font-size: 15px;
      font-weight: 900;
      letter-spacing: 0.04em;
    }
    .bry-sign-role {
      font-size: 11px;
      font-family: Arial, sans-serif;
      letter-spacing: 0.08em;
    }
    .bry-sign-sys { margin-top: 14px; }
    .bry-sys-name {
      font-size: 14px;
      font-weight: 900;
      letter-spacing: 0.08em;
    }
    .bry-sys-sub {
      font-size: 10px;
      font-family: Arial, sans-serif;
      letter-spacing: 0.1em;
    }

    /* ── Print tweaks ── */
    @media print {
      body { padding: 0; }
      .bry-doc { border: 3px solid #111 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  ${clone.outerHTML}
</body>
</html>`);

    win.document.close();

    // Wait for fonts/images to load before triggering print dialog
    win.addEventListener('load', () => {
        setTimeout(() => {
            win.focus();
            win.print();
            // Delay close so "Save as PDF" dialog has time to appear
            setTimeout(() => win.close(), 1000);
        }, 400);
    });
}

function ordinal(n) {
    const s = ['th','st','nd','rd'];
    const v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function resolveAge(rd) {
    // Registration stores field as 'birthday' (plain string "YYYY-MM-DD")
    const dob = rd.birthday;
    if (!dob) return '—';
    return computeAge(dob);
}

function computeAge(dob) {
    if (!dob) return '—';
    // birthday is stored as "YYYY-MM-DD" string — parse safely without timezone shift
    const [y, m, d] = String(dob).split('-').map(Number);
    if (!y || !m || !d) return '—';
    const today = new Date();
    let age = today.getFullYear() - y;
    const mDiff = today.getMonth() + 1 - m;
    if (mDiff < 0 || (mDiff === 0 && today.getDate() < d)) age--;
    return age;
}

function formatExpiryDate(val) {
    if (!val) return '—';
    const d = val?.toDate ? val.toDate() : new Date(val);
    return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
}

// =============================================
// Tab Filter
// =============================================
function filterByStatus(status) {
    const cards = document.querySelectorAll('.request-card');
    let visible = 0;
    cards.forEach(card => {
        const show = status === 'all' || card.dataset.status === status;
        card.style.display = show ? '' : 'none';
        if (show) visible++;
    });
    el('emptyState')?.classList.toggle('show', visible === 0);
}

// Expose for inline onclick in HTML tabs
window.filterTab = function (status, tabEl) {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tabEl.classList.add('active');
    filterByStatus(status);
};

// =============================================
// Modal Controls (exposed for HTML onclick)
// =============================================
window.openModal = function () {
    el('modalOverlay')?.classList.add('show');
    refreshPriorityUI();
};
window.closeModal = function () {
    el('modalOverlay')?.classList.remove('show');
    el('photoOverlay')?.classList.remove('show');
    reqPhotoReset();
    pregnancyReset();
};
window.closeModalOutside = function (e) {
    if (e.target === el('modalOverlay')) window.closeModal();
};
window.selectDoc = function (btn) {
    document.querySelectorAll('.doc-type-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
};
window.closeDone = function () {
    el('successOverlay')?.classList.remove('show');
};

// =============================================
// Doc Icon Map
// Falls back to hardcoded map if Firestore icon isn't loaded yet
// =============================================
function docIcon(name) {
    if (docsIconMap[name]) return docsIconMap[name];
    const fallback = {
        'Barangay Clearance': 'Icons/barangayclearance.png',
        'Cert. of Residency': 'Icons/certificateofresidency.png',
        'Cert. of Indigency': 'Icons/certificateofindigency.png',
        'Business Clearance': 'Icons/barangaybusinessclearance.png',
        'Job Seeker Cert.': 'Icons/firsttimejobseekercertificate.png',
        'Good Moral Char.': 'Icons/certificateofgoodmoralcharacter.png',
        'Solo Parent Cert.': 'Icons/soloparentcertificate.png',
        'Working Permit': 'Icons/workingpermit.png'
    };
    return fallback[name] || 'Icons/barangayclearance.png';
}

// Reasons can contain admin-typed text ("Other"), so escape before innerHTML
function escapeHtml(v) {
    return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}