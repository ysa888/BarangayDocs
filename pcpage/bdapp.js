// =============================================
// bdapp.js — BarangayDocs App Logic
// Covers: home, account, request, scanqr pages
// Requires: bdlogsign.js handles login/register
// =============================================

import { initializeApp }      from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { getAnalytics }       from "https://www.gstatic.com/firebasejs/12.12.1/firebase-analytics.js";
import {
    getAuth,
    onAuthStateChanged,
    signOut,
    updatePassword,
    sendPasswordResetEmail,
    EmailAuthProvider,
    reauthenticateWithCredential,
    verifyBeforeUpdateEmail
} from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";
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
    serverTimestamp,
    getDocs,
    updateDoc,
    setDoc,
    increment
} from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { checkFace, preloadFaceCheck, FACE_CHECK_MESSAGES } from "./facecheck.js";

// =============================================
// Firebase Config & Init
// (same project as bdlogsign.js)
// =============================================
const firebaseConfig = {
    apiKey:            "AIzaSyDqRAX7DEFl2r6JbDpdsEOkip3jblgRTag",
    authDomain:        "barangaydocs-df957.firebaseapp.com",
    projectId:         "barangaydocs-df957",
    storageBucket:     "barangaydocs-df957.firebasestorage.app",
    messagingSenderId: "1006488581565",
    appId:             "1:1006488581565:web:b1269001298ff935838ed4",
    measurementId:     "G-YG0Y575BRD"
};

const app       = initializeApp(firebaseConfig);
const analytics = getAnalytics(app);
const auth      = getAuth(app);
const db        = getFirestore(app);

// =============================================
// Helpers
// =============================================
const el = (id) => document.getElementById(id);

/** Format Firestore Timestamp or ISO string to readable date */
function formatDate(val) {
    if (!val) return '—';
    const d = val?.toDate ? val.toDate() : new Date(val);
    return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
}

/** Relative time: "2m ago", "3h ago", "1d ago", or full date */
function formatRelativeTime(val) {
    if (!val) return '—';
    const d = val?.toDate ? val.toDate() : new Date(val);
    const diffMs   = Date.now() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHrs  = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHrs / 24);
    if (diffMins <  1)  return 'Just now';
    if (diffMins < 60)  return `${diffMins}m ago`;
    if (diffHrs  < 24)  return `${diffHrs}h ago`;
    if (diffDays <  7)  return `${diffDays}d ago`;
    return formatDate(val);
}

/** Notification time: real clock time, e.g. "Just now", "12m ago", "Today, 3:45 PM", "Yesterday, 9:10 AM", "Nov 20, 2:05 PM" */
function toDateSafe(val) {
    if (!val) return null;
    const d = val?.toDate ? val.toDate() : (typeof val?.seconds === 'number' ? new Date(val.seconds * 1000) : new Date(val));
    return isNaN(d) ? null : d;
}
function formatNotifTime(val) {
    const d = toDateSafe(val);
    if (!d) return 'Just now';                      // server time not filled in yet (brand-new write)
    const mins = Math.floor((Date.now() - d.getTime()) / 60000);
    if (mins < 1)  return 'Just now';
    if (mins < 60 && mins >= 0) return `${mins}m ago`;
    const clock = d.toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', hour12: true });
    const startOf = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const dayDiff = Math.round((startOf(new Date()) - startOf(d)) / 86400000);
    if (dayDiff === 0) return `Today, ${clock}`;
    if (dayDiff === 1) return `Yesterday, ${clock}`;
    const sameYear = d.getFullYear() === new Date().getFullYear();
    const date = d.toLocaleDateString('en-PH', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
    return `${date}, ${clock}`;
}
function formatFullDateTime(val) {
    const d = toDateSafe(val);
    return d ? d.toLocaleString('en-PH', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
}

/** Generate a reference number: BRY-YYYY-XXXXX */
function generateRef() {
    const year = new Date().getFullYear();
    const rand = String(Math.floor(10000 + Math.random() * 90000));
    return `BRY-${year}-${rand}`;
}

/** Get initials from a name string */
function getInitials(name) {
    if (!name) return '?';
    const parts = name.trim().split(' ');
    return (parts[0][0] + (parts[parts.length - 1][0] || '')).toUpperCase();
}

/** Cloudinary URL -> small face-cropped thumbnail (falls back to original URL) */
function faceThumb(url) {
    if (!url || !url.includes('/upload/')) return url;
    return url.replace('/upload/', '/upload/c_fill,g_face,w_160,h_160,f_auto,q_auto/');
}

// Make avatar circles clip the photo on every resident page
(function injectAvatarCss() {
    const st = document.createElement('style');
    st.textContent =
        '.user-avatar, .profile-avatar { overflow: hidden; }' +
        '.user-avatar img, .profile-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }';
    document.head.appendChild(st);
})();

/** Show the resident's face photo in an avatar element; initials if missing or broken */
function setAvatar(av, faceUrl, initials) {
    av.textContent = initials;
    if (!faceUrl) return;
    const img = new Image();
    img.alt = '';
    img.onload = () => av.replaceChildren(img);
    img.src = faceThumb(faceUrl);
}

// =============================================
// PAGE DETECTION
// =============================================
const page = {
    isHome:    document.title.includes('Home'),
    isAccount: document.title.includes('Account'),
    isRequest: document.title.includes('Request'),
    isScanQR:  document.title.includes('Scan'),
};

// =============================================
// AUTH GUARD — redirect to login if not signed in
// =============================================
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = 'barangaydocs_login.html';
        return;
    }

    // Fetch resident data from Firestore
    const userDoc = await getDoc(doc(db, 'residents', user.uid));
    if (!userDoc.exists()) {
        await signOut(auth);
        window.location.href = 'barangaydocs_login.html';
        return;
    }

    const userData = userDoc.data();

    // Extra safety: re-check approval status on every page load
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

    // Admin redirect safety: admins should not use resident pages
    if (userData.role === 'admin') {
        window.location.href = 'admin/admin_dashboard.html';
        return;
    }

    // ── Run page-specific logic ──
    populateSidebar(userData);

    if (page.isHome)    initHome(user, userData);
    if (page.isAccount) initAccount(user, userData);
    // Request page is handled entirely by request.js. Running initRequest here too
    // wired a second submit handler on the same button, so every request was saved twice.
    // if (page.isRequest) initRequest(user, userData);
    if (page.isScanQR)  initScanQR(user, userData);
});

// =============================================
// SIDEBAR — populate user info on every page
// =============================================
function getFullAddress(userData) {
    // "House No./Street, Barangay, City, Province" — skips anything missing
    const parts = [
        userData.houseNumber,
        userData.barangay || 'Barangay Banicain',
        userData.city     || 'Olongapo City',
        userData.province
    ].map(p => String(p || '').trim()).filter(Boolean);
    return parts.join(', ');
}

function populateSidebar(userData) {
    // Style for the address line — injected here so every page matches the
    // role line (same font, size and color) without editing each page's CSS
    if (!document.getElementById('bdUserAddressStyle')) {
        const st = document.createElement('style');
        st.id = 'bdUserAddressStyle';
        st.textContent = `.sidebar-user .user-address { font-family: 'Nunito', sans-serif; font-size: 11px; font-weight: 400; color: rgba(255,255,255,0.5); line-height: 1.4; margin-top: 2px; word-break: break-word; }
.sidebar-user .user-address:empty { display: none; }`;
        document.head.appendChild(st);
    }

    const fullName = `${userData.firstName} ${userData.middleName ? userData.middleName.charAt(0) + '. ' : ''}${userData.lastName}`;
    const displayName = fullName.toUpperCase();   // display only - stored data stays as typed

    // Avatar initials
    document.querySelectorAll('.user-avatar').forEach(av => {
        setAvatar(av, userData.faceUrl, getInitials(displayName));
    });

    // Name & role
    document.querySelectorAll('.user-name').forEach(n => n.textContent = displayName);
    document.querySelectorAll('.user-role').forEach(r => {
        r.textContent = 'Resident';

        // Full home address, shown under the role
        let addr = r.parentElement.querySelector('.user-address');
        if (!addr) {
            addr = document.createElement('div');
            addr.className = 'user-address';
            r.insertAdjacentElement('afterend', addr);
        }
        const full = getFullAddress(userData);
        addr.textContent = full;
        addr.title = full;
    });
}

// =============================================
// LOGOUT — wire up all logout buttons/modals
// =============================================
document.addEventListener('DOMContentLoaded', () => {

    // Sidebar logout button (direct click)
    document.querySelectorAll('.logout-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.preventDefault();
            const modal = el('logoutModal');
            if (modal) {
                modal.classList.add('show');
            } else {
                await doLogout();
            }
        });
    });

    // Modal confirm sign-out buttons
    document.querySelectorAll('.btn-logout').forEach(btn => {
        btn.addEventListener('click', async () => {
            await doLogout();
        });
    });

    // Account page sign-out button
    const signoutBtn = document.querySelector('.signout-btn');
    if (signoutBtn) {
        signoutBtn.addEventListener('click', () => {
            const modal = el('logoutModal');
            if (modal) modal.classList.add('show');
        });
    }
});

async function doLogout() {
    await signOut(auth);
    window.location.href = 'barangaydocs_login.html';
}

// =============================================
// =============================================
// HOME PAGE
// =============================================
// =============================================
async function initHome(user, userData) {
    const fullName = `${userData.firstName} ${userData.middleName ? userData.middleName.charAt(0) + '. ' : ''}${userData.lastName}`;
    const displayName = fullName.toUpperCase();   // display only - stored data stays as typed

    // Update user card
    const ucName = document.querySelector('.uc-name');
    const ucAddr = document.querySelector('.uc-addr');
    if (ucName) ucName.textContent = displayName;
    if (ucAddr) ucAddr.textContent = `${userData.barangay || 'Barangay Banicain'}, ${userData.city || 'Olongapo City'}`;

    // Available / unavailable documents (live from the admin's documents list)
    listenHomeDocuments(user, userData, fullName);

    // Floating AI assistant (Stage 3). Isolated so a chatbot problem can never break the page.
    try { initChatbot(user, userData); } catch (e) { console.error('Chatbot failed to start:', e); }

    // ── Notification button toggle ──
    const notifBtn      = el('notifBtn');
    const notifDropdown = el('notifDropdown');
    if (notifBtn && notifDropdown) {
        notifBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            notifDropdown.classList.toggle('show');
        });
        document.addEventListener('click', (e) => {
            if (!notifDropdown.contains(e.target) && !notifBtn.contains(e.target)) {
                notifDropdown.classList.remove('show');
            }
        });
    }

    // Notifications addressed to this resident (status changes, profile change results)
    onSnapshot(query(collection(db, 'notifications'), where('uid', '==', user.uid)), (snap) => {
        notifState.notifs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderNotifs();
    }, (err) => console.error('Notifications listener failed (check Firestore rules):', err));

    // Live stats from Firestore
    const reqRef = collection(db, 'requests');
    const q = query(reqRef, where('uid', '==', user.uid));

    onSnapshot(q, (snapshot) => {
        let total = 0, pending = 0, ready = 0, rejected = 0, released = 0;

        snapshot.forEach(d => {
            const status = d.data().status;
            total++;
            if (status === 'pending' || status === 'processing') pending++;
            else if (status === 'ready') ready++;
            else if (status === 'rejected') rejected++;
            else if (status === 'released') released++;
        });

        // Stat cards
        const statNums = document.querySelectorAll('.stat-num');
        if (statNums[0]) statNums[0].textContent = total;
        if (statNums[1]) statNums[1].textContent = pending;
        if (statNums[2]) statNums[2].textContent = ready;
        if (statNums[3]) statNums[3].textContent = rejected;
        if (statNums[4]) statNums[4].textContent = released;

        // User card pills
        const pills = document.querySelectorAll('.pill');
        pills.forEach(pill => {
            if (pill.classList.contains('pending'))  pill.textContent = `Pending: ${pending}`;
            if (pill.classList.contains('ready'))    pill.textContent = `Ready: ${ready}`;
            if (pill.classList.contains('rejected')) pill.textContent = `Rejected: ${rejected}`;
            if (pill.classList.contains('released')) pill.textContent = `Released: ${released}`;
        });

        // Notification dropdown — show all requests with time (sort client-side)
        const sorted = [...snapshot.docs].sort((a, b) => {
            const aT = a.data().createdAt?.toMillis?.() ?? 0;
            const bT = b.data().createdAt?.toMillis?.() ?? 0;
            return bT - aT;
        });
        notifState.reqs = sorted;
        renderNotifs();
    });
}

// ── Home page: document cards from Firestore ──
// Oldest first (what the admin added first is shown first).
// status === 'active'  → "Available Documents" (click opens the request modal with it selected)
// anything else        → "Unavailable Documents" (greyed out, not clickable)
function listenHomeDocuments(user, userData, fullName) {
    homeReqCtx = { user, userData, fullName };
    const grid   = el('docGrid');
    const unGrid = el('unavailGrid');
    if (!grid) return;

    const buildCard = (d) => {
        const card = document.createElement('div');
        card.className = 'doc-card';
        card.innerHTML = `
            <div class="doc-icon-area">
                <img src="${escapeHtml(d.icon || 'Icons/barangayclearance.png')}" alt=""
                     onerror="this.style.display='none'; this.nextElementSibling.style.display='flex'">
                <div class="icon-ph" style="display:none;">No Icon</div>
            </div>
            <div class="doc-label">${escapeHtml(d.name || '—')}</div>`;
        return card;
    };

    onSnapshot(collection(db, 'documents'), (snap) => {
        const docs = snap.docs
            .map(d => ({ id: d.id, ...d.data() }))
            .sort((a, b) => {
                const at = a.createdAt?.toMillis?.() ?? 0;
                const bt = b.createdAt?.toMillis?.() ?? 0;
                return (at - bt) || (a.name || '').localeCompare(b.name || '');
            });

        // Home shows only the 8 most recently added in each list (still oldest → newest).
        // Everything is still reachable from "View All" / the New Document Request modal.
        const HOME_LIMIT  = 8;
        homeActiveDocs    = docs.filter(d => d.status === 'active');
        refreshHomeRequestGrid();   // if the pop-up is open, keep its list live
        const available   = homeActiveDocs.slice(-HOME_LIMIT);
        const unavailable = docs.filter(d => d.status !== 'active').slice(-HOME_LIMIT);

        grid.replaceChildren();
        if (!available.length) {
            grid.innerHTML = '<div class="doc-grid-empty">No documents available at this time.</div>';
        }
        available.forEach(d => {
            const card = buildCard(d);
            // Opens the request pop-up right here on the dashboard (no page change)
            card.addEventListener('click', () => openHomeRequestModal(d.id));
            grid.appendChild(card);
        });

        if (unGrid) {
            unGrid.replaceChildren();
            if (!unavailable.length) {
                unGrid.innerHTML = '<div class="doc-grid-empty">No unavailable documents.</div>';
            }
            unavailable.forEach(d => unGrid.appendChild(buildCard(d)));
        }

        // keep the search box filter applied after a live update
        const q = (el('searchInput')?.value || '').toLowerCase();
        if (q) {
            grid.querySelectorAll('.doc-card').forEach(c => {
                c.style.display = c.querySelector('.doc-label').textContent.toLowerCase().includes(q) ? '' : 'none';
            });
        }
    }, (err) => {
        console.error('Documents listener failed (check Firestore rules):', err);
        grid.innerHTML = '<div class="doc-grid-empty">Could not load documents.</div>';
    });
}

// =============================================
// HOME — "New Document Request" pop-up
// Opens on top of the dashboard when a resident clicks a document card.
// Saves to the same `requests` collection / fields as barangaydocs_request.html.
// =============================================
let homeActiveDocs      = [];      // every active document (live)
let homeReqCtx          = null;    // { user, userData, fullName }
let homeReqSelectedId   = null;
let homeReqSubmitting   = false;

// ---- Required live photo (same rule as the Requests page) ----
const HQ_CLOUDINARY_CLOUD  = 'ddizbxtdd';
const HQ_CLOUDINARY_PRESET = 'barangaydocs_preset';
let hqPhotoBlob = null, hqPhotoStream = null, hqPhotoPreviewUrl = null;
let hqFaceCheck = null;      // 'passed' | 'skipped' for the accepted photo
let hqPhotoSeq = 0;          // changes when the camera stops, so a late check result is ignored

async function hqUploadPhoto(file) {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('upload_preset', HQ_CLOUDINARY_PRESET);
    fd.append('folder', 'barangaydocs/request_photos');
    const res = await fetch(`https://api.cloudinary.com/v1_1/${HQ_CLOUDINARY_CLOUD}/image/upload`, { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Photo upload failed');
    const data = await res.json();
    return { url: data.secure_url, publicId: data.public_id };
}

function hqPhotoError(msg) {
    const e = el('hqPhotoErr'); if (e) e.textContent = msg || '';
    el('hqPhotoBox')?.classList.toggle('err', !!msg);
}
function hqPhotoStopStream() {
    hqPhotoSeq++;
    const snap = el('hqPhotoSnapBtn'); if (snap) { snap.disabled = false; snap.textContent = 'Capture'; }
    if (hqPhotoStream) { hqPhotoStream.getTracks().forEach(t => t.stop()); hqPhotoStream = null; }
    const v = el('hqPhotoVideo'); if (v) v.srcObject = null;
}
function hqPhotoRender(state) {
    const box = el('hqPhotoBox'); if (!box) return;
    box.dataset.state = state;
    box.classList.toggle('has-photo', state === 'done');
    const cam = el('hqPhotoCamBtn'), snap = el('hqPhotoSnapBtn');
    if (cam)  { cam.hidden = state === 'live'; cam.textContent = state === 'done' ? 'Retake' : 'Open Camera'; }
    if (snap) snap.hidden = state !== 'live';
}
function hqPhotoReset() {
    hqPhotoStopStream();
    hqPhotoBlob = null;
    hqFaceCheck = null;
    if (hqPhotoPreviewUrl) { URL.revokeObjectURL(hqPhotoPreviewUrl); hqPhotoPreviewUrl = null; }
    const img = el('hqPhotoImg'); if (img) img.removeAttribute('src');
    hqPhotoError('');
    hqPhotoRender('idle');
}
function hqPhotoLayoutOval() {
    const box = el('hqPhotoBox'), v = el('hqPhotoVideo');
    if (!box || !v || !v.videoWidth) return;
    const aspect = v.videoWidth / v.videoHeight;
    box.style.aspectRatio = v.videoWidth + ' / ' + v.videoHeight;
    box.style.width = '';
    requestAnimationFrame(() => {
        let r = box.getBoundingClientRect();
        const maxH = window.innerHeight * 0.5;
        if (r.height > maxH) { box.style.width = Math.round(maxH * aspect) + 'px'; r = box.getBoundingClientRect(); }
        let oh = r.height * 0.8, ow = oh * 0.75;
        if (ow > r.width * 0.85) { ow = r.width * 0.85; oh = ow / 0.75; }
        box.style.setProperty('--ow', ow + 'px');
        box.style.setProperty('--oh', oh + 'px');
    });
}
window.addEventListener('resize', () => { if (el('hqPhotoBox')?.dataset.state === 'live') hqPhotoLayoutOval(); });

async function hqPhotoStartCamera() {
    const video = el('hqPhotoVideo');
    hqPhotoError('');
    hqPhotoBlob = null;          // retaking: the old photo no longer counts
    hqFaceCheck = null;
    preloadFaceCheck();
    if (!navigator.mediaDevices?.getUserMedia) {
        return hqPhotoError('Camera is not available on this device or browser. Open BarangayDocs in a browser with camera support (HTTPS).');
    }
    try {
        hqPhotoStopStream();
        hqPhotoStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
        video.srcObject = hqPhotoStream;
        await video.play();
        hqPhotoRender('live');
        hqPhotoLayoutOval();
    } catch (err) {
        console.error('Camera error:', err);
        hqPhotoStopStream();
        hqPhotoRender('idle');
        hqPhotoError('Could not open the camera. Please allow camera access, then tap "Open Camera".');
    }
}
function hqPhotoSnap() {
    const v = el('hqPhotoVideo');
    if (!v.videoWidth) return hqPhotoError('Camera is still starting. Try again.');
    const scale = Math.min(1, 900 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    const seq = hqPhotoSeq, snapBtn = el('hqPhotoSnapBtn');
    snapBtn.disabled = true; snapBtn.textContent = 'Checking…';
    hqPhotoError('');
    c.toBlob(async b => {
        const result = b ? await checkFace(b) : null;
        if (seq !== hqPhotoSeq) return;          // closed or restarted while checking
        snapBtn.disabled = false; snapBtn.textContent = 'Capture';
        if (!b) return hqPhotoError('Could not capture the photo. Please try again.');
        if (FACE_CHECK_MESSAGES[result]) return hqPhotoError(FACE_CHECK_MESSAGES[result]);   // camera stays on
        hqPhotoStopStream();
        hqFaceCheck = result;
        hqPhotoBlob = b;
        if (hqPhotoPreviewUrl) URL.revokeObjectURL(hqPhotoPreviewUrl);
        hqPhotoPreviewUrl = URL.createObjectURL(b);
        el('hqPhotoImg').src = hqPhotoPreviewUrl;
        hqPhotoError('');
        hqPhotoRender('done');
    }, 'image/jpeg', 0.85);
}

function hqShowStep(step) {
    el('hqStepDetails').hidden = step !== 'details';
    el('hqStepPhoto').hidden   = step !== 'photo';
}

// ---- Priority (same rule as the Requests page): only a sector staff marked 'verified' counts.
//      Pregnancy needs proof and a due date, so it is declared on the Requests page.
const HQ_PRIORITY_LABELS = { pwd: 'PWD', senior: 'Senior Citizen' };

function hqVerifiedSector(r) {
    return ['pwd', 'senior'].find(k => r[k + 'Status'] === 'verified') || null;   // PWD first
}

function hqPriorityFields(r) {
    const sector = hqVerifiedSector(r);
    return {
        prioritySector:        sector,
        priorityStatus:        sector ? 'verified' : null,
        priorityRank:          sector ? 1 : 0,
        priorityProofUrl:      (sector && r[sector + 'ProofUrl']) || null,
        priorityProofPublicId: (sector && r[sector + 'ProofPublicId']) || null,
        priorityExpiresAt:     null
    };
}

/** Reads the resident record fresh and shows the priority line in the pop-up */
async function hqRefreshPriority() {
    if (!homeReqCtx) return;
    let r = homeReqCtx.userData;
    try {
        const snap = await getDoc(doc(db, 'residents', homeReqCtx.user.uid));
        if (snap.exists()) r = snap.data();
    } catch (err) {
        console.warn('Could not read priority status:', err);   // submit reads it again
    }
    const sector = hqVerifiedSector(r);
    const male = String(r.sex || '').trim().toLowerCase() === 'male';
    el('hqPriority').hidden = !sector;
    if (sector) el('hqPriority').textContent = `Priority: ${HQ_PRIORITY_LABELS[sector]} (verified)`;
    el('hqPregnantNote').hidden = !!sector || male;
}

function hqUpdatePregnantLink() {
    const link = el('hqPregnantLink');
    if (link) link.href = 'barangaydocs_request.html'
        + (homeReqSelectedId ? `?doc=${encodeURIComponent(homeReqSelectedId)}` : '');
}

const HOME_REQ_PURPOSES = ['Employment', 'Travel', 'Medical', 'School / Scholarship',
    'Government Requirement', 'Loan Application', 'Business', 'Other'];

function ensureHomeRequestModal() {
    if (el('hqOverlay')) return;

    const style = document.createElement('style');
    style.textContent = `
    .hq-overlay { display:none; position:fixed; inset:0; background:rgba(0,0,0,0.5); z-index:800; align-items:center; justify-content:center; padding:16px; }
    .hq-overlay.show { display:flex; }
    .hq-modal { background:var(--card-bg,#fff); border-radius:24px; padding:0; width:100%; max-width:540px; max-height:88vh; overflow:hidden; display:flex; flex-direction:column; }
    .hq-scroll { padding:32px; overflow-y:auto; flex:1; min-height:0; scrollbar-width:thin; scrollbar-color:#C5D0E6 transparent; }
    .hq-scroll::-webkit-scrollbar { width:8px; }
    .hq-scroll::-webkit-scrollbar-track { background:transparent; margin:18px 0; }
    .hq-scroll::-webkit-scrollbar-thumb { background:#C5D0E6; border-radius:8px; }
    .hq-scroll::-webkit-scrollbar-thumb:hover { background:#A9B8D6; }
    .hq-title { font-family:'Poppins',sans-serif; font-size:20px; font-weight:700; color:var(--text-main); margin-bottom:4px; }
    .hq-sub { font-size:13px; color:var(--text-sub); margin-bottom:24px; }
    .hq-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:8px; margin-bottom:20px; }
    .hq-doc { padding:12px 8px; border:2px solid var(--border); border-radius:12px; text-align:center; font-size:11px; font-weight:800; color:var(--text-sub); cursor:pointer; transition:all .2s; line-height:1.3; }
    .hq-doc:hover { border-color:var(--primary); color:var(--primary); }
    .hq-doc.selected { border-color:var(--primary); background:#EEF3FB; color:var(--primary); }
    .hq-doc img { display:block; width:28px; height:28px; object-fit:contain; margin:0 auto 6px; }
    .hq-field { margin-bottom:16px; }
    .hq-field label { display:block; font-size:11px; font-weight:800; color:var(--text-sub); text-transform:uppercase; letter-spacing:.3px; margin-bottom:7px; }
    .hq-field select, .hq-field textarea { width:100%; border:2px solid var(--border); border-radius:12px; padding:12px 16px; font-family:'Nunito',sans-serif; font-size:14px; color:var(--text-main); background:var(--bg); outline:none; transition:border-color .2s; }
    .hq-field select:focus, .hq-field textarea:focus { border-color:var(--primary-light); background:#fff; }
    .hq-field textarea { height:90px; resize:none; }
    .hq-btns { display:flex; gap:12px; margin-top:20px; }
    .hq-cancel { flex:1; height:48px; background:transparent; border:2px solid var(--border); border-radius:12px; font-family:'Nunito',sans-serif; font-size:14px; font-weight:800; color:var(--text-sub); cursor:pointer; }
    .hq-submit { flex:2; height:48px; background:var(--primary); border:none; border-radius:12px; font-family:'Nunito',sans-serif; font-size:14px; font-weight:800; color:#fff; cursor:pointer; transition:background .2s; }
    .hq-submit:hover { background:var(--primary-light); }
    .hq-submit:disabled { opacity:.6; cursor:not-allowed; }
    .hq-success { background:var(--card-bg,#fff); border-radius:24px; padding:40px; text-align:center; width:100%; max-width:400px; }
    .hq-check { width:60px; height:60px; border-radius:50%; background:var(--green-bg,#D4EDDA); color:var(--green-text,#155724); font-size:30px; font-weight:800; display:flex; align-items:center; justify-content:center; margin:0 auto 16px; }
    .hq-success h3 { font-family:'Poppins',sans-serif; font-size:22px; font-weight:700; color:var(--text-main); margin-bottom:10px; }
    .hq-success p { font-size:14px; color:var(--text-sub); line-height:1.6; margin-bottom:16px; }
    .hq-ref { font-size:14px; font-weight:800; color:var(--primary); background:var(--bg); padding:10px 20px; border-radius:10px; margin-bottom:20px; }
    .hq-done { width:100%; height:48px; background:var(--primary); border:none; border-radius:12px; font-family:'Nunito',sans-serif; font-size:15px; font-weight:800; color:#fff; cursor:pointer; }
    .hq-modal [hidden] { display:none !important; }
    .hq-priority { font-size:12px; font-weight:800; color:var(--primary); background:var(--bg); border-radius:10px; padding:10px 14px; margin-bottom:4px; }
    .hq-pregnant { font-size:12px; font-weight:700; color:var(--text-sub); line-height:1.5; }
    .hq-pregnant a { color:var(--primary); font-weight:800; }
    .hq-step-note { font-size:12px; font-weight:700; color:var(--text-sub); margin-bottom:14px; }
    .hq-pbox { position:relative; width:100%; max-width:360px; aspect-ratio:3/4; margin:0 auto; border:2px dashed var(--border); border-radius:16px; background:var(--bg); overflow:hidden; display:flex; align-items:center; justify-content:center; color:var(--text-light); font-size:13px; font-weight:700; text-align:center; }
    .hq-pbox .hq-pph { padding:0 24px; line-height:1.4; }
    .hq-pblur, .hq-pring { display:none; position:absolute; pointer-events:none; }
    .hq-pbox[data-state="live"] .hq-pblur { display:block; inset:0; background:rgba(255,255,255,0.12); -webkit-backdrop-filter:blur(12px); backdrop-filter:blur(12px);
      -webkit-mask-image:radial-gradient(ellipse calc(var(--ow,60%)/2) calc(var(--oh,80%)/2) at 50% 50%, transparent 99%, #000 100%);
      mask-image:radial-gradient(ellipse calc(var(--ow,60%)/2) calc(var(--oh,80%)/2) at 50% 50%, transparent 99%, #000 100%); }
    .hq-pbox[data-state="live"] .hq-pring { display:block; left:50%; top:50%; width:var(--ow,60%); height:var(--oh,80%); transform:translate(-50%,-50%); border:3px solid #fff; border-radius:50%; box-shadow:0 0 0 1px rgba(0,0,0,.25); }
    .hq-pbox.has-photo { border-style:solid; border-color:var(--green,#28a745); }
    .hq-pbox.err { border-color:var(--red,#dc3545); }
    .hq-pbox video, .hq-pbox img { width:100%; height:100%; object-fit:cover; display:none; }
    .hq-pbox video { transform:scaleX(-1); }
    .hq-pbox[data-state="live"] video, .hq-pbox[data-state="done"] img { display:block; }
    .hq-pbox[data-state="live"] .hq-pph, .hq-pbox[data-state="done"] .hq-pph { display:none; }
    .hq-pactions { display:flex; gap:8px; margin-top:14px; }
    .hq-pbtn { flex:1; min-height:48px; border-radius:12px; border:2px solid var(--primary); background:var(--primary); color:#fff; font-family:'Nunito',sans-serif; font-size:14px; font-weight:800; cursor:pointer; }
    .hq-pbtn[hidden] { display:none !important; }
    .hq-perr { color:var(--red,#dc3545); font-size:12px; font-weight:700; margin-top:6px; text-align:center; }
    @media (max-width:640px) {
      .hq-overlay { padding:10px; }
      .hq-modal { max-height:94vh; max-height:94dvh; }
      .hq-scroll { padding:22px 18px; }
      .hq-grid { grid-template-columns:repeat(2,1fr); }
      .hq-btns { flex-direction:column-reverse; }
      .hq-cancel, .hq-submit, .hq-done { height:auto; min-height:54px; font-size:15px; }
      .hq-pbtn { min-height:54px; font-size:15px; }
      .hq-success { padding:28px; }
    }`;
    document.head.appendChild(style);

    const wrap = document.createElement('div');
    wrap.innerHTML = `
    <div class="hq-overlay" id="hqOverlay">
        <div class="hq-modal" role="dialog" aria-modal="true" aria-labelledby="hqTitle">
            <div class="hq-scroll">
            <div class="hq-title" id="hqTitle">New Document Request</div>
            <div id="hqStepDetails">
            <div class="hq-sub">Select a document type and fill in the details</div>
            <div class="hq-grid" id="hqGrid"></div>
            <div class="hq-field">
                <label for="hqPurpose">Purpose</label>
                <select id="hqPurpose">
                    <option value="">Select purpose</option>
                    ${HOME_REQ_PURPOSES.map(p => `<option>${escapeHtml(p)}</option>`).join('')}
                </select>
            </div>
            <div class="hq-field">
                <label for="hqNotes">Additional Notes (Optional)</label>
                <textarea id="hqNotes" placeholder="Any special instructions…"></textarea>
            </div>
            <div class="hq-priority" id="hqPriority" hidden></div>
            <div class="hq-pregnant" id="hqPregnantNote" hidden>Pregnant? To ask for priority, <a id="hqPregnantLink" href="barangaydocs_request.html">use the Requests page</a>.</div>
            <div class="hq-btns">
                <button type="button" class="hq-cancel" id="hqCancel">Cancel</button>
                <button type="button" class="hq-submit" id="hqNext">Next</button>
            </div>
            </div>
            <div id="hqStepPhoto" hidden>
                <div class="hq-sub">Last step · A live photo of you is required so the barangay can confirm it is really you</div>
                <div class="hq-pbox" id="hqPhotoBox" data-state="idle">
                    <div class="hq-pph">Starting camera… fit your face inside the oval</div>
                    <video id="hqPhotoVideo" playsinline muted></video>
                    <img id="hqPhotoImg" alt="Your current photo">
                    <div class="hq-pblur"></div>
                    <div class="hq-pring"></div>
                </div>
                <div class="hq-pactions">
                    <button type="button" class="hq-pbtn" id="hqPhotoCamBtn">Open Camera</button>
                    <button type="button" class="hq-pbtn" id="hqPhotoSnapBtn" hidden>Capture</button>
                </div>
                <div class="hq-perr" id="hqPhotoErr"></div>
                <div class="hq-btns">
                    <button type="button" class="hq-cancel" id="hqBack">Back</button>
                    <button type="button" class="hq-submit" id="hqSubmit">Submit Request</button>
                </div>
            </div>
            </div>
        </div>
    </div>
    <div class="hq-overlay" id="hqSuccessOverlay">
        <div class="hq-success">
            <div class="hq-check">&#10003;</div>
            <h3>Request Submitted!</h3>
            <p>Your document request has been submitted successfully. You will be notified once it is ready for pickup.</p>
            <div class="hq-ref" id="hqRef">Ref: —</div>
            <button type="button" class="hq-done" id="hqDone">Done</button>
        </div>
    </div>`;
    while (wrap.firstElementChild) document.body.appendChild(wrap.firstElementChild);

    const overlay = el('hqOverlay');
    overlay.addEventListener('click', (e) => { if (e.target === overlay) closeHomeRequestModal(); });
    el('hqCancel').addEventListener('click', closeHomeRequestModal);
    el('hqSubmit').addEventListener('click', submitHomeRequest);
    el('hqNext').addEventListener('click', () => {
        if (!homeActiveDocs.some(d => d.id === homeReqSelectedId)) return alert('Please select a document type.');
        if (!el('hqPurpose').value) return alert('Please select a purpose.');
        hqShowStep('photo');
        if (!hqPhotoBlob) hqPhotoStartCamera();      // open the camera right away
    });
    el('hqBack').addEventListener('click', () => { hqPhotoStopStream(); hqPhotoRender(hqPhotoBlob ? 'done' : 'idle'); hqShowStep('details'); });
    el('hqPhotoCamBtn').addEventListener('click', hqPhotoStartCamera);   // also "Retake"
    el('hqPhotoSnapBtn').addEventListener('click', hqPhotoSnap);
    el('hqDone').addEventListener('click', () => el('hqSuccessOverlay').classList.remove('show'));
    el('hqGrid').addEventListener('click', (e) => {
        const btn = e.target.closest('.hq-doc');
        if (!btn) return;
        homeReqSelectedId = btn.dataset.id;
        refreshHomeRequestGrid();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        closeHomeRequestModal();
        el('hqSuccessOverlay')?.classList.remove('show');
    });
}

function refreshHomeRequestGrid() {
    const grid = el('hqGrid');
    if (!grid) return;
    if (!homeActiveDocs.some(d => d.id === homeReqSelectedId)) {
        homeReqSelectedId = homeActiveDocs[0]?.id || null;   // selected doc was removed/disabled
    }
    hqUpdatePregnantLink();
    if (!homeActiveDocs.length) {
        grid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:20px;font-size:13px;font-weight:700;color:var(--text-light);">No documents available at this time.</div>';
        return;
    }
    grid.innerHTML = homeActiveDocs.map(d => `
        <div class="hq-doc${d.id === homeReqSelectedId ? ' selected' : ''}" data-id="${escapeHtml(d.id)}">
            <img src="${escapeHtml(d.icon || 'Icons/barangayclearance.png')}" alt="" onerror="this.src='Icons/barangayclearance.png'">
            ${escapeHtml(d.name || '—')}
        </div>`).join('');
}

function openHomeRequestModal(docId) {
    ensureHomeRequestModal();
    homeReqSelectedId = docId;
    refreshHomeRequestGrid();
    el('hqPurpose').value = '';
    el('hqNotes').value   = '';
    hqPhotoReset();
    hqShowStep('details');
    el('hqPriority').hidden = true;
    el('hqPregnantNote').hidden = true;
    hqRefreshPriority();
    el('hqOverlay').classList.add('show');
    el('hqPurpose').focus();
}

function closeHomeRequestModal() {
    hqPhotoStopStream();
    el('hqOverlay')?.classList.remove('show');
}

async function submitHomeRequest() {
    if (homeReqSubmitting || !homeReqCtx) return;          // ignore double-clicks while saving
    const { user, userData, fullName } = homeReqCtx;

    const picked = homeActiveDocs.find(d => d.id === homeReqSelectedId);
    if (!picked) return alert('Please select a document type.');

    const purpose = el('hqPurpose').value;
    if (!purpose) return alert('Please select a purpose.');

    if (!hqPhotoBlob) {
        hqPhotoError('Please take a live photo to continue.');
        return alert('Please take a live picture of yourself before requesting a document.');
    }

    const notes = el('hqNotes').value.trim();
    const ref = `BRY-${new Date().getFullYear()}-${String(Math.floor(10000 + Math.random() * 90000))}`;

    homeReqSubmitting = true;
    const btn = el('hqSubmit');
    btn.disabled = true; btn.textContent = 'Uploading photo…';

    try {
        // read again at submit time, so a sector verified or revoked since the page loaded counts
        const resSnap = await getDoc(doc(db, 'residents', user.uid));
        const priority = hqPriorityFields(resSnap.exists() ? resSnap.data() : {});
        const photo = await hqUploadPhoto(hqPhotoBlob);
        btn.textContent = 'Submitting…';
        await addDoc(collection(db, 'requests'), {
            uid:          user.uid,
            residentName: fullName,
            requestPhotoUrl:      photo.url,
            requestPhotoPublicId: photo.publicId,
            faceCheck:    hqFaceCheck,
            documentType: picked.name,
            purpose,
            notes,
            referenceNo:  ref,
            status:       'pending',
            barangay:     userData.barangay || 'Barangay Banicain',
            city:         userData.city     || 'Olongapo City',
            createdAt:    serverTimestamp(),
            readyAt:      null,
            rejectReason: null,
            docCode:      null,
            qrContent:    null,
            ...priority
        });

        closeHomeRequestModal();
        hqPhotoReset();
        el('hqRef').textContent = `Ref: ${ref}`;
        el('hqSuccessOverlay').classList.add('show');
    } catch (err) {
        console.error('Submit request error:', err);
        alert('Failed to submit request: ' + err.message);
    } finally {
        homeReqSubmitting = false;
        btn.disabled = false; btn.textContent = 'Submit Request';
    }
}

// ── Notification dropdown (merged: admin notifications + my requests) ──
// notifState is filled by two listeners in initHome (requests + notifications)
const notifState = { reqs: [], notifs: [] };

function renderNotifs() {
    const listEl  = el('notifList');
    const badgeEl = el('notifBadge');
    if (!listEl) return;

    const ts = (v) => v?.toMillis?.() ?? (v ? new Date(v).getTime() : 0);
    const cls = (s) => ({ approved: 'ready', released: 'released' }[s] || s || 'pending');
    const label = {
        pending: 'Pending', processing: 'Processing', approved: 'Approved',
        ready: 'Ready for Pickup', rejected: 'Rejected', released: 'Released'
    };

    const items = [
        ...notifState.notifs.map(n => ({
            kind: 'notif', id: n.id, unread: n.read !== true,
            title: n.title || 'Notification', sub: n.message || '', status: n.status,
            time: n.createdAt, href: n.type === 'profile_change' ? 'barangaydocs_account.html' : 'barangaydocs_request.html'
        })),
        ...notifState.reqs.map(d => {
            const r = d.data();
            return { kind: 'req', unread: false, title: r.documentType || 'Document Request',
                     sub: '', status: r.status || 'pending', time: r.createdAt, href: 'barangaydocs_request.html' };
        })
    ].sort((a, b) => ts(b.time) - ts(a.time)).slice(0, 12);

    const unread = notifState.notifs.filter(n => n.read !== true).length;
    if (badgeEl) {
        badgeEl.textContent = unread > 9 ? '9+' : unread;
        badgeEl.classList.toggle('show', unread > 0);
    }

    if (!items.length) {
        listEl.innerHTML = '<div class="notif-empty"><p>No notifications yet</p></div>';
        return;
    }

    listEl.innerHTML = '';
    items.forEach(it => {
        const row = document.createElement('div');
        row.className = 'notif-item';
        row.style.cursor = 'pointer';
        if (it.unread) row.style.background = 'var(--bg)';
        row.setAttribute('role', 'link');
        row.tabIndex = 0;

        const dot = document.createElement('div');
        dot.className = 'notif-dot ' + cls(it.status);
        const body = document.createElement('div');
        body.className = 'notif-item-body';
        const title = document.createElement('div');
        title.className = 'notif-item-title';
        title.textContent = it.title;
        if (it.unread) title.style.fontWeight = '900';
        const meta = document.createElement('div');
        meta.className = 'notif-item-meta';
        const st = document.createElement('span');
        st.className = 'notif-item-status ' + cls(it.status);
        st.textContent = label[it.status] || 'Update';
        const tm = document.createElement('span');
        tm.className = 'notif-item-time';
        tm.textContent = '· ' + formatNotifTime(it.time);
        tm.title = formatFullDateTime(it.time);          // hover / long-press shows the exact date and time
        meta.append(st, tm);
        body.append(title);
        if (it.sub) {
            const sub = document.createElement('div');
            sub.className = 'notif-item-time';
            sub.style.cssText = 'white-space:normal;margin-top:2px;line-height:1.4;';
            sub.textContent = it.sub;
            body.append(sub);
        }
        body.append(meta);
        row.append(dot, body);

        const go = async () => {
            if (it.kind === 'notif' && it.unread) {
                try { await updateDoc(doc(db, 'notifications', it.id), { read: true }); } catch (e) { console.error('Mark read failed:', e); }
            }
            window.location.href = it.href;
        };
        row.addEventListener('click', go);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
        listEl.appendChild(row);
    });
}

// =============================================
// =============================================
// RESIDENT CHATBOT (Stage 3)
// Floating assistant on the Home page. It calls the Stage 1 `aiChat`
// Cloud Function, which answers from the approved Firestore knowledge
// (Stage 2) and saves unanswered questions for admin review.
// No API key lives here: the Gemini key stays in Secret Manager.
// The Firebase app/auth above are reused (nothing is configured twice).
// =============================================
// =============================================
// ===== CHATBOT START =====
// The chatbot no longer calls any server or AI service. It matches the
// resident's message in the browser (chatbot-matcher.js) against the approved
// `aiKnowledge` entries in Firestore, and saves unanswered questions to
// `aiUnanswered` for admin review.
const KNOWLEDGE_COLLECTION  = 'aiKnowledge';
const UNANSWERED_COLLECTION = 'aiUnanswered';
const RATINGS_COLLECTION    = 'aiRatings';       // 1-5 star ratings given after "thank you"
const KNOWLEDGE_TTL_MS      = 5 * 60 * 1000;   // newly approved entries show up within this
const MAX_LOGGED_QUESTION   = 500;
const CHAT_MAX_LEN      = 500;    // keep in sync with maxlength in the HTML
const CHAT_STORE_MAX    = 40;     // messages kept in sessionStorage
const CHAT_SUGGESTIONS  = [
    'How do I request a document?',
    'What are the requirements for a Barangay Clearance?',
    'How long does processing take?'
];
let chatbotReady = false;

// ── Knowledge base: loaded from Firestore, indexed in the browser, cached ──
// chatbot-matcher.js is imported lazily so a problem there can never break the page.
let kbCache = null, kbLoadedAt = 0, kbPending = null;
async function loadKnowledge() {
    if (kbCache && Date.now() - kbLoadedAt < KNOWLEDGE_TTL_MS) return kbCache;
    if (!kbPending) {
        kbPending = (async () => {
            const [matcher, snap] = await Promise.all([
                import('./chatbot-matcher.js'),
                getDocs(query(collection(db, KNOWLEDGE_COLLECTION), where('status', '==', 'approved')))
            ]);
            kbCache = { matcher, index: matcher.buildIndex(snap.docs.map(d => ({ id: d.id, data: d.data() }))) };
            kbLoadedAt = Date.now();
            return kbCache;
        })().finally(() => { kbPending = null; });
    }
    try {
        return await kbPending;
    } catch (err) {
        if (kbCache) return kbCache;   // keep serving the last good copy
        throw err;
    }
}

/** SHA-1 of the normalized question = document id (same scheme the old backend used) */
async function unansweredId(key) {
    try {
        const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(key));
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) {
        let h = 5381;                                    // fallback if crypto.subtle is unavailable
        for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0;
        return 'x' + h.toString(16);
    }
}

/** One document per distinct question with a repeat counter. Only the question text is stored. */
async function logUnansweredQuestion(matcher, question, reason) {
    const text = String(question).trim().slice(0, MAX_LOGGED_QUESTION);
    const key  = matcher.normalizeText(text).slice(0, 200);
    const ref  = doc(db, UNANSWERED_COLLECTION, await unansweredId(key));
    try {
        await updateDoc(ref, { count: increment(1), lastAskedAt: serverTimestamp(), reason, status: 'new' });
    } catch (err) {
        if (err?.code !== 'not-found') throw err;
        await setDoc(ref, {
            question: text, normalized: key, reason, status: 'new', count: 1,
            firstAskedAt: serverTimestamp(), lastAskedAt: serverTimestamp()
        });
    }
}

/** Anonymous daily counter for the admin analytics page: one doc per day, only totals, no user info. */
function logChatUsage(kind) {
    if (!['answer', 'choices', 'no-match'].includes(kind)) return;          // greetings and thanks are not questions
    const d = new Date();
    const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    setDoc(doc(db, 'aiUsage', day), {
        day, asked: increment(1), answered: increment(kind === 'no-match' ? 0 : 1), updatedAt: serverTimestamp()
    }, { merge: true }).catch(e => console.warn('Could not count chat usage:', e));
}

const chatPick = (list) => list.map(c => ({ id: c.id, question: c.question }));

// ── Uploaded documents (Admin > AI Knowledge > Documents) ──
// Only used when no Q&A entry matches. The best-matching document sections are sent to the
// server (the Gemini key stays there) and the model answers ONLY from them, or says it can't.
const DOC_CHUNKS_COLLECTION = 'aiDocChunks';
const DOC_ANSWER_URL   = 'https://barangaydocs-pcpage.vercel.app/api/chatbot-answer';   // same Vercel project as api/analytics-report
const DOC_TOP_K        = 4;       // sections sent to the model
const DOC_MIN_COVERAGE = 0.34;    // share of the question's (weighted) words a section must contain
const DOC_TIMEOUT_MS   = 30000;
const DOC_ENRICH       = true;    // true = a matched Q&A answer also gets an AI "Additional info" section from documents (set false to turn off)
const DOC_GENERAL_FALLBACK = true;   // true = a question nothing else covers gets a short, labelled general AI answer (official matters are refused); false = old "no answer" reply
const DOC_SHOW_AI_ERRORS = true;   // true = when the AI part cannot load, a short note says so (instead of silently showing nothing)
const DOC_ENRICH_TIMEOUT_MS = 12000;   // if the AI add-on is slower than this, the normal Q&A answer is shown alone
let docCache = null, docLoadedAt = 0, docPending = null;

async function loadDocChunks(matcher) {
    if (docCache && Date.now() - docLoadedAt < KNOWLEDGE_TTL_MS) return docCache;
    if (!docPending) {
        docPending = (async () => {
            const snap = await getDocs(query(collection(db, DOC_CHUNKS_COLLECTION), where('status', '==', 'approved')));
            const chunks = snap.docs.map(d => {
                const x = d.data();
                return { id: d.id, docId: x.docId, name: x.docName || 'Document', text: String(x.text || ''), tokens: new Set(matcher.tokenize(x.text || '')) };
            });
            const df = new Map();
            chunks.forEach(c => c.tokens.forEach(t => df.set(t, (df.get(t) || 0) + 1)));
            docCache = { chunks, df }; docLoadedAt = Date.now();
            return docCache;
        })().finally(() => { docPending = null; });
    }
    try { return await docPending; } catch (e) { if (docCache) return docCache; throw e; }
}

function pickDocChunks(matcher, cache, text) {
    const q = matcher.tokenize(text), N = cache.chunks.length;
    if (!q.length || !N) return [];
    const idf = t => Math.log(1 + N / (1 + (cache.df.get(t) || 0)));
    const total = q.reduce((s, t) => s + idf(t), 0) || 1;
    return cache.chunks
        .map(ch => ({ ch, cov: q.reduce((s, t) => s + (ch.tokens.has(t) ? idf(t) : 0), 0) / total }))
        .filter(x => x.cov >= DOC_MIN_COVERAGE)
        .sort((a, b) => b.cov - a.cov).slice(0, DOC_TOP_K).map(x => x.ch);
}

/** A reply object, { miss } when documents were searched but the model could not answer, or null when not applicable. */
async function answerFromDocuments(matcher, text, official, related) {
    let picked;
    try { picked = pickDocChunks(matcher, await loadDocChunks(matcher), text); }
    catch (e) { console.warn('Document search unavailable:', e); return null; }
    if (!picked.length && !official) return null;

    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), official ? DOC_ENRICH_TIMEOUT_MS : DOC_TIMEOUT_MS);
    try {
        const token = await auth.currentUser.getIdToken();
        const res = await fetch(DOC_ANSWER_URL, {
            method: 'POST', signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ question: String(text).slice(0, CHAT_MAX_LEN), official: official ? String(official).slice(0, 2000) : undefined, excerpts: picked.map(p => ({ source: p.name, text: p.text.slice(0, 2000) })).concat(related || []) })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
        if (!data.answer) return { miss: 'model-no-answer' };
        const seen = new Set(), sources = [];
        picked.forEach(p => { if (!seen.has(p.docId)) { seen.add(p.docId); sources.push({ id: p.docId, category: 'Document', question: p.name }); } });
        return { reply: official
                ? '**More help (AI-generated):**\n' + String(data.answer).trim() + '\n\nPlease confirm with the barangay office if unsure.'
                : String(data.answer).trim() + '\n\nAI-generated from the barangay\'s documents. Please confirm with the barangay office if unsure.', answered: true, sources, choices: [], choicesLabel: '', kind: 'answer' };
    } catch (e) {
        console.warn('Document answer failed:', e);
        return null;                       // fall back to the normal "no answer" reply
    } finally { clearTimeout(timer); }
}

/** Nothing in the Q&A or documents covers it: a short, clearly labelled general answer. The server refuses to guess official matters (returns no answer). */
async function answerGeneral(text) {
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), DOC_TIMEOUT_MS);
    try {
        const token = await auth.currentUser.getIdToken();
        const res = await fetch(DOC_ANSWER_URL, {
            method: 'POST', signal: ctrl.signal,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ question: String(text).slice(0, CHAT_MAX_LEN), general: true })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
        if (!data.answer) return null;
        return { reply: String(data.answer).trim() + '\n\nAI-generated general answer, not official barangay information. For official matters, please contact the barangay office.',
                 answered: true, sources: [], choices: [], choicesLabel: '', kind: 'answer' };
    } catch (e) {
        console.warn('General AI answer failed:', e);
        return null;
    } finally { clearTimeout(timer); }
}

/** The fixed reply, plus a short note when the AI part could not be added. */
function aiUnavailable(fixed) {
    if (!DOC_SHOW_AI_ERRORS) return fixed;
    return { ...fixed, reply: fixed.reply + '\n\nAI help is unavailable right now. Please try again in a moment.' };
}

/** Greetings, thanks and "no answer" replies: the fixed reply first, then a short AI "More help" section. Any failure = the fixed reply alone. */
async function mixPlain(matcher, index, question, fixed) {
    if (!DOC_ENRICH) return fixed;
    const titles = Array.from(index.byId.values()).map(e => e.question).filter(Boolean)
        .sort(() => Math.random() - 0.5).slice(0, 6);
    const topics = titles.length ? [{ source: 'FAQ topics', text: 'Questions this assistant can answer:\n- ' + titles.join('\n- ') }] : [];
    const extra = await answerFromDocuments(matcher, question, fixed.reply, topics);
    if (!extra || !extra.reply) return aiUnavailable(fixed);
    return { ...fixed, reply: fixed.reply + '\n\n' + extra.reply, sources: (fixed.sources || []).concat(extra.sources) };
}

/** The official Q&A answer first, then an AI "More help" section (documents + related FAQs). Any failure = the Q&A answer alone. */
async function mixWithAI(matcher, index, entry, question, fixed) {
    if (!DOC_ENRICH) return fixed;
    const related = matcher.relatedTo(index, entry.id).slice(0, 2)
        .map(e => ({ source: 'FAQ', text: ('Q: ' + e.question + '\nA: ' + String(e.answer || '')).slice(0, 1500) }));
    const extra = await answerFromDocuments(matcher, question, entry.answer, related);
    if (!extra || !extra.reply) return aiUnavailable(fixed);
    return { ...fixed, reply: fixed.reply + '\n\n' + extra.reply, sources: fixed.sources.concat(extra.sources) };
}

/** The reply for a typed message. Same shape the old backend returned (+ `choices`). */
async function answerMessage(text) {
    const { matcher, index } = await loadKnowledge();
    const m = matcher.matchMessage(index, text);

    if (m.kind === 'greeting') return mixPlain(matcher, index, text, { reply: matcher.GREETING_REPLY, answered: false, sources: [], kind: 'greeting' });

    // "thank you" / "salamat": friendly reply, and the chat may follow it with a star rating
    if (m.kind === 'thanks') return mixPlain(matcher, index, text, { reply: matcher.thanksReply(), answered: true, thanks: true, sources: [], kind: 'thanks' });

    if (m.kind === 'answer') return mixWithAI(matcher, index, m.entry, text, { ...answerFromEntry(matcher, index, m.entry), kind: 'answer' });

    if (m.kind === 'choices') {
        return {
            reply: m.uncertain ? matcher.DID_YOU_MEAN_REPLY : matcher.CHOICES_REPLY,
            answered: true, sources: [], choices: chatPick(m.choices), choicesLabel: '', kind: 'choices'
        };
    }

    // nothing in the Q&A: try the uploaded documents before giving up
    const fromDocs = await answerFromDocuments(matcher, text);
    if (fromDocs && fromDocs.reply) return fromDocs;
    if (DOC_GENERAL_FALLBACK && !fromDocs) {            // no document section matched either
        const general = await answerGeneral(text);
        if (general) return general;
    }

    // nothing suitable: say so honestly and record the question for the admin
    let saved = false;
    try { await logUnansweredQuestion(matcher, text, (fromDocs && fromDocs.miss) || 'no-match'); saved = true; }
    catch (e) { console.warn('Could not save unanswered question:', e); }
    return mixPlain(matcher, index, text, { reply: matcher.noAnswerReply(saved), answered: false, questionSaved: saved, sources: [], kind: 'no-match' });
}

/** The reply for a clicked choice: that entry's own answer, no re-matching. */
async function answerChoice(entryId) {
    const { matcher, index } = await loadKnowledge();
    const entry = index.byId.get(entryId);
    if (!entry) {
        return { reply: 'Sorry, that question is no longer available. Please type your question again.', answered: false, sources: [] };
    }
    return mixWithAI(matcher, index, entry, entry.question, answerFromEntry(matcher, index, entry));
}

function answerFromEntry(matcher, index, entry) {
    const related = matcher.relatedTo(index, entry.id);
    return {
        reply: entry.answer.trim(),
        answered: true,
        sources: [{ id: entry.id, category: entry.category, question: entry.question }],
        choices: chatPick(related),
        choicesLabel: 'You may also want to ask:'
    };
}

/** Tiny, safe markdown: paragraphs, - / * / 1. lists and **bold**. Built from text nodes only. */
function chatInline(parent, text) {
    text.split(/(\*\*[^*]+\*\*)/g).forEach(part => {
        if (!part) return;
        if (/^\*\*[^*]+\*\*$/.test(part)) {
            const s = document.createElement('strong');
            s.textContent = part.slice(2, -2);
            parent.appendChild(s);
        } else {
            parent.appendChild(document.createTextNode(part));
        }
    });
}
function chatRenderRich(container, text) {
    container.replaceChildren();
    let para = null, list = null;
    String(text).replace(/\r\n/g, '\n').split('\n').forEach(raw => {
        const line = raw.trimEnd();
        if (!line.trim()) { para = null; list = null; return; }
        const m = line.match(/^\s*([-*•]|\d+[.)])\s+(.*)$/);
        if (m) {
            const tag = /\d/.test(m[1]) ? 'OL' : 'UL';
            if (!list || list.tagName !== tag) {
                list = document.createElement(tag);
                container.appendChild(list);
                para = null;
            }
            const li = document.createElement('li');
            chatInline(li, m[2]);
            list.appendChild(li);
        } else {
            list = null;
            if (!para) {
                para = document.createElement('p');
                container.appendChild(para);
            } else {
                para.appendChild(document.createElement('br'));
            }
            chatInline(para, line.trim());
        }
    });
}

/** `sources` shape comes from the backend; accept strings or objects, show up to 3 labels. */
function chatSourceLabels(sources) {
    if (!Array.isArray(sources)) return [];
    const out = [];
    sources.forEach(s => {
        const label = typeof s === 'string' ? s : (s && (s.question || s.title || s.category || s.id));
        if (label && typeof label === 'string' && !out.includes(label)) out.push(label.trim());
    });
    return out.slice(0, 3);
}

/** Turn a failure into a calm, resident-friendly message. */
function chatErrorInfo(err, status, timedOut) {
    if (err && err.code === 'permission-denied') return { text: 'The assistant\'s knowledge is not available right now. Please contact the barangay office.', retry: false };
    if (timedOut) return { text: 'The assistant took too long to respond. Please try again.', retry: true };
    if (!navigator.onLine) return { text: 'You appear to be offline. Check your internet connection and try again.', retry: true };
    if (status === 429) return { text: 'Too many questions at once. Please wait a moment, then try again.', retry: true };
    if (status === 400 || status === 413) return { text: 'I could not process that message. Please shorten or rephrase it.', retry: false };
    if (status === 401 || status === 403) return { text: 'Your session may have expired. Please refresh the page or sign in again.', retry: false };
    if (status) return { text: 'The assistant is having trouble right now. Please try again in a moment.', retry: true };
    return { text: 'Could not reach the assistant. Check your connection and try again.', retry: true };
}

function initChatbot(user, userData) {
    if (chatbotReady) return;
    const root = el('chatbot');
    const fab = el('chatFab'), win = el('chatWindow'), log = el('chatLog');
    const form = el('chatForm'), input = el('chatInput'), sendBtn = el('chatSend');
    const closeBtn = el('chatClose'), clearBtn = el('chatClear');
    const confirmBar = el('chatConfirm'), confirmYes = el('chatClearYes'), confirmNo = el('chatClearNo');
    const count = el('chatCount');
    if (!root || !fab || !win || !log || !form || !input || !sendBtn) return;   // markup missing: stay hidden
    chatbotReady = true;

    const storeKey = 'bd_chat_' + user.uid;
    const state = { messages: [], busy: false, reqId: 0, controller: null, failed: null };
    let typingEl = null, errorEl = null;

    // ── persistence (per resident, per browser tab) ──
    function saveStored() {
        try {
            const keep = state.messages.filter(m => !m.failed).slice(-CHAT_STORE_MAX);
            if (keep.length) sessionStorage.setItem(storeKey, JSON.stringify(keep));
            else sessionStorage.removeItem(storeKey);
        } catch (e) { /* storage blocked: chat still works in memory */ }
    }
    function loadStored() {
        try {
            const raw = JSON.parse(sessionStorage.getItem(storeKey) || '[]');
            if (!Array.isArray(raw)) return [];
            return raw.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string');
        } catch (e) { return []; }
    }
    // Wipe the saved chat when this resident signs out (listener only; logout code is untouched).
    document.querySelectorAll('.btn-logout').forEach(b => {
        b.addEventListener('click', () => { try { sessionStorage.removeItem(storeKey); } catch (e) {} });
    });

    // ── rendering ──
    const fmtTime = ts => new Date(ts).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit' });
    const scrollDown = () => { log.scrollTop = log.scrollHeight; };

    function buildMessageEl(msg) {
        const wrap = document.createElement('div');
        wrap.className = 'chat-msg ' + (msg.role === 'user' ? 'user' : 'bot') + (msg.failed ? ' failed' : '');
        const bubble = document.createElement('div');
        bubble.className = 'chat-bubble';
        if (msg.role === 'user') bubble.textContent = msg.text;
        else chatRenderRich(bubble, msg.text);
        wrap.appendChild(bubble);

        if (msg.role === 'assistant') {
            const labels = chatSourceLabels(msg.sources);
            if (msg.answered !== false && labels.length) {
                const s = document.createElement('div');
                s.className = 'chat-source';
                s.textContent = 'Based on: ' + labels.join(' · ');
                wrap.appendChild(s);
            }
            if (msg.answered === false && msg.saved) {
                const n = document.createElement('div');
                n.className = 'chat-note';
                n.textContent = 'Your question was forwarded to the barangay staff for review.';
                wrap.appendChild(n);
            }
            // Clickable follow-up questions: close matches, or related questions after an answer
            if (Array.isArray(msg.choices) && msg.choices.length) {
                if (msg.choicesLabel) {
                    const lbl = document.createElement('div');
                    lbl.className = 'chat-source';
                    lbl.textContent = msg.choicesLabel;
                    wrap.appendChild(lbl);
                }
                const chips = document.createElement('div');
                chips.className = 'chat-chips';
                msg.choices.forEach(c => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'chat-chip';
                    b.textContent = c.question;
                    b.addEventListener('click', () => sendMessage(c.question, false, { entryId: c.id }));
                    chips.appendChild(b);
                });
                wrap.appendChild(chips);
            }
        }
        if (msg.role === 'assistant' && msg.rating) {
            const rateEl = buildRatingEl(msg);
            if (rateEl) wrap.appendChild(rateEl);
        }
        const meta = document.createElement('div');
        meta.className = 'chat-meta';
        meta.textContent = msg.failed ? 'Not sent' : fmtTime(msg.ts);
        wrap.appendChild(meta);
        msg.el = wrap;
        return wrap;
    }

    // Rebuild a message's bubble in place (used when it flips to / from "Not sent")
    function rerender(msg) {
        const old = msg.el;
        const fresh = buildMessageEl(msg);
        if (old && old.isConnected) old.replaceWith(fresh);
        else log.appendChild(fresh);
    }

    // ── 1-5 star rating, offered after the resident says thank you ──
    const ratingSaving = new WeakSet(), ratingFailed = new WeakSet();   // transient, never stored

    // ── once-a-day limit ──
    // localStorage is a fast hint; Firestore is the real check (storage can be cleared).
    const todayKey = () => {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const ratedKey = 'bd_rated_' + user.uid;
    const markRatedToday = () => { try { localStorage.setItem(ratedKey, todayKey()); } catch (e) {} };
    async function hasRatedToday() {
        try { if (localStorage.getItem(ratedKey) === todayKey()) return true; } catch (e) {}
        try {
            // Single equality filter only (no composite index needed); today's date is checked here.
            const snap = await getDocs(query(collection(db, RATINGS_COLLECTION), where('uid', '==', user.uid)));
            const start = new Date(); start.setHours(0, 0, 0, 0);
            const found = snap.docs.some(d => {
                const t = d.data().createdAt;
                return t && t.toMillis && t.toMillis() >= start.getTime();
            });
            if (found) markRatedToday();
            return found;
        } catch (e) {
            console.warn('Could not check today\'s rating (check Firestore rules):', e);
            return false;   // do not block the resident because of a failed check
        }
    }

    // Ask only if the bot answered something since the last rating prompt
    function canAskRating() {
        let last = -1;
        state.messages.forEach((m, i) => { if (m.rating) last = i; });
        return state.messages.slice(last + 1).some(m =>
            m.role === 'assistant' && m.answered !== false && Array.isArray(m.sources) && m.sources.length);
    }

    function buildRatingEl(msg) {
        const r = msg.rating;
        if (!r || r.skipped) return null;
        const box = document.createElement('div');
        box.className = 'chat-rate';
        const label = document.createElement('div');
        label.className = 'chat-rate-label';

        if (r.value) {                                   // already rated: show the stars given
            box.classList.add('done');
            label.textContent = `Thank you for rating us ${r.value} out of 5! Salamat po!`;
            const row = document.createElement('div');
            row.className = 'chat-stars';
            row.setAttribute('aria-hidden', 'true');
            for (let i = 1; i <= 5; i++) {
                const s = document.createElement('span');
                s.className = 'chat-star' + (i <= r.value ? ' on' : '');
                s.textContent = '★';
                row.appendChild(s);
            }
            box.append(label, row);
            return box;
        }

        label.textContent = 'How would you rate your experience with this assistant? Paano po ninyo ire-rate ang karanasan ninyo?';
        const row = document.createElement('div');
        row.className = 'chat-stars';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', 'Rate from 1 to 5 stars');
        const busy = ratingSaving.has(msg);
        const stars = [];
        const paint = n => stars.forEach((b, i) => b.classList.toggle('on', i < n));
        for (let i = 1; i <= 5; i++) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chat-star';
            b.textContent = '★';
            b.disabled = busy;
            b.setAttribute('aria-label', i + (i === 1 ? ' star' : ' stars'));
            b.addEventListener('mouseenter', () => paint(i));
            b.addEventListener('focus', () => paint(i));
            b.addEventListener('click', () => submitRating(msg, i));
            stars.push(b);
            row.appendChild(b);
        }
        row.addEventListener('mouseleave', () => paint(0));
        row.addEventListener('focusout', () => paint(0));
        box.append(label, row);

        if (ratingFailed.has(msg)) {
            const err = document.createElement('div');
            err.className = 'chat-rate-err';
            err.setAttribute('role', 'alert');
            err.textContent = 'Could not save your rating. Please tap a star to try again.';
            box.appendChild(err);
        }
        const skip = document.createElement('button');
        skip.type = 'button';
        skip.className = 'chat-rate-skip';
        skip.textContent = 'Not now';
        skip.disabled = busy;
        skip.addEventListener('click', () => {
            r.skipped = true;
            saveStored();
            if (state.messages.includes(msg)) rerender(msg);
        });
        box.appendChild(skip);
        return box;
    }

    async function submitRating(msg, n) {
        const r = msg.rating;
        if (!r || r.value || ratingSaving.has(msg) || !(n >= 1 && n <= 5)) return;
        ratingSaving.add(msg); ratingFailed.delete(msg);
        rerender(msg);
        try {
            await addDoc(collection(db, RATINGS_COLLECTION), {
                rating: n,
                uid: user.uid,
                residentName: [userData.firstName, userData.middleName, userData.lastName].filter(Boolean).join(' '),
                lastQuestion: String(r.question || '').slice(0, MAX_LOGGED_QUESTION),   // question text only
                createdAt: serverTimestamp()
            });
            r.value = n;
            markRatedToday();
        } catch (err) {
            console.warn('Could not save rating:', err);
            ratingFailed.add(msg);
        } finally {
            ratingSaving.delete(msg);
        }
        saveStored();
        if (state.messages.includes(msg)) rerender(msg);   // skip if the chat was cleared meanwhile
    }

    function buildWelcome() {
        const wrap = document.createElement('div');
        wrap.className = 'chat-msg bot';
        const bubble = document.createElement('div');
        bubble.className = 'chat-bubble';
        const p = document.createElement('p');
        const first = (userData && userData.firstName) ? ' ' + userData.firstName : '';
        p.textContent = `Hello${first}! I'm the BarangayDocs assistant. Ask me about barangay documents, requirements, and how to request them.`;
        bubble.appendChild(p);
        wrap.appendChild(bubble);
        const chips = document.createElement('div');
        chips.className = 'chat-chips';
        chips.id = 'chatChips';
        CHAT_SUGGESTIONS.forEach(q => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'chat-chip';
            b.textContent = q;
            b.addEventListener('click', () => sendMessage(q));
            chips.appendChild(b);
        });
        wrap.appendChild(chips);
        return wrap;
    }

    function renderAll() {
        log.replaceChildren(buildWelcome());
        state.messages.forEach(m => log.appendChild(buildMessageEl(m)));
        typingEl = null; errorEl = null;
        syncChrome();
        scrollDown();
    }

    // Send/clear buttons, suggestion chips, character counter
    function syncChrome() {
        const len = input.value.length;
        sendBtn.disabled = state.busy || !input.value.trim();
        clearBtn.disabled = state.messages.length === 0 && !state.busy;
        const chips = el('chatChips');
        if (chips) chips.hidden = state.messages.length > 0;
        count.textContent = len >= CHAT_MAX_LEN - 100 ? `${len}/${CHAT_MAX_LEN}` : '';
        log.setAttribute('aria-busy', state.busy ? 'true' : 'false');
    }

    function showTyping() {
        typingEl = document.createElement('div');
        typingEl.className = 'chat-msg bot chat-typing';
        typingEl.setAttribute('role', 'status');
        typingEl.setAttribute('aria-label', 'The assistant is typing');
        const dots = document.createElement('div');
        dots.className = 'chat-bubble';
        for (let i = 0; i < 3; i++) dots.appendChild(document.createElement('span'));
        typingEl.appendChild(dots);
        log.appendChild(typingEl);
        scrollDown();
    }
    function hideTyping() { if (typingEl) { typingEl.remove(); typingEl = null; } }
    function clearError() { if (errorEl) { errorEl.remove(); errorEl = null; } }
    function showError(info) {
        clearError();
        errorEl = document.createElement('div');
        errorEl.className = 'chat-error';
        errorEl.setAttribute('role', 'alert');
        const t = document.createElement('span');
        t.textContent = info.text;
        errorEl.appendChild(t);
        if (info.retry && state.failed) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = 'Try again';
            b.addEventListener('click', () => sendMessage(state.failed.text, true));
            errorEl.appendChild(b);
        }
        log.appendChild(errorEl);
        scrollDown();
    }

    // ── open / close ──
    const isMobile = () => window.matchMedia('(max-width: 640px)').matches;
    function fitToViewport() {            // keeps the input above the on-screen keyboard on phones
        const vv = window.visualViewport;
        if (vv && isMobile() && win.classList.contains('open')) {
            win.style.height = vv.height + 'px';
            win.style.top = vv.offsetTop + 'px';
            win.style.bottom = 'auto';
        } else {
            win.style.height = win.style.top = win.style.bottom = '';
        }
    }
    function openChat() {
        win.classList.add('open');
        fab.classList.add('is-open');
        fab.classList.remove('has-new');
        fab.setAttribute('aria-expanded', 'true');
        fab.setAttribute('aria-label', 'Close BarangayDocs assistant');
        if (isMobile()) document.body.classList.add('chat-lock');
        fitToViewport();
        scrollDown();
        if (window.matchMedia('(hover: hover)').matches) input.focus({ preventScroll: true });
    }
    function closeChat(returnFocus = true) {
        win.classList.remove('open');
        fab.classList.remove('is-open');
        fab.setAttribute('aria-expanded', 'false');
        fab.setAttribute('aria-label', 'Open BarangayDocs assistant');
        document.body.classList.remove('chat-lock');
        confirmBar.hidden = true;
        fitToViewport();
        if (returnFocus) fab.focus({ preventScroll: true });
    }
    const isOpen = () => win.classList.contains('open');

    // ── sending ──
    async function sendMessage(rawText, isRetry = false, opts = null) {
        const text = String(rawText || '').trim().slice(0, CHAT_MAX_LEN);
        if (!text || state.busy) return;
        clearError();

        let msg;
        if (isRetry && state.failed) {
            msg = state.failed;
            state.failed = null;
            msg.failed = false;
            rerender(msg);
        } else {
            msg = { role: 'user', text, ts: Date.now() };
            if (opts && opts.entryId) msg.entryId = opts.entryId;   // a clicked choice: answer that exact entry
            state.messages.push(msg);
            log.appendChild(buildMessageEl(msg));
        }

        input.value = '';
        input.style.height = '';
        state.busy = true;
        syncChrome();
        showTyping();

        const myReq = ++state.reqId;
        state.controller = null;
        const timedOut = false;
        const status = 0;

        try {
            // Matched locally against the approved knowledge: a clicked choice shows its own answer
            const data = msg.entryId ? await answerChoice(msg.entryId) : await answerMessage(text);
            if (!data || typeof data.reply !== 'string' || !data.reply.trim()) throw new Error('Empty reply');
            if (!msg.entryId) logChatUsage(data.kind);      // typed questions only, clicks on suggestions are not counted

            // Rating card: only after "thank you", only if useful, and only once per day
            const askRating = !!data.thanks && canAskRating() && !(await hasRatedToday());

            if (myReq !== state.reqId) return;          // conversation was cleared while waiting
            hideTyping();
            const reply = {
                role: 'assistant',
                text: data.reply.trim(),
                ts: Date.now(),
                answered: data.answered !== false,
                saved: !!data.questionSaved,
                sources: chatSourceLabels(data.sources),
                choices: Array.isArray(data.choices) ? data.choices : [],
                choicesLabel: data.choicesLabel || ''
            };
            if (askRating) {
                const prev = [...state.messages].reverse().find(m => m.role === 'user' && m !== msg);
                reply.rating = { value: 0, question: prev ? prev.text : '' };
            }
            state.messages.push(reply);
            log.appendChild(buildMessageEl(reply));
            saveStored();
            if (!isOpen()) fab.classList.add('has-new');
            scrollDown();
        } catch (err) {
            if (myReq !== state.reqId) return;          // cleared / superseded
            console.error('Chatbot request failed:', err);
            hideTyping();
            msg.failed = true;
            state.failed = msg;
            rerender(msg);
            showError(chatErrorInfo(err, status, timedOut));
            if (!isOpen()) fab.classList.add('has-new');
        } finally {
            if (myReq === state.reqId) {
                state.busy = false;
                state.controller = null;
                syncChrome();
                if (isOpen() && window.matchMedia('(hover: hover)').matches) input.focus({ preventScroll: true });
            }
        }
    }

    // ── clear conversation ──
    function clearConversation() {
        state.reqId++;                                   // ignore any reply still on its way
        if (state.controller) state.controller.abort();
        state.controller = null;
        state.busy = false;
        state.failed = null;
        state.messages = [];
        saveStored();
        confirmBar.hidden = true;
        renderAll();
        input.focus({ preventScroll: true });
    }

    // ── events ──
    fab.addEventListener('click', () => (isOpen() ? closeChat() : openChat()));
    closeBtn.addEventListener('click', () => closeChat());
    clearBtn.addEventListener('click', () => { confirmBar.hidden = false; });
    confirmNo.addEventListener('click', () => { confirmBar.hidden = true; });
    confirmYes.addEventListener('click', clearConversation);

    form.addEventListener('submit', (e) => {
        e.preventDefault();
        sendMessage(input.value);
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            sendMessage(input.value);
        }
    });
    input.addEventListener('input', () => {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight + 4, 120) + 'px';
        syncChrome();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !isOpen()) return;
        if (!confirmBar.hidden) confirmBar.hidden = true;
        else closeChat();
    });
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', fitToViewport);
        window.visualViewport.addEventListener('scroll', fitToViewport);
    }
    window.addEventListener('resize', () => {
        if (!isMobile()) document.body.classList.remove('chat-lock');
        else if (isOpen()) document.body.classList.add('chat-lock');
        fitToViewport();
    });

    // ── start ──
    state.messages = loadStored();
    renderAll();
    root.hidden = false;
}
// ===== CHATBOT END =====

// =============================================
// =============================================
// ACCOUNT PAGE
// =============================================
// =============================================
function initAccount(user, userData) {
    const fullName = `${userData.firstName} ${userData.middleName ? userData.middleName.charAt(0) + '. ' : ''}${userData.lastName}`;
    const displayName = fullName.toUpperCase();   // display only - stored data stays as typed

    // Profile band
    const profileAvatar = document.querySelector('.profile-avatar');
    const profileName   = document.querySelector('.profile-info h2');
    const profileSub    = document.querySelector('.profile-info p');

    if (profileAvatar) setAvatar(profileAvatar, userData.faceUrl, getInitials(displayName));
    if (profileName)   profileName.textContent   = displayName;
    if (profileSub)    profileSub.textContent     = getFullAddress(userData);

    // Live request stats
    const reqRef = collection(db, 'requests');
    const q = query(reqRef, where('uid', '==', user.uid));

    onSnapshot(q, (snapshot) => {
        let total = 0, pending = 0, ready = 0, rejected = 0, released = 0;
        snapshot.forEach(d => {
            const s = d.data().status;
            total++;
            if (s === 'pending' || s === 'processing') pending++;
            else if (s === 'ready')    ready++;
            else if (s === 'rejected') rejected++;
            else if (s === 'released') released++;
        });

        const pstats = document.querySelectorAll('.pstat-num');
        if (pstats[0]) pstats[0].textContent = total;
        if (pstats[1]) pstats[1].textContent = pending;
        if (pstats[2]) pstats[2].textContent = ready;
        if (pstats[3]) pstats[3].textContent = rejected;
        if (pstats[4]) pstats[4].textContent = released;
    });

    // Keep the resident record's email in step with the login email
    // (it changes after a verified email change)
    if (user.email && String(userData.email || '').toLowerCase() !== user.email.toLowerCase()) {
        userData.email = user.email;
        updateDoc(doc(db, 'residents', user.uid), { email: user.email }).catch(e => console.error('Email sync failed:', e));
    }

    // Personal info — fill by ID so adding/removing rows never breaks order
    const birthday = userData.birthday
        ? new Date(userData.birthday).toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' })
        : '—';

    const setInfo = (id, val) => { const e = el(id); if (e) e.textContent = val || '—'; };
    setInfo('infoFullName',    displayName);
    setInfo('infoEmail',       userData.email);
    setInfo('infoContact',     userData.contactNumber);
    setInfo('infoBirthday',    birthday);
    setInfo('infoAddress',     getFullAddress(userData));
    setInfo('infoCivilStatus', userData.civilStatus    || 'Not provided');
    setInfo('infoSex',         userData.sex            || 'Not provided');
    const residencyVal = userData.yearsOfResidency
        ?? userData.yearsResidency
        ?? userData.years_of_residency
        ?? userData.residency
        ?? userData.residencyYears
        ?? null;
    setInfo('infoResidency', residencyVal !== null && residencyVal !== undefined && residencyVal !== ''
        ? `${residencyVal} year(s)`
        : 'Not provided');

    // Change Password from Settings card
    wireChangePassword(user);

    // Request changes to name / birthday / sex / civil status / address / residency
    wireInfoChangeRequest(user, userData, fullName);

    // Priority sectors (PWD / Senior Citizen): declare with proof, staff verify
    wireSectorDeclaration(user, userData, fullName);

    // Email / contact number: verify by email before they can be changed
    wireSecureChange(user, userData);

    // Profile picture: password first, then an admin-reviewed request
    wirePhotoChange(user, userData, fullName);

    // Settings modals — About, Terms & Conditions, Privacy Policy
    wireSettingsModals();
}

// =============================================
// CHANGE PASSWORD  (Account → Settings → Change Password)
// Two ways to change it:
//   1) Know current password  → current > new > confirm  (re-auth + updatePassword)
//   2) Forgot current password → verification link sent to the account email;
//      once the link is opened & verified, the resident sets a new password.
// The modal + its CSS are injected from here, so no HTML edits are needed.
// =============================================
const CPW_MIN_LEN        = 8;    // minimum new-password length
const CPW_RESEND_SECONDS = 60;   // cooldown before the reset link can be resent

const CPW_ICONS = {
    lock:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    mail:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 6L2 7"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
    eye:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>'
};

const CPW_CSS = `
.cpw-overlay{position:fixed;inset:0;background:rgba(15,28,54,.55);backdrop-filter:blur(2px);z-index:600;display:flex;align-items:center;justify-content:center;padding:16px;animation:cpwFade .18s ease}
.cpw-overlay[hidden],.cpw-overlay [hidden]{display:none!important}
.cpw-modal{position:relative;width:100%;max-width:440px;max-height:calc(100vh - 32px);overflow-y:auto;background:var(--card-bg,#fff);border-radius:20px;padding:32px 28px 26px;box-shadow:0 24px 60px rgba(15,28,54,.3);animation:cpwPop .22s ease;font-family:'Nunito',sans-serif}
.cpw-x{position:absolute;top:14px;right:14px;width:34px;height:34px;border:none;border-radius:10px;background:transparent;color:var(--text-light,#9AA5BC);cursor:pointer;display:flex;align-items:center;justify-content:center}
.cpw-x:hover{background:var(--bg,#F0F4FA);color:var(--text-main,#1B3A6B)}
.cpw-x svg{width:18px;height:18px}
.cpw-icon{width:56px;height:56px;border-radius:16px;margin:0 auto 14px;display:flex;align-items:center;justify-content:center;background:var(--bg,#F0F4FA);color:var(--primary-light,#2A5298)}
.cpw-icon svg{width:26px;height:26px}
.cpw-icon.ok{background:var(--green-bg,#D4EDDA);color:var(--green,#28A745)}
.cpw-modal h3{font-family:'Poppins',sans-serif;font-size:20px;font-weight:700;color:var(--text-main,#1B3A6B);text-align:center;margin-bottom:6px}
.cpw-sub{font-size:13.5px;line-height:1.6;color:var(--text-sub,#6B7A99);text-align:center;margin-bottom:22px}
.cpw-sub b{color:var(--text-main,#1B3A6B)}
.cpw-field{margin-bottom:14px}
.cpw-field label{display:block;font-size:12.5px;font-weight:800;color:var(--text-main,#1B3A6B);margin-bottom:6px}
.cpw-input{position:relative}
.cpw-input input{width:100%;height:46px;padding:0 44px 0 14px;border:2px solid var(--border,#D0DCF0);border-radius:12px;font-family:'Nunito',sans-serif;font-size:14px;color:var(--text-main,#1B3A6B);background:#fff;outline:none;transition:border-color .15s,box-shadow .15s}
.cpw-input input:focus{border-color:var(--primary-light,#2A5298);box-shadow:0 0 0 3px rgba(42,82,152,.12)}
.cpw-field.err .cpw-input input{border-color:#DC3545;box-shadow:0 0 0 3px rgba(220,53,69,.1)}
.cpw-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:34px;height:34px;border:none;background:transparent;color:var(--text-light,#9AA5BC);cursor:pointer;border-radius:8px;display:flex;align-items:center;justify-content:center}
.cpw-eye:hover{color:var(--primary-light,#2A5298)}
.cpw-eye svg{width:18px;height:18px}
.cpw-ferr{font-size:11.5px;font-weight:700;color:#DC3545;margin-top:5px;min-height:0}
.cpw-meter{display:flex;gap:5px;margin-top:9px}
.cpw-meter i{flex:1;height:5px;border-radius:99px;background:var(--border,#D0DCF0);transition:background .2s}
.cpw-meter[data-lvl="1"] i:nth-child(-n+1){background:#DC3545}
.cpw-meter[data-lvl="2"] i:nth-child(-n+2){background:#F5A623}
.cpw-meter[data-lvl="3"] i:nth-child(-n+3){background:#7BC043}
.cpw-meter[data-lvl="4"] i{background:var(--green,#28A745)}
.cpw-meter-label{font-size:11.5px;font-weight:700;color:var(--text-sub,#6B7A99);margin-top:5px}
.cpw-rules{list-style:none;margin:8px 0 0;padding:0;display:grid;gap:4px}
.cpw-rules li{font-size:12px;font-weight:600;color:var(--text-light,#9AA5BC);display:flex;align-items:center;gap:7px}
.cpw-rules li::before{content:"";width:14px;height:14px;border-radius:50%;border:2px solid var(--border,#D0DCF0);flex-shrink:0;transition:all .15s}
.cpw-rules li.ok{color:var(--green-text,#155724)}
.cpw-rules li.ok::before{background:var(--green,#28A745) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='white' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='20 6 9 17 4 12'/%3E%3C/svg%3E") center/9px no-repeat;border-color:var(--green,#28A745)}
.cpw-alert{border-radius:12px;padding:11px 14px;font-size:13px;font-weight:700;line-height:1.5;margin-bottom:14px}
.cpw-alert.error{background:var(--red-bg,#F8D7DA);color:var(--red-text,#721C24)}
.cpw-alert.info{background:#E8F1FD;color:var(--primary,#1B3A6B)}
.cpw-btn{width:100%;height:48px;border:none;border-radius:12px;background:var(--primary,#1B3A6B);color:#fff;font-family:'Nunito',sans-serif;font-size:14.5px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px;transition:background .15s,opacity .15s}
.cpw-btn:hover:not(:disabled){background:var(--primary-light,#2A5298)}
.cpw-btn:disabled{opacity:.6;cursor:not-allowed}
.cpw-btn.ghost{background:transparent;border:2px solid var(--border,#D0DCF0);color:var(--text-sub,#6B7A99)}
.cpw-btn.ghost:hover:not(:disabled){background:var(--bg,#F0F4FA)}
.cpw-link{display:block;margin:14px auto 0;background:none;border:none;font-family:'Nunito',sans-serif;font-size:13px;font-weight:800;color:var(--primary-light,#2A5298);cursor:pointer;padding:4px 8px}
.cpw-link:hover{text-decoration:underline}
.cpw-spin{width:16px;height:16px;border:2.5px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;animation:cpwSpin .7s linear infinite}
.cpw-emailbox{display:flex;align-items:center;gap:10px;background:var(--bg,#F0F4FA);border:2px solid var(--border,#D0DCF0);border-radius:12px;padding:12px 14px;margin-bottom:16px;font-weight:800;font-size:14px;color:var(--text-main,#1B3A6B);word-break:break-all}
.cpw-emailbox svg{width:18px;height:18px;color:var(--primary-light,#2A5298);flex-shrink:0}
.cpw-steps{list-style:none;counter-reset:s;margin:0 0 18px;padding:0;display:grid;gap:10px}
.cpw-steps li{counter-increment:s;display:flex;gap:11px;align-items:flex-start;font-size:13px;line-height:1.5;color:var(--text-sub,#6B7A99);font-weight:600}
.cpw-steps li::before{content:counter(s);width:22px;height:22px;border-radius:50%;background:var(--primary,#1B3A6B);color:#fff;font-size:11.5px;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0;margin-top:1px}
.cpw-hint{font-size:12px;color:var(--text-light,#9AA5BC);text-align:center;line-height:1.5;margin-top:12px}
@keyframes cpwFade{from{opacity:0}to{opacity:1}}
@keyframes cpwPop{from{opacity:0;transform:translateY(10px) scale(.97)}to{opacity:1;transform:none}}
@keyframes cpwSpin{to{transform:rotate(360deg)}}
@media(max-width:480px){.cpw-modal{padding:28px 20px 22px}}
`;

function cpwField(id, label, autocomplete) {
    return `
    <div class="cpw-field" id="${id}Field">
        <label for="${id}">${label}</label>
        <div class="cpw-input">
            <input type="password" id="${id}" autocomplete="${autocomplete}" spellcheck="false">
            <button type="button" class="cpw-eye" data-target="${id}" aria-label="Show password">${CPW_ICONS.eye}</button>
        </div>
        <div class="cpw-ferr" id="${id}Err" role="alert"></div>
    </div>`;
}

function cpwMaskEmail(email = '') {
    const [name, domain] = email.split('@');
    if (!domain) return email;
    return `${name.slice(0, 2)}${'*'.repeat(Math.max(name.length - 2, 3))}@${domain}`;
}

function cpwStrength(pw) {
    if (!pw) return { lvl: 0, label: '' };
    let score = 0;
    if (pw.length >= CPW_MIN_LEN) score++;
    if (pw.length >= 12) score++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
    if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score++;
    if (pw.length < CPW_MIN_LEN) score = Math.min(score, 1);
    const lvl = Math.max(1, Math.min(score, 4));
    return { lvl, label: ['', 'Weak', 'Fair', 'Good', 'Strong'][lvl] };
}

function cpwErrorMessage(err) {
    switch (err?.code) {
        case 'auth/wrong-password':
        case 'auth/invalid-credential':    return { field: 'cpwCurrent', msg: 'Current password is incorrect.' };
        case 'auth/too-many-requests':     return { msg: 'Too many attempts. Please wait a few minutes, or use "Forgot your current password?".' };
        case 'auth/weak-password':         return { field: 'cpwNew', msg: 'That password is too weak. Try a longer one.' };
        case 'auth/requires-recent-login': return { msg: 'For your security, please sign out and sign in again, then retry.' };
        case 'auth/network-request-failed':return { msg: 'No internet connection. Please check your network and try again.' };
        default:                           return { msg: 'Something went wrong. Please try again.' };
    }
}

function wireChangePassword(user) {
    // ── Inject styles + modal once ──
    if (!el('cpwStyles')) {
        const style = document.createElement('style');
        style.id = 'cpwStyles';
        style.textContent = CPW_CSS;
        document.head.appendChild(style);
    }
    if (!el('cpwOverlay')) {
        const wrap = document.createElement('div');
        wrap.id = 'cpwOverlay';
        wrap.className = 'cpw-overlay';
        wrap.hidden = true;
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        wrap.setAttribute('aria-labelledby', 'cpwTitle');
        wrap.innerHTML = `
        <div class="cpw-modal">
            <button type="button" class="cpw-x" id="cpwClose" aria-label="Close">${CPW_ICONS.close}</button>
            <div class="cpw-icon" id="cpwIcon"></div>
            <h3 id="cpwTitle"></h3>
            <p class="cpw-sub" id="cpwSub"></p>

            <!-- VIEW 1: change with current password -->
            <form id="cpwViewChange" novalidate>
                ${cpwField('cpwCurrent', 'Current password', 'current-password')}
                ${cpwField('cpwNew', 'New password', 'new-password')}
                <div class="cpw-meter" id="cpwMeter" data-lvl="0"><i></i><i></i><i></i><i></i></div>
                <div class="cpw-meter-label" id="cpwMeterLabel"></div>
                <ul class="cpw-rules" id="cpwRules">
                    <li data-rule="len">At least ${CPW_MIN_LEN} characters</li>
                    <li data-rule="mix">Contains a letter and a number</li>
                    <li data-rule="diff">Different from your current password</li>
                </ul>
                <div style="height:14px"></div>
                ${cpwField('cpwConfirm', 'Confirm new password', 'new-password')}
                <div class="cpw-alert error" id="cpwAlert" role="alert" hidden></div>
                <button type="submit" class="cpw-btn" id="cpwSubmit">Update Password</button>
                <button type="button" class="cpw-link" id="cpwGoForgot">Forgot your current password?</button>
            </form>

            <!-- VIEW 2: forgot → send verification link -->
            <div id="cpwViewForgot">
                <div class="cpw-emailbox">${CPW_ICONS.mail}<span id="cpwEmailMasked"></span></div>
                <div class="cpw-alert error" id="cpwForgotAlert" role="alert" hidden></div>
                <button type="button" class="cpw-btn" id="cpwSend">Send Verification Link</button>
                <button type="button" class="cpw-link" id="cpwBackChange">← I remember my password</button>
            </div>

            <!-- VIEW 3: link sent -->
            <div id="cpwViewSent">
                <ol class="cpw-steps">
                    <li>Open the email we just sent you.</li>
                    <li>Click the verification link inside it.</li>
                    <li>Set your new password on the page that opens.</li>
                    <li>Come back here and sign in with your new password.</li>
                </ol>
                <button type="button" class="cpw-btn" id="cpwDone">Done</button>
                <button type="button" class="cpw-link" id="cpwResend">Resend link</button>
                <p class="cpw-hint">Can't find it? Check your Spam or Promotions folder. The link expires after a short time.</p>
            </div>

            <!-- VIEW 4: success -->
            <div id="cpwViewSuccess">
                <button type="button" class="cpw-btn" id="cpwSuccessClose">Done</button>
            </div>
        </div>`;
        document.body.appendChild(wrap);
    }

    // ── Refs ──
    const overlay   = el('cpwOverlay');
    const views     = { change: el('cpwViewChange'), forgot: el('cpwViewForgot'), sent: el('cpwViewSent'), success: el('cpwViewSuccess') };
    const inCurrent = el('cpwCurrent'), inNew = el('cpwNew'), inConfirm = el('cpwConfirm');
    const submitBtn = el('cpwSubmit'), sendBtn = el('cpwSend'), resendBtn = el('cpwResend');
    let busy = false, resendTimer = null;

    const META = {
        change:  { icon: 'lock',  title: 'Change Password',     sub: 'Enter your current password, then choose a new one.' },
        forgot:  { icon: 'mail',  title: 'Verify It\'s You',    sub: 'We\'ll email a verification link to the address on your account. Open the link to set a new password.' },
        sent:    { icon: 'mail',  title: 'Check Your Email',    sub: '' },
        success: { icon: 'check', title: 'Password Updated',    sub: 'Your password was changed successfully. Use your new password the next time you sign in.' }
    };

    function setView(name) {
        Object.entries(views).forEach(([k, v]) => { v.hidden = k !== name; });
        const m = META[name];
        el('cpwIcon').innerHTML = CPW_ICONS[m.icon];
        el('cpwIcon').classList.toggle('ok', name === 'success');
        el('cpwTitle').textContent = m.title;
        el('cpwSub').innerHTML = name === 'sent'
            ? `A verification link was sent to <b>${cpwMaskEmail(user.email)}</b>.`
            : m.sub;
    }

    function setBusy(btn, on, idleText) {
        busy = on;
        btn.disabled = on;
        btn.innerHTML = on ? '<span class="cpw-spin"></span> Please wait…' : idleText;
    }

    function showAlert(id, msg) { const a = el(id); a.textContent = msg; a.hidden = !msg; }
    function setFieldError(id, msg) {
        el(id + 'Field').classList.toggle('err', !!msg);
        el(id + 'Err').textContent = msg || '';
    }
    function clearErrors() {
        ['cpwCurrent', 'cpwNew', 'cpwConfirm'].forEach(id => setFieldError(id, ''));
        showAlert('cpwAlert', ''); showAlert('cpwForgotAlert', '');
    }

    // Live strength meter + requirement checklist
    function updateStrength() {
        const pw = inNew.value;
        const rules = {
            len:  pw.length >= CPW_MIN_LEN,
            mix:  /[A-Za-z]/.test(pw) && /\d/.test(pw),
            diff: pw.length > 0 && pw !== inCurrent.value
        };
        el('cpwRules').querySelectorAll('li').forEach(li => li.classList.toggle('ok', rules[li.dataset.rule]));
        const s = cpwStrength(pw);
        el('cpwMeter').dataset.lvl = s.lvl;
        el('cpwMeterLabel').textContent = s.label ? `Strength: ${s.label}` : '';
        return rules;
    }

    function resetAll() {
        clearInterval(resendTimer);
        resendTimer = null;
        [inCurrent, inNew, inConfirm].forEach(i => { i.value = ''; i.type = 'password'; });
        overlay.querySelectorAll('.cpw-eye').forEach(b => { b.innerHTML = CPW_ICONS.eye; b.setAttribute('aria-label', 'Show password'); });
        clearErrors();
        updateStrength();
        setBusy(submitBtn, false, 'Update Password');
        setBusy(sendBtn, false, 'Send Verification Link');
        resendBtn.disabled = false;
        resendBtn.textContent = 'Resend link';
        busy = false;
    }

    function openModal() {
        resetAll();
        el('cpwEmailMasked').textContent = cpwMaskEmail(user.email);
        setView('change');
        overlay.hidden = false;
        setTimeout(() => inCurrent.focus(), 50);
    }
    function closeModal() {
        if (busy) return;
        overlay.hidden = true;
        resetAll();
    }

    // ── Wire open triggers ──
    const triggers = [];
    document.querySelectorAll('.menu-item').forEach(item => {
        const h4 = item.querySelector('h4');
        if (h4 && h4.textContent.trim() === 'Change Password') triggers.push(item);
    });
    const byId = el('menuChangePassword');
    if (byId && !triggers.includes(byId)) triggers.push(byId);
    triggers.forEach(t => {
        t.style.cursor = 'pointer';
        t.addEventListener('click', openModal);
    });

    // ── Close handlers ──
    el('cpwClose').addEventListener('click', closeModal);
    el('cpwDone').addEventListener('click', closeModal);
    el('cpwSuccessClose').addEventListener('click', closeModal);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.hidden) closeModal(); });

    // ── Show / hide password toggles ──
    overlay.querySelectorAll('.cpw-eye').forEach(btn => {
        btn.addEventListener('click', () => {
            const input = el(btn.dataset.target);
            const show = input.type === 'password';
            input.type = show ? 'text' : 'password';
            btn.innerHTML = show ? CPW_ICONS.eyeOff : CPW_ICONS.eye;
            btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        });
    });

    // ── Live feedback ──
    inCurrent.addEventListener('input', () => { setFieldError('cpwCurrent', ''); showAlert('cpwAlert', ''); updateStrength(); });
    inNew.addEventListener('input',     () => { setFieldError('cpwNew', ''); updateStrength(); if (inConfirm.value) setFieldError('cpwConfirm', inConfirm.value === inNew.value ? '' : 'Passwords do not match.'); });
    inConfirm.addEventListener('input', () => setFieldError('cpwConfirm', inConfirm.value && inConfirm.value !== inNew.value ? 'Passwords do not match.' : ''));

    // ── Switch between flows ──
    el('cpwGoForgot').addEventListener('click',   () => { clearErrors(); setView('forgot'); });
    el('cpwBackChange').addEventListener('click', () => { clearErrors(); setView('change'); setTimeout(() => inCurrent.focus(), 50); });

    // ── FLOW 1: current password → new password ──
    views.change.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        clearErrors();

        const current = inCurrent.value, newPw = inNew.value, confirmPw = inConfirm.value;
        const rules = updateStrength();
        let firstBad = null;

        if (!current)                       { setFieldError('cpwCurrent', 'Please enter your current password.'); firstBad = firstBad || inCurrent; }
        if (!rules.len)                     { setFieldError('cpwNew', `Password must be at least ${CPW_MIN_LEN} characters.`); firstBad = firstBad || inNew; }
        else if (!rules.mix)                { setFieldError('cpwNew', 'Include at least one letter and one number.'); firstBad = firstBad || inNew; }
        else if (newPw === current)         { setFieldError('cpwNew', 'New password must be different from your current one.'); firstBad = firstBad || inNew; }
        if (!confirmPw)                     { setFieldError('cpwConfirm', 'Please confirm your new password.'); firstBad = firstBad || inConfirm; }
        else if (confirmPw !== newPw)       { setFieldError('cpwConfirm', 'Passwords do not match.'); firstBad = firstBad || inConfirm; }
        if (firstBad) { firstBad.focus(); return; }

        setBusy(submitBtn, true);
        try {
            const credential = EmailAuthProvider.credential(user.email, current);
            await reauthenticateWithCredential(user, credential);
            await updatePassword(user, newPw);
            setView('success');
            [inCurrent, inNew, inConfirm].forEach(i => { i.value = ''; });
        } catch (err) {
            console.error('Change password failed:', err);
            const { field, msg } = cpwErrorMessage(err);
            if (field) { setFieldError(field, msg); el(field).focus(); }
            else showAlert('cpwAlert', msg);
        } finally {
            setBusy(submitBtn, false, 'Update Password');
        }
    });

    // ── FLOW 2: forgot → email verification link ──
    function startResendCooldown() {
        let left = CPW_RESEND_SECONDS;
        resendBtn.disabled = true;
        resendBtn.textContent = `Resend link in ${left}s`;
        clearInterval(resendTimer);
        resendTimer = setInterval(() => {
            left--;
            if (left <= 0) {
                clearInterval(resendTimer);
                resendBtn.disabled = false;
                resendBtn.textContent = 'Resend link';
            } else {
                resendBtn.textContent = `Resend link in ${left}s`;
            }
        }, 1000);
    }

    async function sendResetLink(fromSentView) {
        if (busy) return false;
        showAlert('cpwForgotAlert', '');
        if (!fromSentView) setBusy(sendBtn, true);
        try {
            try {
                // After the reset, offer a way back to the login page
                await sendPasswordResetEmail(auth, user.email, {
                    url: new URL('barangaydocs_login.html', window.location.href).href
                });
            } catch (err) {
                // Domain not whitelisted in Firebase → fall back to the default email
                if (err?.code === 'auth/unauthorized-continue-uri' || err?.code === 'auth/invalid-continue-uri') {
                    await sendPasswordResetEmail(auth, user.email);
                } else throw err;
            }
            setView('sent');
            startResendCooldown();
            return true;
        } catch (err) {
            console.error('Send reset email failed:', err);
            const msg = err?.code === 'auth/too-many-requests'
                ? 'Too many requests. Please wait a few minutes and try again.'
                : err?.code === 'auth/network-request-failed'
                    ? 'No internet connection. Please check your network and try again.'
                    : 'We couldn\'t send the email. Please try again.';
            if (fromSentView) { setView('forgot'); }
            showAlert('cpwForgotAlert', msg);
            return false;
        } finally {
            if (!fromSentView) setBusy(sendBtn, false, 'Send Verification Link');
        }
    }

    sendBtn.addEventListener('click',   () => sendResetLink(false));
    resendBtn.addEventListener('click', () => sendResetLink(true));
}

// =============================================
// REQUEST INFORMATION CHANGE  (Account → Personal Information)
// Residents can't edit identity details directly. They tick what they want
// to change, fill in the new values, give a reason, and submit ONE request.
// Staff review it (old → new) in `profileChangeRequests`; nothing on the
// resident record changes until a request is approved.
// Not changeable here: email, contact number (and barangay / city / province).
// =============================================
const ICR_COLLECTION = 'profileChangeRequests';

const ICR_CSS = `
.icr-modal{max-width:520px}
.icr-intro{font-size:12.5px;color:var(--text-sub,#6B7A99);background:var(--bg,#F0F4FA);border-radius:12px;padding:10px 14px;margin-bottom:16px;line-height:1.55;font-weight:600}
.icr-opt{border:2px solid var(--border,#D0DCF0);border-radius:14px;margin-bottom:10px;background:#fff;transition:border-color .15s,box-shadow .15s}
.icr-opt.on{border-color:var(--primary-light,#2A5298);box-shadow:0 0 0 3px rgba(42,82,152,.08)}
.icr-head{display:flex;align-items:center;gap:12px;padding:12px 14px;cursor:pointer;user-select:none}
.icr-head input{width:18px;height:18px;accent-color:var(--primary,#1B3A6B);flex-shrink:0;cursor:pointer}
.icr-title{font-size:14px;font-weight:800;color:var(--text-main,#1B3A6B);white-space:nowrap}
.icr-cur{font-size:12px;font-weight:600;color:var(--text-light,#9AA5BC);margin-left:auto;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.icr-body{padding:2px 14px 12px}
.icr-row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.icr-body .cpw-field{margin-bottom:10px}
.icr-plain input,.icr-plain select{width:100%;height:44px;padding:0 14px;border:2px solid var(--border,#D0DCF0);border-radius:12px;font-family:'Nunito',sans-serif;font-size:14px;color:var(--text-main,#1B3A6B);background:#fff;outline:none}
.icr-plain input:focus,.icr-plain select:focus,.icr-textarea:focus{border-color:var(--primary-light,#2A5298);box-shadow:0 0 0 3px rgba(42,82,152,.12)}
.icr-textarea{width:100%;min-height:78px;padding:11px 14px;border:2px solid var(--border,#D0DCF0);border-radius:12px;font-family:'Nunito',sans-serif;font-size:14px;color:var(--text-main,#1B3A6B);resize:vertical;outline:none}
.cpw-field.err .icr-plain input,.cpw-field.err .icr-plain select,.cpw-field.err .icr-textarea{border-color:#DC3545}
.icr-fixed{font-size:12px;font-weight:700;color:var(--text-sub,#6B7A99);background:var(--bg,#F0F4FA);border-radius:10px;padding:9px 12px}
.icr-btns{display:flex;gap:10px;margin-top:6px}
.icr-btns .cpw-btn{flex:1}
.icr-hint{font-size:12px;font-weight:600;color:var(--text-sub,#6B7A99);background:var(--bg,#F0F4FA);border-radius:10px;padding:9px 12px;margin-bottom:10px;line-height:1.55}
.icr-hint b{color:var(--text-main,#1B3A6B)}
.icr-drop{width:100%;height:46px;border:2px dashed var(--border,#D0DCF0);border-radius:12px;background:transparent;color:var(--primary-light,#2A5298);font-family:'Nunito',sans-serif;font-size:13.5px;font-weight:800;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:8px}
.icr-drop svg{width:18px;height:18px}
.icr-drop:hover:not(:disabled){background:var(--bg,#F0F4FA);border-color:var(--primary-light,#2A5298)}
.icr-drop:disabled{opacity:.5;cursor:not-allowed}
.cpw-field.err .icr-drop{border-color:#DC3545}
.icr-thumbs{display:grid;gap:8px;margin-top:10px}
.icr-thumb{display:flex;align-items:center;gap:12px;border:2px solid var(--border,#D0DCF0);border-radius:12px;padding:8px 10px}
.icr-thumb img{width:48px;height:48px;object-fit:cover;border-radius:8px;flex-shrink:0;background:var(--bg,#F0F4FA)}
.icr-thumb .tn{flex:1;min-width:0}
.icr-thumb .tn div:first-child{font-size:13px;font-weight:800;color:var(--text-main,#1B3A6B);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.icr-thumb .tn div:last-child{font-size:11.5px;font-weight:600;color:var(--text-light,#9AA5BC)}
.icr-thumb button{border:none;background:transparent;color:#DC3545;font-family:'Nunito',sans-serif;font-size:12.5px;font-weight:800;cursor:pointer;padding:6px 8px;border-radius:8px}
.icr-thumb button:hover{background:var(--red-bg,#F8D7DA)}
.icr-click{cursor:pointer;border-radius:10px;transition:background .15s}
.icr-click:hover,.icr-click:focus-visible{background:rgba(42,82,152,.07);outline:none}
@keyframes icrFlash{0%,100%{box-shadow:0 0 0 0 rgba(133,100,4,0)}40%{box-shadow:0 0 0 6px rgba(133,100,4,.28)}}
.icr-banner.flash{animation:icrFlash 1.2s ease}
.icr-banner{border-radius:14px;padding:12px 16px;font-size:13px;font-weight:700;line-height:1.5;margin-top:14px}
.icr-banner.pending{background:var(--yellow-bg,#FFF3CD);color:var(--yellow-text,#856404)}
.icr-banner.rejected{background:var(--red-bg,#F8D7DA);color:var(--red-text,#721C24)}
.icr-banner small{display:block;font-weight:600;margin-top:2px;opacity:.9}
.icr-trigger{margin-top:14px;width:100%;height:46px;border:2px solid var(--primary-light,#2A5298);background:transparent;color:var(--primary-light,#2A5298);border-radius:12px;font-family:'Nunito',sans-serif;font-size:14px;font-weight:800;cursor:pointer}
.icr-trigger:hover:not(:disabled){background:var(--primary-light,#2A5298);color:#fff}
.icr-trigger:disabled{opacity:.55;cursor:not-allowed}
@media(max-width:480px){.icr-row{grid-template-columns:1fr}.icr-cur{display:none}}
`;

CPW_ICONS.edit = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';

CPW_ICONS.upload = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';

const ICR_MAX_PROOFS     = 2;        // photos per request
const ICR_MAX_PROOF_CHARS = 380000;  // per compressed photo (keeps the request under Firestore's 1 MB doc limit)
const ICR_MAX_ORIGINAL   = 10 * 1024 * 1024;

/** Shrink a photo in the browser → JPEG data URL under ICR_MAX_PROOF_CHARS */
async function icrCompress(file) {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('decode'));
        i.src = url;
    }).finally(() => URL.revokeObjectURL(url));

    let maxSide = 1400, quality = 0.75;
    for (let i = 0; i < 7; i++) {
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width  = Math.max(1, Math.round(img.naturalWidth  * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const out = c.toDataURL('image/jpeg', quality);
        if (out.length <= ICR_MAX_PROOF_CHARS) return out;
        quality = Math.max(0.5, quality - 0.08);
        maxSide = Math.round(maxSide * 0.8);
    }
    throw new Error('too_large');
}

const ICR_NAME_RE = /^[\p{L}][\p{L}\s.'’-]*$/u;

function icrInput(id, label, type = 'text', extra = '') {
    return `
    <div class="cpw-field" id="${id}Field">
        <label for="${id}">${label}</label>
        <div class="cpw-input icr-plain"><input type="${type}" id="${id}" ${extra}></div>
    </div>`;
}

function icrGroup(key, label, body) {
    return `
    <div class="icr-opt" id="icrOpt_${key}">
        <label class="icr-head">
            <input type="checkbox" id="icrChk_${key}">
            <span class="icr-title">${label}</span>
            <span class="icr-cur" id="icrCur_${key}"></span>
        </label>
        <div class="icr-body" id="icrBody_${key}" hidden>
            ${body}
            <div class="cpw-ferr" id="icrErr_${key}" role="alert"></div>
        </div>
    </div>`;
}

function wireInfoChangeRequest(user, userData, fullName) {
    // Reuse shared modal styles from the change-password module, plus ours
    if (!el('cpwStyles')) {
        const s = document.createElement('style'); s.id = 'cpwStyles'; s.textContent = CPW_CSS; document.head.appendChild(s);
    }
    if (!el('icrStyles')) {
        const s = document.createElement('style'); s.id = 'icrStyles'; s.textContent = ICR_CSS; document.head.appendChild(s);
    }
    if (el('icrOverlay')) return;

    // ── Current values (residency field name differs between versions → detect) ──
    const resKey = ['yearsOfResidency', 'yearsResidency', 'years_of_residency', 'residency', 'residencyYears']
        .find(k => userData[k] !== undefined && userData[k] !== null && userData[k] !== '') || 'yearsOfResidency';
    const cur = {
        firstName:   userData.firstName   || '',
        middleName:  userData.middleName  || '',
        lastName:    userData.lastName    || '',
        birthday:    userData.birthday    || '',
        sex:         userData.sex         || '',
        civilStatus: userData.civilStatus || '',
        houseNumber: userData.houseNumber || '',
        [resKey]:    userData[resKey] ?? ''
    };
    const today = new Date().toISOString().split('T')[0];
    const prettyDate = (v) => {
        const d = v ? new Date(v) : null;
        return d && !isNaN(d) ? d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' }) : 'Not provided';
    };

    // ── Groups: one checkbox each; `read` validates + returns the new values ──
    const GROUPS = [
        {
            key: 'name', label: 'Name', proof: 'required', hint: 'Valid ID, birth certificate or marriage certificate', keys: ['firstName', 'middleName', 'lastName'],
            summary: () => [cur.firstName, cur.middleName, cur.lastName].filter(Boolean).join(' ') || '—',
            read() {
                const v = { firstName: el('icrFirst').value.trim().replace(/\s+/g, ' '), middleName: el('icrMiddle').value.trim().replace(/\s+/g, ' '), lastName: el('icrLast').value.trim().replace(/\s+/g, ' ') };
                if (!v.firstName || !v.lastName) return { error: 'First name and last name are required.' };
                if (!ICR_NAME_RE.test(v.firstName) || !ICR_NAME_RE.test(v.lastName) || (v.middleName && !ICR_NAME_RE.test(v.middleName)))
                    return { error: 'Names can only contain letters, spaces, hyphens, apostrophes and periods.' };
                return { values: v };
            }
        },
        {
            key: 'birthday', label: 'Date of Birth', proof: 'required', hint: 'Birth certificate or a valid ID showing your birth date', keys: ['birthday'],
            summary: () => prettyDate(cur.birthday),
            read() {
                const v = el('icrBirthday').value;
                if (!v) return { error: 'Please enter your date of birth.' };
                if (v > today || v < '1900-01-01') return { error: 'Please enter a valid date of birth.' };
                return { values: { birthday: v } };
            }
        },
        {
            key: 'sex', label: 'Sex', proof: 'required', hint: 'Birth certificate or valid ID', keys: ['sex'],
            summary: () => cur.sex || 'Not provided',
            read() {
                const v = el('icrSex').value;
                return v ? { values: { sex: v } } : { error: 'Please select an option.' };
            }
        },
        {
            key: 'civil', label: 'Civil Status', proof: 'required', hint: 'Marriage certificate (or death certificate of spouse)', keys: ['civilStatus'],
            summary: () => cur.civilStatus || 'Not provided',
            read() {
                const v = el('icrCivil').value;
                return v ? { values: { civilStatus: v } } : { error: 'Please select an option.' };
            }
        },
        {
            key: 'address', label: 'Home Address', proof: 'optional', hint: 'Utility bill, lease or valid ID showing the new address', keys: ['houseNumber'],
            summary: () => cur.houseNumber || 'Not provided',
            read() {
                const v = el('icrHouse').value.trim().replace(/\s+/g, ' ');
                return v.length >= 3 ? { values: { houseNumber: v } } : { error: 'Please enter your house no. / street.' };
            }
        },
        {
            key: 'residency', label: 'Years of Residency', proof: 'optional', hint: 'Any document showing how long you have lived here', keys: [resKey],
            summary: () => cur[resKey] !== '' ? `${cur[resKey]} year(s)` : 'Not provided',
            read() {
                const raw = el('icrYears').value.trim();
                const n = Number(raw);
                if (raw === '' || !Number.isInteger(n) || n < 0 || n > 120) return { error: 'Enter a whole number from 0 to 120.' };
                return { values: { [resKey]: n } };
            }
        }
    ];

    // ── Build modal ──
    const wrap = document.createElement('div');
    wrap.id = 'icrOverlay';
    wrap.className = 'cpw-overlay';
    wrap.hidden = true;
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'icrTitle');
    wrap.innerHTML = `
    <div class="cpw-modal icr-modal">
        <button type="button" class="cpw-x" id="icrClose" aria-label="Close">${CPW_ICONS.close}</button>
        <div class="cpw-icon" id="icrIcon"></div>
        <h3 id="icrTitle">Request Information Change</h3>
        <p class="cpw-sub" id="icrSub">Tick what you want to update. Barangay staff will review your request before anything is changed.</p>

        <form id="icrForm" novalidate>
            ${icrGroup('name', 'Name', `
                <div class="icr-row">
                    ${icrInput('icrFirst', 'First name', 'text', 'autocomplete="off"')}
                    ${icrInput('icrLast', 'Last name', 'text', 'autocomplete="off"')}
                </div>
                ${icrInput('icrMiddle', 'Middle name <span style="font-weight:600;color:var(--text-light)">(optional)</span>', 'text', 'autocomplete="off"')}`)}
            ${icrGroup('birthday', 'Date of Birth', icrInput('icrBirthday', 'New date of birth', 'date', `max="${today}"`))}
            ${icrGroup('sex', 'Sex', `
                <div class="cpw-field" id="icrSexField"><label for="icrSex">New value</label>
                <div class="cpw-input icr-plain"><select id="icrSex"><option value="">Select</option><option>Male</option><option>Female</option></select></div></div>`)}
            ${icrGroup('civil', 'Civil Status', `
                <div class="cpw-field" id="icrCivilField"><label for="icrCivil">New value</label>
                <div class="cpw-input icr-plain"><select id="icrCivil"><option value="">Select</option><option>Single</option><option>Married</option><option>Widowed</option></select></div></div>`)}
            ${icrGroup('address', 'Home Address', `
                ${icrInput('icrHouse', 'House No. / Street', 'text', 'autocomplete="off"')}
                <div class="icr-fixed">Barangay Banicain, Olongapo City, Zambales</div>`)}
            ${icrGroup('residency', 'Years of Residency', icrInput('icrYears', 'Years of residency', 'number', 'min="0" max="120" step="1" inputmode="numeric"'))}

            <div class="cpw-field" id="icrProofField" style="margin-top:16px" hidden>
                <label>Supporting document <span id="icrProofReq" style="font-weight:600;color:var(--text-light)"></span></label>
                <div class="icr-hint" id="icrProofHint"></div>
                <input type="file" id="icrProofFile" accept="image/*" multiple hidden>
                <button type="button" class="icr-drop" id="icrProofBtn">${CPW_ICONS.upload}<span id="icrProofBtnTxt">Add photo of document</span></button>
                <div class="icr-thumbs" id="icrThumbs"></div>
                <div class="cpw-ferr" id="icrProofErr" role="alert"></div>
            </div>

            <div class="cpw-field" id="icrReasonField" style="margin-top:16px" hidden>
                <label for="icrReason">Reason for the change</label>
                <textarea id="icrReason" class="icr-textarea" maxlength="300" placeholder="e.g. Corrected spelling of my surname, I got married, I moved to a new house…"></textarea>
                <div class="cpw-ferr" id="icrReasonErr" role="alert"></div>
            </div>

            <div class="cpw-alert error" id="icrAlert" role="alert" hidden></div>
            <div class="icr-btns">
                <button type="button" class="cpw-btn ghost" id="icrCancel">Cancel</button>
                <button type="submit" class="cpw-btn" id="icrSubmit">Submit Request</button>
            </div>
        </form>

        <div id="icrViewDone" hidden>
            <button type="button" class="cpw-btn" id="icrDone">Done</button>
        </div>
    </div>`;
    document.body.appendChild(wrap);

    // ── Refs / state ──
    const form = el('icrForm'), viewDone = el('icrViewDone'), submitBtn = el('icrSubmit');
    let busy = false, hasPending = false, processing = false;
    let proofs = [];   // [{ name, size, dataUrl }]

    const setIcon = (name, ok = false) => { el('icrIcon').innerHTML = CPW_ICONS[name]; el('icrIcon').classList.toggle('ok', ok); };
    const setErr = (key, msg) => { el('icrErr_' + key).textContent = msg || ''; };
    const showAlert = (msg) => { const a = el('icrAlert'); a.textContent = msg || ''; a.hidden = !msg; };
    const selectedGroups = () => GROUPS.filter(g => el('icrChk_' + g.key).checked);

    function renderThumbs() {
        const box = el('icrThumbs');
        box.innerHTML = '';
        proofs.forEach((p, i) => {
            const row = document.createElement('div'); row.className = 'icr-thumb';
            const img = document.createElement('img'); img.src = p.dataUrl; img.alt = 'Document preview';
            const tn = document.createElement('div'); tn.className = 'tn';
            const n1 = document.createElement('div'); n1.textContent = p.name;
            const n2 = document.createElement('div'); n2.textContent = Math.max(1, Math.round(p.size / 1024)) + ' KB';
            tn.append(n1, n2);
            const rm = document.createElement('button'); rm.type = 'button'; rm.textContent = 'Remove';
            rm.addEventListener('click', () => { proofs.splice(i, 1); renderThumbs(); });
            row.append(img, tn, rm);
            box.appendChild(row);
        });
        const full = proofs.length >= ICR_MAX_PROOFS;
        el('icrProofBtn').disabled = full;
        el('icrProofBtnTxt').textContent = full ? `Maximum of ${ICR_MAX_PROOFS} photos added`
            : proofs.length ? 'Add another photo' : 'Add photo of document';
    }

    function updateProofUI() {
        const sel = selectedGroups();
        el('icrProofField').hidden = sel.length === 0;
        el('icrProofReq').textContent = sel.some(g => g.proof === 'required') ? '(required)' : '(optional)';
        const hint = el('icrProofHint');
        hint.innerHTML = '';
        sel.forEach(g => {
            const d = document.createElement('div');
            const b = document.createElement('b'); b.textContent = g.label + ': ';
            d.append(b, document.createTextNode(g.hint));
            hint.appendChild(d);
        });
    }

    function updateSubmitLabel() {
        const n = selectedGroups().length;
        updateProofUI();
        el('icrReasonField').hidden = n === 0;
        submitBtn.textContent = n > 1 ? `Submit Request (${n} changes)` : 'Submit Request';
    }

    function resetForm() {
        // Pre-fill with the CURRENT values so residents only edit what's wrong
        el('icrFirst').value = cur.firstName;  el('icrMiddle').value = cur.middleName;  el('icrLast').value = cur.lastName;
        el('icrBirthday').value = cur.birthday ? String(cur.birthday).slice(0, 10) : '';
        el('icrSex').value = cur.sex;  el('icrCivil').value = cur.civilStatus;
        el('icrHouse').value = cur.houseNumber;  el('icrYears').value = cur[resKey];
        el('icrReason').value = '';
        proofs = []; processing = false; renderThumbs();
        el('icrProofErr').textContent = ''; el('icrProofField').classList.remove('err');
        GROUPS.forEach(g => {
            el('icrChk_' + g.key).checked = false;
            el('icrBody_' + g.key).hidden = true;
            el('icrOpt_' + g.key).classList.remove('on');
            el('icrCur_' + g.key).textContent = 'Current: ' + g.summary();
            setErr(g.key, '');
        });
        ['icrFirst', 'icrLast', 'icrMiddle', 'icrBirthday', 'icrHouse', 'icrYears', 'icrSex', 'icrCivil'].forEach(id => el(id + 'Field')?.classList.remove('err'));
        el('icrReasonField').classList.remove('err'); el('icrReasonErr').textContent = '';
        showAlert('');
        updateSubmitLabel();
        submitBtn.disabled = false;
        busy = false;
    }

    function openModal(preselect) {
        if (hasPending) return;
        resetForm();
        setIcon('edit');
        el('icrTitle').textContent = 'Request Information Change';
        el('icrSub').textContent = 'Tick what you want to update. Barangay staff will review your request before anything is changed.';
        form.hidden = false; viewDone.hidden = true;
        wrap.hidden = false;
        // Opened from a clicked row → tick that item and show its inputs
        if (typeof preselect === 'string' && el('icrChk_' + preselect)) {
            el('icrChk_' + preselect).checked = true;
            el('icrChk_' + preselect).dispatchEvent(new Event('change'));
        }
    }
    function closeModal() { if (busy) return; wrap.hidden = true; }

    // ── Events ──
    GROUPS.forEach(g => {
        el('icrChk_' + g.key).addEventListener('change', (e) => {
            el('icrBody_' + g.key).hidden = !e.target.checked;
            el('icrOpt_' + g.key).classList.toggle('on', e.target.checked);
            setErr(g.key, ''); showAlert('');
            updateSubmitLabel();
            if (e.target.checked) el('icrBody_' + g.key).querySelector('input,select')?.focus();
        });
    });
    el('icrClose').addEventListener('click', closeModal);
    el('icrCancel').addEventListener('click', closeModal);
    el('icrDone').addEventListener('click', closeModal);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.hidden) closeModal(); });
    el('icrProofBtn').addEventListener('click', () => el('icrProofFile').click());
    el('icrProofFile').addEventListener('change', async (e) => {
        const files = [...e.target.files];
        e.target.value = '';
        const perr = el('icrProofErr');
        perr.textContent = '';
        el('icrProofField').classList.remove('err');
        for (const f of files) {
            if (proofs.length >= ICR_MAX_PROOFS) { perr.textContent = `You can attach up to ${ICR_MAX_PROOFS} photos.`; break; }
            if (!f.type.startsWith('image/'))   { perr.textContent = 'Please choose a photo (JPG or PNG).'; continue; }
            if (f.size > ICR_MAX_ORIGINAL)      { perr.textContent = 'That photo is over 10 MB. Please choose a smaller one.'; continue; }
            processing = true;
            submitBtn.disabled = true;
            el('icrProofBtnTxt').textContent = 'Preparing photo…';
            try {
                const dataUrl = await icrCompress(f);
                proofs.push({ name: f.name, size: Math.round(dataUrl.length * 0.75), dataUrl });
            } catch (err) {
                console.error('Proof photo failed:', err);
                perr.textContent = 'We couldn\'t read that photo. Try a JPG or PNG.';
            }
        }
        processing = false;
        submitBtn.disabled = false;
        renderThumbs();
    });
    el('icrReason').addEventListener('input', () => { el('icrReasonField').classList.remove('err'); el('icrReasonErr').textContent = ''; });

    // ── Submit: validate every ticked group, then create ONE request ──
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        if (processing) return showAlert('Please wait, your photo is still being prepared.');
        showAlert('');
        el('icrProofErr').textContent = ''; el('icrProofField').classList.remove('err');
        GROUPS.forEach(g => setErr(g.key, ''));
        el('icrReasonField').classList.remove('err'); el('icrReasonErr').textContent = '';

        const selected = selectedGroups();
        if (!selected.length) return showAlert('Tick at least one item you want to change.');

        const updates = {}, previous = {}, changedFields = [];
        let firstBad = null;
        for (const g of selected) {
            const r = g.read();
            if (r.error) { setErr(g.key, r.error); firstBad = firstBad || g.key; continue; }
            const same = g.keys.every(k => String(r.values[k] ?? '').trim() === String(cur[k] ?? '').trim());
            if (same) { setErr(g.key, 'This is the same as your current information.'); firstBad = firstBad || g.key; continue; }
            g.keys.forEach(k => { updates[k] = r.values[k]; previous[k] = cur[k] ?? ''; });
            changedFields.push(g.label);
        }
        const needProof = selected.some(g => g.proof === 'required');
        if (needProof && !proofs.length) {
            el('icrProofField').classList.add('err');
            el('icrProofErr').textContent = 'Please attach a photo of a supporting document.';
            firstBad = firstBad || 'proof';
        }
        const reason = el('icrReason').value.trim();
        if (reason.length < 10) {
            el('icrReasonField').classList.add('err');
            el('icrReasonErr').textContent = 'Please tell us why (at least 10 characters).';
            firstBad = firstBad || 'reason';
        }
        if (firstBad) {
            (firstBad === 'reason' ? el('icrReason') : firstBad === 'proof' ? el('icrProofBtn') : el('icrBody_' + firstBad).querySelector('input,select'))?.focus();
            return;
        }

        busy = true; submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="cpw-spin"></span> Submitting…';
        try {
            // Guard against a second pending request (e.g. from another tab)
            const dup = await getDocs(query(collection(db, ICR_COLLECTION), where('uid', '==', user.uid), where('status', '==', 'pending')));
            if (!dup.empty) { hasPending = true; busy = false; closeModal(); return; }

            await addDoc(collection(db, ICR_COLLECTION), {
                uid: user.uid,
                email: user.email,
                residentName: fullName,
                status: 'pending',
                changedFields,
                updates,
                previous,
                reason,
                proofRequired: needProof,
                proof: proofs.map(p => ({ name: p.name, type: 'image/jpeg', size: p.size, dataUrl: p.dataUrl })),
                createdAt: serverTimestamp()
            });
            busy = false;
            setIcon('check', true);
            el('icrTitle').textContent = 'Request Submitted';
            el('icrSub').textContent = `Your request to change ${changedFields.join(', ')} was sent to the barangay for review. You can track its status on this page.`;
            form.hidden = true; viewDone.hidden = false;
        } catch (err) {
            console.error('Info change request failed:', err);
            showAlert(err?.code === 'permission-denied'
                ? 'You don\'t have permission to submit this request. Please contact the barangay office.'
                : 'We couldn\'t submit your request. Please check your connection and try again.');
        } finally {
            busy = false;
            submitBtn.disabled = false;
            updateSubmitLabel();
        }
    });

    // ── Entry point: button + live status banner on the Account page ──
    let trigger = el('requestInfoChangeBtn');
    let banner  = el('icrBanner');
    if (!trigger) {
        const host = el('infoFullName')?.closest('[class*="card"], [class*="section"]') || document.querySelector('.content, main');
        if (host) {
            banner = document.createElement('div'); banner.id = 'icrBanner'; banner.hidden = true;
            trigger = document.createElement('button');
            trigger.type = 'button'; trigger.id = 'requestInfoChangeBtn'; trigger.className = 'icr-trigger';
            trigger.textContent = 'Request Information Change';
            host.appendChild(banner); host.appendChild(trigger);
        }
    }
    if (trigger) trigger.addEventListener('click', () => openModal());

    // ── Click a row in Personal Information → open the request with that item ticked ──
    const ROW_MAP = { infoFullName: 'name', infoBirthday: 'birthday', infoSex: 'sex', infoCivilStatus: 'civil', infoAddress: 'address', infoResidency: 'residency' };
    const flashBanner = () => {
        if (!banner || banner.hidden) return;
        banner.scrollIntoView({ behavior: 'smooth', block: 'center' });
        banner.classList.add('flash');
        setTimeout(() => banner.classList.remove('flash'), 1400);
    };
    // Pick the smallest element that holds only this one field (so rows never overlap)
    const pickRow = (v) => {
        const holdsOnlyThis = (n) => n && Object.keys(ROW_MAP).filter(i => el(i) && n.contains(el(i))).length === 1;
        return [v.closest('[class*="row"], [class*="item"], li, tr'), v.parentElement, v].find(holdsOnlyThis) || v;
    };
    Object.entries(ROW_MAP).forEach(([id, key]) => {
        const v = el(id);
        if (!v) return;
        const row = pickRow(v);
        if (row.dataset.icr) return;
        row.dataset.icr = key;
        row.classList.add('icr-click');
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.title = 'Click to request a change';
        const go = () => (hasPending ? flashBanner() : openModal(key));
        row.addEventListener('click', go);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });

    // Live status of the resident's latest request
    onSnapshot(query(collection(db, ICR_COLLECTION), where('uid', '==', user.uid)), (snap) => {
        const reqs = snap.docs.map(d => d.data())
            .sort((a, b) => (b.createdAt?.toMillis?.() ?? Date.now()) - (a.createdAt?.toMillis?.() ?? Date.now()));
        const latest = reqs[0];
        hasPending = latest?.status === 'pending';
        if (trigger) {
            trigger.disabled = hasPending;
            trigger.textContent = hasPending ? 'Request Pending Review' : 'Request Information Change';
        }
        if (!banner) return;
        if (latest && (latest.status === 'pending' || latest.status === 'rejected')) {
            const what = (latest.changedFields || []).join(', ');
            banner.hidden = false;
            banner.className = 'icr-banner ' + latest.status;
            banner.innerHTML = '';
            const line = document.createElement('div');
            line.textContent = latest.status === 'pending'
                ? `Your request to change ${what} is waiting for staff review.`
                : `Your request to change ${what} was not approved.`;
            banner.appendChild(line);
            if (latest.status === 'rejected' && latest.adminNote) {
                const note = document.createElement('small');
                note.textContent = 'Reason: ' + latest.adminNote;
                banner.appendChild(note);
            }
        } else {
            banner.hidden = true;
        }
    }, (err) => console.error('Info change status listener failed:', err));
}

// =============================================
// PRIORITY SECTORS  (Account → Priority Sectors)
// PWD / Senior Citizen can be declared later from here. The resident uploads
// an ID or certificate, and ONE `profileChangeRequests` document is created
// (requestType: 'sector'). Nothing on the resident record changes until staff
// approve it in Profile Changes. Sector fields are never written from here.
// =============================================
const SEC_CLOUD     = 'ddizbxtdd';
const SEC_PRESET    = 'barangaydocs_preset';
const SEC_MAX_BYTES = 5 * 1024 * 1024;
const SEC_DEFS = {
    pwd:    { label: 'PWD',            long: 'Person with Disability (PWD)', field: 'pwdStatus',    hint: 'PWD ID or PWD certificate', changed: 'PWD declaration' },
    senior: { label: 'Senior Citizen', long: 'Senior Citizen',                field: 'seniorStatus', hint: 'Senior Citizen ID',         changed: 'Senior Citizen declaration' }
};
const SEC_KEYS = Object.keys(SEC_DEFS);
const SEC_STATE_TEXT = {
    none:     'Not declared. Tap to declare.',
    pending:  'Pending review by barangay staff',
    verified: 'Verified',
    denied:   'Not approved. Tap to declare again.'
};

/** Whole years from yyyy-mm-dd, parsed by hand so time zones cannot shift the day */
function secAge(iso, today = new Date()) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').slice(0, 10));
    if (!m) return null;
    let age = today.getFullYear() - (+m[1]);
    const tm = today.getMonth() + 1, td = today.getDate();
    if (tm < +m[2] || (tm === +m[2] && td < +m[3])) age--;
    return age;
}

/** Resize a phone photo to a JPEG under 5MB (throws not-image / too-large) */
async function secPrepare(file) {
    if (file.type && !file.type.startsWith('image/')) throw new Error('not-image');
    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise((res, rej) => {
            const i = new Image();
            i.onload  = () => res(i);
            i.onerror = () => rej(new Error('decode-failed'));
            i.src = url;
        });
        const scale = Math.min(1, 1800 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width  = Math.max(1, Math.round(img.naturalWidth  * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
        if (!blob) throw new Error('decode-failed');
        if (blob.size > SEC_MAX_BYTES) throw new Error('too-large');
        const base = (file.name || 'proof').replace(/\.[^.]+$/, '');
        return new File([blob], base + '.jpg', { type: 'image/jpeg' });
    } catch (err) {
        if (err.message === 'decode-failed' && file.size <= SEC_MAX_BYTES) return file;
        if (err.message === 'decode-failed') throw new Error('too-large');
        throw err;
    } finally {
        URL.revokeObjectURL(url);
    }
}

async function secUpload(file, sector) {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('upload_preset', SEC_PRESET);
    fd.append('folder', 'barangaydocs/sector_proofs/' + sector);
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 60000);   // weak mobile data should not hang forever
    try {
        const res = await fetch(`https://api.cloudinary.com/v1_1/${SEC_CLOUD}/image/upload`, { method: 'POST', body: fd, signal: ctrl.signal });
        if (!res.ok) throw new Error('upload-failed');
        const data = await res.json();
        return { url: data.secure_url, publicId: data.public_id };
    } finally {
        clearTimeout(timer);
    }
}

function wireSectorDeclaration(user, userData, fullName) {
    if (!el('sectorCard') || el('secOverlay')) return;

    if (!el('cpwStyles')) {
        const s = document.createElement('style'); s.id = 'cpwStyles'; s.textContent = CPW_CSS; document.head.appendChild(s);
    }
    if (!el('icrStyles')) {
        const s = document.createElement('style'); s.id = 'icrStyles'; s.textContent = ICR_CSS; document.head.appendChild(s);
    }

    // ── Modal ──
    const wrap = document.createElement('div');
    wrap.id = 'secOverlay';
    wrap.className = 'cpw-overlay';
    wrap.hidden = true;
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'true');
    wrap.setAttribute('aria-labelledby', 'secTitle');
    wrap.innerHTML = `
    <div class="cpw-modal icr-modal">
        <button type="button" class="cpw-x" id="secClose" aria-label="Close">${CPW_ICONS.close}</button>
        <div class="cpw-icon" id="secIcon"></div>
        <h3 id="secTitle"></h3>
        <p class="cpw-sub" id="secSub"></p>

        <form id="secForm" novalidate>
            <div class="cpw-field" id="secFileField">
                <label>Proof <span style="font-weight:600;color:var(--text-light)">(required)</span></label>
                <div class="icr-hint" id="secHint"></div>
                <input type="file" id="secFile" accept="image/*" hidden>
                <button type="button" class="icr-drop" id="secFileBtn">${CPW_ICONS.upload}<span id="secFileBtnTxt">Take or choose a photo</span></button>
                <div class="icr-thumbs" id="secThumb"></div>
                <div class="cpw-ferr" id="secFileErr" role="alert"></div>
            </div>

            <div class="icr-banner pending" id="secWarn" hidden></div>

            <div class="cpw-field" style="margin-top:14px">
                <label for="secNote">Note <span style="font-weight:600;color:var(--text-light)">(optional)</span></label>
                <textarea id="secNote" class="icr-textarea" maxlength="300" placeholder="Anything the staff should know"></textarea>
            </div>

            <div class="cpw-alert error" id="secAlert" role="alert" hidden></div>
            <div class="icr-btns">
                <button type="button" class="cpw-btn ghost" id="secCancel">Cancel</button>
                <button type="submit" class="cpw-btn" id="secSubmit">Submit for Review</button>
            </div>
        </form>

        <div id="secDone" hidden>
            <button type="button" class="cpw-btn" id="secDoneBtn">Done</button>
        </div>
    </div>`;
    document.body.appendChild(wrap);

    // ── State ──
    let resident = { ...userData };   // kept live below
    let reqs     = [];                // this resident's profileChangeRequests
    let active   = null;              // 'pwd' | 'senior' while the modal is open
    let file     = null;
    let thumbUrl = null;
    let busy     = false;

    const form = el('secForm'), doneView = el('secDone'), submitBtn = el('secSubmit');
    const showAlert = (msg) => { const a = el('secAlert'); a.textContent = msg || ''; a.hidden = !msg; };
    const setIcon   = (name, ok = false) => { el('secIcon').innerHTML = CPW_ICONS[name]; el('secIcon').classList.toggle('ok', ok); };

    const anyPending = () => reqs.some(r => r.status === 'pending');
    function statusOf(key) {
        if (reqs.some(r => r.status === 'pending' && r.requestType === 'sector' && r.sector === key)) return 'pending';
        const s = resident[SEC_DEFS[key].field];
        return (s === 'pending' || s === 'verified' || s === 'denied') ? s : 'none';
    }
    const canDeclare = (st) => st === 'none' || st === 'denied';

    function renderRows() {
        SEC_KEYS.forEach(key => {
            const st  = statusOf(key);
            const p   = el('sectorStatus_' + key);
            p.textContent   = SEC_STATE_TEXT[st];
            p.dataset.state = st;
            el('sectorRow_' + key).classList.toggle('sector-locked', !canDeclare(st));
            el('sectorArrow_' + key).style.visibility = canDeclare(st) ? 'visible' : 'hidden';
        });
    }

    function clearFile() {
        if (thumbUrl) { URL.revokeObjectURL(thumbUrl); thumbUrl = null; }
        file = null;
        el('secThumb').innerHTML = '';
        el('secFileBtnTxt').textContent = 'Take or choose a photo';
    }

    function setFile(f) {
        clearFile();
        file = f;
        thumbUrl = URL.createObjectURL(f);
        const row = document.createElement('div'); row.className = 'icr-thumb';
        const img = document.createElement('img'); img.src = thumbUrl; img.alt = 'Proof preview';
        const tn  = document.createElement('div'); tn.className = 'tn';
        const n1  = document.createElement('div'); n1.textContent = f.name;
        const n2  = document.createElement('div'); n2.textContent = Math.max(1, Math.round(f.size / 1024)) + ' KB';
        tn.append(n1, n2);
        const rm  = document.createElement('button'); rm.type = 'button'; rm.textContent = 'Remove';
        rm.addEventListener('click', clearFile);
        row.append(img, tn, rm);
        el('secThumb').appendChild(row);
        el('secFileBtnTxt').textContent = 'Choose a different photo';
        el('secFileField').classList.remove('err');
        el('secFileErr').textContent = '';
    }

    function showView(kind) {   // 'form' | 'done'
        form.hidden     = kind !== 'form';
        doneView.hidden = kind !== 'done';
    }

    function openModal(key) {
        active = key;
        const def = SEC_DEFS[key];
        clearFile();
        el('secNote').value = '';
        el('secFileErr').textContent = '';
        el('secFileField').classList.remove('err');
        showAlert('');
        submitBtn.disabled = false;
        submitBtn.textContent = 'Submit for Review';
        setIcon('edit');
        el('secTitle').textContent = `Declare as ${def.long}`;
        el('secSub').textContent = 'Barangay staff will review your proof before your sector is verified. Only authorized staff can see it.';
        el('secHint').textContent = `Upload a clear photo of your ${def.hint}. Make sure the name and details are readable.`;

        // Declared Senior but the birth date on record says under 60: warn, never block
        const age  = secAge(resident.birthday);
        const warn = el('secWarn');
        if (key === 'senior' && age !== null && age < 60) {
            warn.textContent = 'The date of birth on your record makes you younger than 60. You can still submit, but staff will check your ID and may not approve it if it does not match.';
            warn.hidden = false;
        } else {
            warn.textContent = '';
            warn.hidden = true;
        }
        showView('form');
        wrap.hidden = false;
    }

    function openWait() {
        active = null;
        setIcon('lock');
        el('secTitle').textContent = 'Please wait for your pending request';
        el('secSub').textContent = 'You already have a request waiting for staff review. You can declare a priority sector once it has been reviewed.';
        showView('done');
        wrap.hidden = false;
    }

    function closeModal() {
        if (busy) return;
        wrap.hidden = true;
        clearFile();
        active = null;
    }

    function onRow(key) {
        if (!canDeclare(statusOf(key))) return;
        anyPending() ? openWait() : openModal(key);
    }

    // ── Events ──
    SEC_KEYS.forEach(key => {
        const row = el('sectorRow_' + key);
        row.addEventListener('click', () => onRow(key));
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRow(key); } });
    });
    el('secClose').addEventListener('click', closeModal);
    el('secCancel').addEventListener('click', closeModal);
    el('secDoneBtn').addEventListener('click', closeModal);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeModal(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.hidden) closeModal(); });

    el('secFileBtn').addEventListener('click', () => el('secFile').click());
    el('secFile').addEventListener('change', async (e) => {
        const picked = e.target.files[0];
        e.target.value = '';
        if (!picked) return;
        const ferr = el('secFileErr');
        ferr.textContent = '';
        try {
            setFile(await secPrepare(picked));
        } catch (err) {
            ferr.textContent = err.message === 'not-image' ? 'Please choose a photo (JPG or PNG).'
                : err.message === 'too-large' ? 'That photo is too large. Maximum size is 5MB.'
                : 'We couldn\'t read that photo. Please try another one.';
        }
    });

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy || !active) return;
        showAlert('');
        if (!file) {
            el('secFileField').classList.add('err');
            el('secFileErr').textContent = `Please add a photo of your ${SEC_DEFS[active].hint}.`;
            return;
        }

        const key  = active;
        const def  = SEC_DEFS[key];
        const note = el('secNote').value.trim();
        busy = true;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="cpw-spin"></span> Uploading…';
        try {
            // Only one pending request at a time (shared with info changes and profile picture)
            const dup = await getDocs(query(collection(db, ICR_COLLECTION), where('uid', '==', user.uid), where('status', '==', 'pending')));
            if (!dup.empty) {
                showAlert('You already have a request waiting for staff review. Please wait for it to be reviewed first.');
                return;
            }

            const { url, publicId } = await secUpload(file, key);
            submitBtn.innerHTML = '<span class="cpw-spin"></span> Submitting…';

            await addDoc(collection(db, ICR_COLLECTION), {
                uid: user.uid,
                email: user.email,
                residentName: fullName,
                status: 'pending',
                requestType: 'sector',
                sector: key,
                changedFields: [def.changed],
                updates: {},
                previous: { [def.field]: resident[def.field] || 'none' },
                reason: note,
                proofRequired: true,
                proof: [],
                sectorProofUrl: url,
                sectorProofPublicId: publicId,
                createdAt: serverTimestamp()
            });

            busy = false;
            setIcon('check', true);
            el('secTitle').textContent = 'Request Submitted';
            el('secSub').textContent = `Your ${def.label} declaration was sent to the barangay for review. You can track its status on this page.`;
            showView('done');
        } catch (err) {
            console.error('Sector declaration failed:', err);
            showAlert(err?.code === 'permission-denied'
                ? 'You don\'t have permission to submit this request. Please contact the barangay office.'
                : err?.message === 'upload-failed' || err?.name === 'AbortError'
                    ? 'We couldn\'t upload your photo. Please check your connection and try again.'
                    : 'We couldn\'t submit your request. Please check your connection and try again.');
        } finally {
            busy = false;
            submitBtn.disabled = false;
            submitBtn.textContent = 'Submit for Review';
        }
    });

    // ── Live data: the resident record (status) and this resident's requests ──
    onSnapshot(doc(db, 'residents', user.uid), (snap) => {
        if (snap.exists()) { resident = { ...resident, ...snap.data() }; renderRows(); }
    }, (err) => console.error('Sector status listener failed:', err));

    onSnapshot(query(collection(db, ICR_COLLECTION), where('uid', '==', user.uid)), (snap) => {
        reqs = snap.docs.map(d => d.data());
        renderRows();
    }, (err) => console.error('Sector request listener failed:', err));

    renderRows();
}

// =============================================
// SECURE CHANGE  (Account → Email / Contact Number)
// These can't be edited directly. Clicking the row asks "do you really want
// to change it?" and requires the resident's current PASSWORD first. Only
// after the password is confirmed can the new value be entered:
//   • Contact number → enter new number → saved
//   • Email          → enter new email → a verification link is sent to the NEW
//                      address; the email only changes once that link is opened.
// =============================================
const SC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const scReturnUrl = () => location.origin + location.pathname;

function scNormalizePH(v) {
    const n = String(v || '').replace(/[\s\-()]/g, '');
    if (/^\+639\d{9}$/.test(n)) return '0' + n.slice(3);
    if (/^639\d{9}$/.test(n))   return '0' + n.slice(2);
    if (/^09\d{9}$/.test(n))    return n;
    if (/^9\d{9}$/.test(n))     return '0' + n;
    return null;
}

function wireSecureChange(user, userData) {
    if (!el('cpwStyles')) {
        const s = document.createElement('style'); s.id = 'cpwStyles'; s.textContent = CPW_CSS; document.head.appendChild(s);
    }
    if (el('scOverlay')) return;

    const wrap = document.createElement('div');
    wrap.id = 'scOverlay'; wrap.className = 'cpw-overlay'; wrap.hidden = true;
    wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML = `
    <div class="cpw-modal">
        <button type="button" class="cpw-x" id="scClose" aria-label="Close">${CPW_ICONS.close}</button>
        <div class="cpw-icon" id="scIcon"></div>
        <h3 id="scTitle"></h3>
        <p class="cpw-sub" id="scSub"></p>
        <div id="scBody"></div>
    </div>`;
    document.body.appendChild(wrap);

    let busy = false;
    const WHAT = { contact: 'contact number', email: 'email address' };

    const close = () => { if (!busy) wrap.hidden = true; };
    const open  = () => { wrap.hidden = false; };
    const setHead = (icon, title, subParts, ok = false) => {
        el('scIcon').innerHTML = CPW_ICONS[icon] || CPW_ICONS.lock;
        el('scIcon').classList.toggle('ok', ok);
        el('scTitle').textContent = title;
        const sub = el('scSub'); sub.textContent = '';
        (Array.isArray(subParts) ? subParts : [subParts]).forEach(p => {
            if (p && p.b) { const b = document.createElement('b'); b.textContent = p.b; sub.appendChild(b); }
            else sub.appendChild(document.createTextNode(p));
        });
    };
    const body = () => { const b = el('scBody'); b.innerHTML = ''; return b; };
    const btn = (text, cls, fn) => { const x = document.createElement('button'); x.type = 'button'; x.className = 'cpw-btn' + (cls ? ' ' + cls : ''); x.textContent = text; x.addEventListener('click', fn); return x; };
    const gap = () => { const d = document.createElement('div'); d.style.height = '10px'; return d; };
    const field = (id, label, type, placeholder) => {
        const f = document.createElement('div'); f.className = 'cpw-field';
        f.innerHTML = `<label for="${id}">${label}</label><div class="cpw-input"><input id="${id}" type="${type}" autocomplete="off" placeholder="${placeholder || ''}"></div><div class="cpw-ferr" id="${id}Err"></div>`;
        return f;
    };
    const fieldErr = (id, msg) => { const e = el(id + 'Err'); if (e) e.textContent = msg || ''; e?.closest('.cpw-field')?.classList.toggle('err', !!msg); };

    // ── Step 1: "Do you really want to change?" + current password ──
    function viewConfirm(type) {
        setHead('lock', `Change ${WHAT[type]}?`,
            ['Do you really want to change your ' + WHAT[type] + '? For your security, enter your ', { b: 'current password' }, ' to continue.']);
        const b = body();
        const f = field('scPw', 'Current password', 'password', 'Enter your password');
        f.querySelector('input').autocomplete = 'current-password';
        b.appendChild(f);
        const go = btn('Yes, continue', '', async () => {
            if (busy) return;
            const pw = el('scPw').value;
            fieldErr('scPw', '');
            if (!pw) return fieldErr('scPw', 'Please enter your password.');
            busy = true; go.disabled = true; go.textContent = 'Checking…';
            try {
                await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, pw));
                busy = false; viewForm(type);
            } catch (err) {
                console.error('Password check failed:', err);
                busy = false; go.disabled = false; go.textContent = 'Yes, continue';
                fieldErr('scPw', ['auth/wrong-password', 'auth/invalid-credential', 'auth/invalid-login-credentials'].includes(err?.code) ? 'Incorrect password. Please try again.'
                    : err?.code === 'auth/too-many-requests' ? 'Too many attempts. Please wait a few minutes and try again.'
                    : err?.code === 'auth/network-request-failed' ? 'No internet connection. Please try again.'
                    : 'We couldn\'t verify your password. Please try again.');
            }
        });
        el('scPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
        b.append(go, gap(), btn('Cancel', 'ghost', close));
        open();
        el('scPw').focus();
    }

    // ── Step 2: enter the new value ──
    function viewForm(type) {
        const isContact = type === 'contact';
        setHead('check', 'Password confirmed',
            isContact ? 'Enter your new contact number.' : ['Enter your ', { b: 'new email address' }, '. We\'ll send it a verification link.'], true);
        const b = body();
        b.appendChild(field('scInput', isContact ? 'New contact number' : 'New email address', isContact ? 'tel' : 'email', isContact ? '09XXXXXXXXX' : 'name@example.com'));
        const label = isContact ? 'Save contact number' : 'Send verification to new email';
        const save = btn(label, '', async () => {
            if (busy) return;
            const raw = el('scInput').value.trim();
            fieldErr('scInput', '');
            let value;
            if (isContact) {
                value = scNormalizePH(raw);
                if (!value) return fieldErr('scInput', 'Enter a valid PH mobile number (e.g. 09171234567).');
                if (value === scNormalizePH(userData.contactNumber)) return fieldErr('scInput', 'That is already your contact number.');
            } else {
                value = raw.toLowerCase();
                if (!SC_EMAIL_RE.test(value)) return fieldErr('scInput', 'Enter a valid email address.');
                if (value === String(user.email).toLowerCase()) return fieldErr('scInput', 'That is already your email address.');
            }
            busy = true; save.disabled = true; save.textContent = 'Saving…';
            try {
                if (isContact) {
                    await updateDoc(doc(db, 'residents', user.uid), { contactNumber: value, updatedAt: serverTimestamp() });
                    userData.contactNumber = value;
                    const p = el('infoContact'); if (p) p.textContent = value;
                    busy = false; viewDone('Contact number updated', ['Your contact number is now ', { b: value }, '.']);
                } else {
                    await verifyBeforeUpdateEmail(user, value, { url: scReturnUrl() });
                    busy = false; viewDone('Verify your new email', ['We sent a verification link to ', { b: value }, '. Your email changes only after you open it, and you\'ll sign in with the new email afterwards. Until then your current email stays active.']);
                }
            } catch (e) {
                console.error('Secure change failed:', e);
                busy = false; save.disabled = false; save.textContent = label;
                fieldErr('scInput', e?.code === 'auth/email-already-in-use' ? 'That email is already used by another account.'
                  : e?.code === 'auth/invalid-email' ? 'Enter a valid email address.'
                  : e?.code === 'auth/requires-recent-login' ? 'Your session expired. Please start again.'
                  : e?.code === 'auth/quota-exceeded' ? 'Too many verification emails were sent today. Please try again later.'
                  : e?.code === 'permission-denied' ? 'You don\'t have permission to do this. Please contact the barangay office.'
                  : (e?.code === 'auth/unauthorized-continue-uri' || e?.code === 'auth/invalid-continue-uri') ? 'This web address is not authorized in Firebase (Authentication → Settings → Authorized domains).'
                  : 'Something went wrong. Please try again. (' + (e?.code || 'error') + ')');
            }
        });
        el('scInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') save.click(); });
        b.append(save, gap(), btn('Cancel', 'ghost', close));
        open();
        el('scInput').focus();
    }

    function viewDone(title, sub) {
        setHead('check', title, sub, true);
        const b = body(); b.appendChild(btn('Done', '', close)); open();
    }

    // ── Rows → start the flow ──
    [['infoContact', 'contact'], ['infoEmail', 'email']].forEach(([id, type]) => {
        const row = el(id)?.closest('.info-row');
        if (!row || row.dataset.sc) return;
        row.dataset.sc = type;
        row.tabIndex = 0; row.setAttribute('role', 'button');
        row.title = 'Click to change (password required)';
        const go = () => viewConfirm(type);
        row.addEventListener('click', go);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    });

    el('scClose').addEventListener('click', close);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.hidden) close(); });
}

/**
 * PROFILE PICTURE CHANGE  (Account → Personal Information → Profile Picture,
 * or the ✏️ badge on the avatar)
 * Same security as email / contact number: the resident confirms their current
 * PASSWORD first. The new photo is NOT applied directly — it goes into
 * `profileChangeRequests` (updates.faceUrl) and replaces `faceUrl` only after
 * the admin approves it on the Profile Changes page.
 */
const PC_SIDE      = 400;      // saved photo is a square of at most 400 x 400
const PC_MAX_CHARS = 150000;   // keeps the data URL small (it is stored in Firestore)
const PC_MAX_ORIGINAL = 10 * 1024 * 1024;

CPW_ICONS.camera = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>';

const PC_CSS = `
.pc-preview{width:132px;height:132px;border-radius:50%;margin:0 auto 14px;background:var(--bg,#F0F4FA);border:3px solid var(--border,#D0DCF0);display:flex;align-items:center;justify-content:center;overflow:hidden;color:var(--text-light,#9AA5BC)}
.pc-preview img{width:100%;height:100%;object-fit:cover;display:block}
.pc-preview svg{width:44px;height:44px}
.pc-tip{font-size:12px;font-weight:600;color:var(--text-sub,#6B7A99);background:var(--bg,#F0F4FA);border-radius:10px;padding:9px 12px;margin-bottom:12px;line-height:1.55;text-align:left}
.edit-badge.pc-live{cursor:pointer}
.edit-badge.pc-live:hover{filter:brightness(1.08)}
`;

/** Centre-crop to a square (biased upward so faces aren't cut off) → small JPEG data URL */
async function pcSquareJpeg(file) {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => rej(new Error('decode'));
        i.src = url;
    }).finally(() => URL.revokeObjectURL(url));

    const w = img.naturalWidth, h = img.naturalHeight, s = Math.min(w, h);
    const sx = (w - s) / 2;
    const sy = h > w ? (h - s) * 0.25 : 0;
    const out = Math.min(PC_SIDE, s);
    const c = document.createElement('canvas');
    c.width = c.height = out;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out, out);
    ctx.drawImage(img, sx, sy, s, s, 0, 0, out, out);

    let q = 0.85;
    for (let i = 0; i < 6; i++) {
        const data = c.toDataURL('image/jpeg', q);
        if (data.length <= PC_MAX_CHARS) return data;
        q -= 0.1;
    }
    throw new Error('too_large');
}

function wirePhotoChange(user, userData, fullName) {
    if (!el('cpwStyles')) {
        const s = document.createElement('style'); s.id = 'cpwStyles'; s.textContent = CPW_CSS; document.head.appendChild(s);
    }
    if (!el('pcStyles')) {
        const s = document.createElement('style'); s.id = 'pcStyles'; s.textContent = PC_CSS; document.head.appendChild(s);
    }
    if (el('pcOverlay')) return;

    const wrap = document.createElement('div');
    wrap.id = 'pcOverlay'; wrap.className = 'cpw-overlay'; wrap.hidden = true;
    wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true');
    wrap.innerHTML = `
    <div class="cpw-modal">
        <button type="button" class="cpw-x" id="pcClose" aria-label="Close">${CPW_ICONS.close}</button>
        <div class="cpw-icon" id="pcIcon"></div>
        <h3 id="pcTitle"></h3>
        <p class="cpw-sub" id="pcSub"></p>
        <div id="pcBody"></div>
    </div>`;
    document.body.appendChild(wrap);

    let busy = false;
    const close = () => { if (!busy) wrap.hidden = true; };
    const open  = () => { wrap.hidden = false; };
    const setHead = (icon, title, subParts, ok = false) => {
        el('pcIcon').innerHTML = CPW_ICONS[icon] || CPW_ICONS.lock;
        el('pcIcon').classList.toggle('ok', ok);
        el('pcTitle').textContent = title;
        const sub = el('pcSub'); sub.textContent = '';
        (Array.isArray(subParts) ? subParts : [subParts]).forEach(p => {
            if (p && p.b) { const b = document.createElement('b'); b.textContent = p.b; sub.appendChild(b); }
            else sub.appendChild(document.createTextNode(p));
        });
    };
    const body = () => { const b = el('pcBody'); b.innerHTML = ''; return b; };
    const btn = (text, cls, fn) => { const x = document.createElement('button'); x.type = 'button'; x.className = 'cpw-btn' + (cls ? ' ' + cls : ''); x.textContent = text; x.addEventListener('click', fn); return x; };
    const gap = () => { const d = document.createElement('div'); d.style.height = '10px'; return d; };
    const fieldErr = (id, msg) => { const e = el(id + 'Err'); if (e) e.textContent = msg || ''; e?.closest('.cpw-field')?.classList.toggle('err', !!msg); };
    const hasPendingRequest = async () => {
        const snap = await getDocs(query(collection(db, ICR_COLLECTION), where('uid', '==', user.uid), where('status', '==', 'pending')));
        return !snap.empty;
    };

    function viewDone(title, sub, ok = true) {
        setHead(ok ? 'check' : 'lock', title, sub, ok);
        const b = body(); b.appendChild(btn('Done', '', close)); open();
    }

    // ── Step 1: confirm with current password ──
    async function viewConfirm() {
        // one open request at a time (shared with the Information Change request)
        try {
            if (await hasPendingRequest()) {
                return viewDone('Request already pending',
                    'You already have a change request waiting for barangay review. You can send another once it has been reviewed.', false);
            }
        } catch (e) { console.error('Pending check failed:', e); }

        setHead('lock', 'Change profile picture?',
            ['Do you really want to change your profile picture? For your security, enter your ', { b: 'current password' }, ' to continue.']);
        const b = body();
        const f = document.createElement('div'); f.className = 'cpw-field';
        f.innerHTML = `<label for="pcPw">Current password</label><div class="cpw-input"><input id="pcPw" type="password" autocomplete="current-password" placeholder="Enter your password"></div><div class="cpw-ferr" id="pcPwErr"></div>`;
        b.appendChild(f);
        const go = btn('Yes, continue', '', async () => {
            if (busy) return;
            const pw = el('pcPw').value;
            fieldErr('pcPw', '');
            if (!pw) return fieldErr('pcPw', 'Please enter your password.');
            busy = true; go.disabled = true; go.textContent = 'Checking…';
            try {
                await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, pw));
                busy = false; viewPick();
            } catch (err) {
                console.error('Password check failed:', err);
                busy = false; go.disabled = false; go.textContent = 'Yes, continue';
                fieldErr('pcPw', ['auth/wrong-password', 'auth/invalid-credential', 'auth/invalid-login-credentials'].includes(err?.code) ? 'Incorrect password. Please try again.'
                    : err?.code === 'auth/too-many-requests' ? 'Too many attempts. Please wait a few minutes and try again.'
                    : err?.code === 'auth/network-request-failed' ? 'No internet connection. Please try again.'
                    : 'We couldn\'t verify your password. Please try again.');
            }
        });
        el('pcPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') go.click(); });
        b.append(go, gap(), btn('Cancel', 'ghost', close));
        open();
        el('pcPw').focus();
    }

    // ── Step 2: choose the new photo + submit ──
    function viewPick() {
        setHead('camera', 'Choose your new photo',
            'Barangay staff will review it. Your current picture stays until it is approved.', true);
        const b = body();
        let dataUrl = null, processing = false;

        const prev = document.createElement('div'); prev.className = 'pc-preview';
        const showCurrent = () => {
            prev.replaceChildren();
            if (userData.faceUrl) {
                const i = new Image(); i.alt = '';
                i.onload = () => prev.replaceChildren(i);
                i.src = faceThumb(userData.faceUrl);
            }
            if (!prev.firstChild) prev.innerHTML = CPW_ICONS.camera;
        };
        showCurrent();

        const tip = document.createElement('div'); tip.className = 'pc-tip';
        tip.textContent = 'Use a clear, recent photo of your face, looking at the camera, in good light. No sunglasses, filters or group photos.';

        const file = document.createElement('input');
        file.type = 'file'; file.accept = 'image/jpeg,image/png,image/webp'; file.hidden = true;

        const fld = document.createElement('div'); fld.className = 'cpw-field';
        fld.innerHTML = '<div class="cpw-ferr" id="pcFileErr" style="text-align:center"></div>';

        const pick = btn('Choose photo', 'ghost', () => file.click());
        const submit = btn('Submit for review', '', async () => {
            if (busy || processing) return;
            fieldErr('pcFile', '');
            if (!dataUrl) return fieldErr('pcFile', 'Please choose a photo first.');
            busy = true; submit.disabled = true; submit.textContent = 'Submitting…';
            try {
                if (await hasPendingRequest()) { busy = false; return viewDone('Request already pending', 'You already have a change request waiting for barangay review.', false); }
                await addDoc(collection(db, ICR_COLLECTION), {
                    uid: user.uid,
                    email: user.email,
                    residentName: fullName,
                    status: 'pending',
                    changedFields: ['Profile Picture'],
                    updates:  { faceUrl: dataUrl },
                    previous: { faceUrl: userData.faceUrl || '' },
                    reason: 'Profile picture update',
                    proofRequired: false,
                    proof: [],
                    createdAt: serverTimestamp()
                });
                busy = false;
                viewDone('Request submitted', 'Your new profile picture was sent to the barangay for review. We\'ll notify you once it is approved.');
            } catch (err) {
                console.error('Photo change request failed:', err);
                busy = false; submit.disabled = false; submit.textContent = 'Submit for review';
                fieldErr('pcFile', err?.code === 'permission-denied'
                    ? 'You don\'t have permission to submit this request. Please contact the barangay office.'
                    : 'We couldn\'t submit your request. Please check your connection and try again.');
            }
        });
        submit.disabled = true;

        file.addEventListener('change', async () => {
            const f = file.files[0];
            file.value = '';
            fieldErr('pcFile', '');
            if (!f) return;
            if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return fieldErr('pcFile', 'Please choose a JPG, PNG or WEBP photo.');
            if (f.size > PC_MAX_ORIGINAL) return fieldErr('pcFile', 'That photo is over 10 MB. Please choose a smaller one.');
            processing = true; submit.disabled = true; pick.textContent = 'Preparing photo…';
            try {
                dataUrl = await pcSquareJpeg(f);
                const i = new Image(); i.alt = ''; i.src = dataUrl;
                prev.replaceChildren(i);
                submit.disabled = false;
            } catch (err) {
                console.error('Photo prepare failed:', err);
                dataUrl = null; submit.disabled = true; showCurrent();
                fieldErr('pcFile', 'We couldn\'t read that photo. Try a different JPG or PNG.');
            }
            processing = false; pick.textContent = 'Choose a different photo';
        });

        b.append(prev, tip, file, fld, pick, gap(), submit, gap(), btn('Cancel', 'ghost', close));
        open();
    }

    // ── Entry points: the row, and a ✏️ badge on the avatar ──
    const row = el('infoPhoto')?.closest('.info-row');
    if (row && !row.dataset.pc) {
        row.dataset.pc = '1';
        row.tabIndex = 0; row.setAttribute('role', 'button');
        row.title = 'Click to change (password required)';
        row.addEventListener('click', viewConfirm);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); viewConfirm(); } });

        // show the current photo in the row's icon
        const icon = el('infoPhotoIcon');
        if (icon && userData.faceUrl) {
            const i = new Image(); i.alt = '';
            i.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:10px';
            i.onload = () => icon.replaceChildren(i);
            i.src = faceThumb(userData.faceUrl);
        }
    }

    // setAvatar() rewrites the avatar's children (also when the photo finishes
    // loading), so keep the badge attached with an observer.
    const av = document.querySelector('.profile-avatar');
    if (av) {
        const badge = document.createElement('div');
        badge.className = 'edit-badge pc-live'; badge.textContent = '✏️';
        badge.title = 'Change profile picture'; badge.setAttribute('role', 'button'); badge.tabIndex = 0;
        badge.addEventListener('click', viewConfirm);
        badge.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); viewConfirm(); } });
        const ensure = () => { if (badge.parentNode !== av) av.appendChild(badge); };
        new MutationObserver(ensure).observe(av, { childList: true });
        ensure();
    }

    el('pcClose').addEventListener('click', close);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.hidden) close(); });
}

/** Wire About, Terms & Conditions, Privacy Policy modal triggers */
function wireSettingsModals() {
    const open  = (id) => { const m = el(id); if (m) m.classList.add('show'); };
    const close = (id) => { const m = el(id); if (m) m.classList.remove('show'); };

    // Open triggers — menu items by id
    el('menuAbout')?.addEventListener('click',   () => open('modalAbout'));
    el('menuTerms')?.addEventListener('click',   () => open('modalTerms'));
    el('menuPrivacy')?.addEventListener('click', () => open('modalPrivacy'));

    // Close buttons inside modals
    ['modalAbout','modalTerms','modalPrivacy'].forEach(id => {
        const modal = el(id);
        if (!modal) return;
        modal.querySelectorAll('.modal-close-btn, .modal-understand-btn').forEach(btn => {
            btn.addEventListener('click', () => close(id));
        });
        // Close on overlay click
        modal.addEventListener('click', (e) => { if (e.target === modal) close(id); });
    });

    // Close on Escape
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            ['modalAbout','modalTerms','modalPrivacy'].forEach(id => close(id));
        }
    });
}

// =============================================
// =============================================
// REQUEST PAGE
// =============================================
// =============================================
function initRequest(user, userData) {
    const fullName = `${userData.firstName} ${userData.middleName ? userData.middleName.charAt(0) + '. ' : ''}${userData.lastName}`;

    // ── Live request list ──
    const reqRef = collection(db, 'requests');
    const q = query(reqRef, where('uid', '==', user.uid), orderBy('createdAt', 'desc'));

    onSnapshot(q, (snapshot) => {
        renderRequestList(snapshot, fullName);
    });

    // ── New Request Modal ──
    const newReqBtn = document.querySelector('.new-req-btn');
    if (newReqBtn) {
        newReqBtn.addEventListener('click', () => openModal());
    }

    // ── Submit Request ──
    const submitBtn = document.querySelector('.btn-submit');
    if (submitBtn) {
        submitBtn.addEventListener('click', () => submitRequest(user, userData, fullName));
    }
}

// ── Render request cards from Firestore snapshot ──
function renderRequestList(snapshot, fullName) {
    const listEl = document.querySelector('.request-list');
    if (!listEl) return;

    // Remove all dynamic cards (keep empty state)
    listEl.querySelectorAll('.request-card').forEach(c => c.remove());

    const emptyState = el('emptyState');

    if (snapshot.empty) {
        if (emptyState) emptyState.classList.add('show');
        return;
    }
    if (emptyState) emptyState.classList.remove('show');

    snapshot.forEach(docSnap => {
        const r = docSnap.data();
        const card = buildRequestCard(docSnap.id, r, fullName);
        listEl.insertBefore(card, emptyState);
    });

    // Re-apply active tab filter
    const activeTab = document.querySelector('.tab.active');
    if (activeTab) {
        const status = activeTab.dataset.status || 'all';
        filterByStatus(status);
    }
}

// ── Build a single request card element ──
function buildRequestCard(id, r, fullName) {
    const statusBadgeClass = {
        pending:    'pending',
        processing: 'processing',
        ready:      'ready',
        rejected:   'rejected'
    }[r.status] || 'pending';

    const statusLabel = {
        pending:    'Pending',
        processing: 'Processing',
        ready:      'Ready for Pickup',
        rejected:   'Rejected'
    }[r.status] || 'Pending';

    const submitted = r.createdAt ? formatDate(r.createdAt) : '—';
    const pickup    = r.readyAt   ? formatDate(r.readyAt)   : '—';

    // Track progress steps
    const steps = buildTrackSteps(r.status);

    const card = document.createElement('div');
    card.className = 'request-card';
    card.dataset.status = r.status;
    card.dataset.id = id;

    card.innerHTML = `
        <div class="card-top">
            <div class="req-icon">
                <img src="/${docIcon(r.documentType)}" alt=""
                     onerror="this.style.display='none'; this.nextElementSibling.style.display='block'">
                <div class="req-ph" style="display:none;"></div>
            </div>
            <div class="req-name">
                <h3>${r.documentType}</h3>
                <p>Ref: ${r.referenceNo} • ${submitted}</p>
            </div>
            <span class="badge ${statusBadgeClass}">${statusLabel}</span>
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
                ${r.status === 'ready' ? `
                <div>
                    <div class="d-label">Ready For Pickup</div>
                    <div class="d-val">${pickup}</div>
                </div>` : ''}
                ${r.status === 'rejected' && r.rejectReason ? `
                <div>
                    <div class="d-label">Reason</div>
                    <div class="d-val">${escapeHtml(r.rejectReason)}</div>
                </div>` : ''}
            </div>
            <button class="track-btn" onclick="toggleTrack(this)">Track Progress</button>
        </div>
        <div class="progress-track">
            <div class="track-row">${steps}</div>
        </div>
    `;

    return card;
}

// ── Build track step HTML based on current status ──
function buildTrackSteps(status) {
    const statuses = ['submitted', 'processing', 'approved', 'ready'];
    const labels   = ['Submitted', 'Processing', 'Approved', 'Ready'];

    // Map current Firestore status to step index
    const stepMap = {
        pending:    1,
        processing: 2,
        approved:   3,
        ready:      4,
        rejected:   -1
    };
    const currentStep = stepMap[status] ?? 1;
    const isRejected  = status === 'rejected';

    let html = '';
    statuses.forEach((s, i) => {
        const stepNum = i + 1;
        let dotClass = '';
        let content  = stepNum;

        if (isRejected && stepNum === 2) {
            dotClass = 'rejected';
            content  = '✕';
        } else if (stepNum < currentStep) {
            dotClass = 'done';
            content  = '✓';
        } else if (stepNum === currentStep) {
            dotClass = 'active';
        }

        html += `
            <div class="track-step">
                <div class="track-dot ${dotClass}">${content}</div>
                <div class="track-label">${labels[i]}</div>
            </div>`;

        if (stepNum < statuses.length) {
            const connDone = !isRejected && stepNum < currentStep;
            html += `<div class="track-connector ${connDone ? 'done' : ''}"></div>`;
        }
    });

    return html;
}

// ── Submit new document request to Firestore ──
async function submitRequest(user, userData, fullName) {
    const selected = document.querySelector('.doc-type-btn.selected');
    if (!selected) return alert('Please select a document type.');

    const purpose = el('purposeSelect')?.value;
    if (!purpose) return alert('Please select a purpose.');

    const notes  = el('notesInput')?.value.trim() || '';
    const docName = selected.dataset.name;
    const ref     = generateRef();

    try {
        await addDoc(collection(db, 'requests'), {
            uid:          user.uid,
            residentName: fullName,
            documentType: docName,
            purpose,
            notes,
            referenceNo:  ref,
            status:       'pending',
            barangay:     userData.barangay || 'Barangay Banicain',
            city:         userData.city     || 'Olongapo City',
            createdAt:    serverTimestamp(),
            readyAt:      null,
            rejectReason: null
        });

        closeModal();
        if (el('successRef')) el('successRef').textContent = `Ref: ${ref}`;
        if (el('successOverlay')) el('successOverlay').classList.add('show');

    } catch (err) {
        console.error('Submit request error:', err);
        alert('Failed to submit request: ' + err.message);
    }
}

// ── Tab filter ──
function filterByStatus(status) {
    const cards = document.querySelectorAll('.request-card');
    let visible = 0;
    cards.forEach(card => {
        const show = status === 'all' || card.dataset.status === status;
        card.style.display = show ? '' : 'none';
        if (show) visible++;
    });
    const empty = el('emptyState');
    if (empty) empty.classList.toggle('show', visible === 0);
}

// Expose tab filter for inline onclick in HTML
window.filterTab = function(status, tabEl) {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    tabEl.classList.add('active');
    filterByStatus(status);
};

// Expose track toggle for inline onclick in HTML
window.toggleTrack = function(btn) {
    const track = btn.closest('.request-card').querySelector('.progress-track');
    track.classList.toggle('show');
    btn.textContent = track.classList.contains('show') ? 'Hide' : 'Track Progress';
};

// Modal helpers exposed globally (referenced by HTML onclick attributes)
window.openModal = function() {
    const m = el('modalOverlay');
    if (m) m.classList.add('show');
};
window.closeModal = function() {
    const m = el('modalOverlay');
    if (m) m.classList.remove('show');
};
window.closeModalOutside = function(e) {
    if (e.target === el('modalOverlay')) window.closeModal();
};
window.selectDoc = function(btn) {
    document.querySelectorAll('.doc-type-btn').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
};
window.closeDone = function() {
    const o = el('successOverlay');
    if (o) o.classList.remove('show');
};

// Map document names to image filenames
function docIcon(name) {
    const map = {
        'Barangay Clearance':           'Icons/barangayclearance.png',
        'Cert. of Residency':           'Icons/certificateofresidency.png',
        'Certificate of Residency':     'Icons/certificateofresidency.png',
        'Cert. of Indigency':           'Icons/certificateofindigency.png',
        'Certificate of Indigency':     'Icons/certificateofindigency.png',
        'Business Clearance':           'Icons/barangaybusinessclearance.png',
        'Barangay Business Clearance':  'Icons/barangaybusinessclearance.png',
        'Job Seeker Cert.':             'Icons/firsttimejobseekercertificate.png',
        'Good Moral Char.':             'Icons/certificateofgoodmoralcharacter.png',
        'Certificate of Good Moral Character': 'Icons/certificateofgoodmoralcharacter.png',
        'Solo Parent Cert.':            'Icons/soloparentcertificate.png',
        'Solo Parent Certificate':      'Icons/soloparentcertificate.png',
        'Working Permit':               'Icons/workingpermit.png'
    };
    return map[name] || 'Icons/barangayclearance.png';
}

// =============================================
// =============================================
// SCAN / VERIFY QR PAGE
// =============================================
// =============================================
function initScanQR(user, userData) {
    const fullName = `${userData.firstName} ${userData.middleName ? userData.middleName.charAt(0) + '. ' : ''}${userData.lastName}`;

    // ── Manual Verify ──
    const verifyBtn = document.querySelector('.verify-btn');
    if (verifyBtn) {
        verifyBtn.addEventListener('click', () => {
            const val = el('refInput')?.value.trim();
            if (!val) return alert('Please enter a reference number.');
            lookupRequest(val, fullName);
        });
    }

    // Enter key on ref input
    el('refInput')?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
            const val = el('refInput').value.trim();
            if (val) lookupRequest(val, fullName);
        }
    });

    // ── Camera Simulate (replace with real QR lib if needed) ──
    const camBtn = document.querySelector('.cam-btn');
    if (camBtn) {
        camBtn.addEventListener('click', () => {
            alert('Camera scanning requires a physical device or QR library integration.\nUse Manual Verification to enter a reference number.');
        });
    }
}

// Lookup a request from Firestore by reference number
async function lookupRequest(refNo, currentUserName) {
    try {
        const q = query(
            collection(db, 'requests'),
            where('referenceNo', '==', refNo)
        );
        const snapshot = await getDocs(q);

        if (snapshot.empty) {
            showVerifyResult(null, refNo);
            return;
        }

        const data = snapshot.docs[0].data();
        showVerifyResult(data, refNo);

    } catch (err) {
        console.error('Verify error:', err);
        alert('Verification failed: ' + err.message);
    }
}

// Display verification result
function showVerifyResult(data, refNo) {
    const placeholder = el('resultPlaceholder');
    const card        = el('resultCard');

    if (!data) {
        // Not found
        if (placeholder) {
            placeholder.style.display = '';
            placeholder.querySelector('h3').textContent   = 'Not Found';
            placeholder.querySelector('p').textContent    = `No document found for reference "${refNo}". Please check the number and try again.`;
        }
        if (card) card.classList.remove('show');
        return;
    }

    if (placeholder) placeholder.style.display = 'none';
    if (card) {
        card.classList.add('show');

        // Header
        const hTitle = el('resultDocType');
        const hRef   = el('resultRef');
        if (hTitle) hTitle.textContent = data.documentType || '—';
        if (hRef)   hRef.textContent   = `Ref: ${data.referenceNo}`;

        // Badge — show status
        const badge = card.querySelector('.result-badge');
        if (badge) {
            if (['approved', 'ready', 'released'].includes(data.status)) {
                badge.style.background = 'var(--green-bg)';
                badge.style.color      = 'var(--green-text)';
                badge.innerHTML        = '✓ VERIFIED — Authentic Document';
            } else if (data.status === 'rejected') {
                badge.style.background = 'var(--red-bg)';
                badge.style.color      = 'var(--red-text)';
                badge.innerHTML        = '✕ REJECTED — Document Not Approved';
            } else {
                badge.style.background = 'var(--yellow-bg)';
                badge.style.color      = 'var(--yellow-text)';
                badge.innerHTML        = '○ PENDING — Document Not Yet Issued';
            }
        }

        // Rejection reason (under the badge)
        let rejBox = el('resultRejectReason');
        if (!rejBox && badge) {
            rejBox = document.createElement('div');
            rejBox.id = 'resultRejectReason';
            rejBox.style.cssText = 'margin-top:10px;padding:10px 14px;border-radius:10px;background:var(--red-bg);color:var(--red-text);font-size:13px;font-weight:700;line-height:1.4;';
            badge.insertAdjacentElement('afterend', rejBox);
        }
        if (rejBox) {
            const showReason = data.status === 'rejected' && data.rejectReason;
            rejBox.textContent   = showReason ? 'Reason: ' + data.rejectReason : '';
            rejBox.style.display = showReason ? '' : 'none';
        }

        // Fields
        const rName    = el('rName');
        const rType    = el('rType');
        const rDate    = el('rDate');
        const rValid   = el('rValid');
        const rPurpose = el('rPurpose');
        const rRef     = el('rRef');

        if (rName)    rName.textContent    = data.residentName   || '—';
        if (rType)    rType.textContent    = data.documentType   || '—';
        if (rDate)    rDate.textContent    = data.readyAt ? formatDate(data.readyAt)   : '—';
        if (rValid)   rValid.textContent   = data.readyAt ? validUntil(data.readyAt)   : '—';
        if (rPurpose) rPurpose.textContent = data.purpose        || '—';
        if (rRef)     rRef.textContent     = data.referenceNo    || refNo;

        // Status field
        const statusField = card.querySelector('.result-field:last-child .r-val');
        if (statusField) {
            const statusMap = {
                pending:    { text: 'Pending',             color: 'var(--yellow)' },
                processing: { text: 'Processing',          color: '#1565C0'       },
                approved:   { text: 'Active • Valid',      color: 'var(--green)'  },
                ready:      { text: 'Active • Valid',      color: 'var(--green)'  },
                released:   { text: 'Active • Valid',      color: 'var(--green)'  },
                rejected:   { text: 'Rejected',            color: 'var(--red)'    }
            };
            const s = statusMap[data.status] || statusMap.pending;
            statusField.textContent  = s.text;
            statusField.style.color  = s.color;
        }

        // Timeline — Processing step
        const tProc = el('timeProcessing');
        if (tProc && ['processing', 'approved', 'ready', 'released'].includes(data.status)) {
            const when = data.processedAt || data.approvedAt || data.readyAt || data.updatedAt;
            tProc.textContent = when ? formatDate(when) : 'Done';
            tProc.classList.remove('pending-txt');
        }

        // Timeline — Ready for Pickup step
        if (['ready', 'released'].includes(data.status)) {
            const lblReady  = el('lblReady');
            const timeReady = el('timeReady');
            if (lblReady) lblReady.classList.remove('muted');
            if (timeReady) {
                timeReady.textContent = data.readyAt ? formatDate(data.readyAt) : 'Done';
                timeReady.classList.remove('pending-txt');
            }
        }
    }
}

/** Add 1 year to a Firestore timestamp or ISO string */
function validUntil(val) {
    const d = val?.toDate ? val.toDate() : new Date(val);
    d.setFullYear(d.getFullYear() + 1);
    return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
}

// Reasons can contain admin-typed text ("Other"), so escape before innerHTML
function escapeHtml(v) {
    return String(v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}