// =============================================
// profilechanges.js
// Handles: admin_profile_changes.html
// Residents' "Request Information Change" submissions
// (collection: profileChangeRequests)
// =============================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";
import {
    getFirestore, collection, query, where, onSnapshot,
    doc, getDoc, updateDoc, addDoc, serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { sendSMS } from './sms.js';

const firebaseConfig = {
    apiKey: "AIzaSyDqRAX7DEFl2r6JbDpdsEOkip3jblgRTag",
    authDomain: "barangaydocs-df957.firebaseapp.com",
    projectId: "barangaydocs-df957",
    storageBucket: "barangaydocs-df957.firebasestorage.app",
    messagingSenderId: "1006488581565",
    appId: "1:1006488581565:web:b1269001298ff935838ed4",
    measurementId: "G-YG0Y575BRD"
};
const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db   = getFirestore(app);
const $    = (id) => document.getElementById(id);

const FIELD_LABELS = {
    firstName: 'First name', middleName: 'Middle name', lastName: 'Last name',
    birthday: 'Date of birth', sex: 'Sex', civilStatus: 'Civil status',
    houseNumber: 'House no. / street', faceUrl: 'Profile picture'
};
const labelOf = (k) => FIELD_LABELS[k] || (/resid/i.test(k) ? 'Years of residency' : k);

// ---------- priority sector requests (PWD / Senior Citizen) ----------
// A sector request carries the proof URL and the sector name. Approving it never
// applies `updates`: the write is built here from fixed fields only.
const SECTOR_DEFS = {
    pwd:    { label: 'PWD',            status: 'pwdStatus',    proof: 'pwdProofUrl',    publicId: 'pwdProofPublicId',    by: 'pwdVerifiedBy',    at: 'pwdVerifiedAt' },
    senior: { label: 'Senior Citizen', status: 'seniorStatus', proof: 'seniorProofUrl', publicId: 'seniorProofPublicId', by: 'seniorVerifiedBy', at: 'seniorVerifiedAt' }
};
const isSectorReq   = (r) => r?.requestType === 'sector' && !!SECTOR_DEFS[r.sector];
const isCloudUrl    = (u) => /^https:\/\/res\.cloudinary\.com\/ddizbxtdd\//.test(String(u || ''));
const proofCount    = (r) => (r.proof?.length || 0) + (isSectorReq(r) && isCloudUrl(r.sectorProofUrl) ? 1 : 0);

// Fields a normal information-change request may write. Anything else is refused.
const ALLOWED_UPDATE_KEYS = new Set([
    'firstName', 'middleName', 'lastName', 'birthday', 'sex', 'civilStatus', 'houseNumber', 'faceUrl',
    'yearsOfResidency', 'yearsResidency', 'years_of_residency', 'residency', 'residencyYears'
]);

// Builds exactly what approving a request is allowed to write (throws if it is not safe)
function buildApplyPayload(r) {
    if (isSectorReq(r)) {
        const d = SECTOR_DEFS[r.sector];
        if (!isCloudUrl(r.sectorProofUrl)) throw new Error('bad-sector-proof');
        return {
            [d.status]:   'verified',
            [d.proof]:    r.sectorProofUrl,
            [d.publicId]: String(r.sectorProofPublicId || ''),
            [d.by]:       auth.currentUser?.uid || '',
            [d.at]:       new Date().toISOString()
        };
    }
    const keys = Object.keys(r.updates || {});
    if (!keys.length || keys.some(k => !ALLOWED_UPDATE_KEYS.has(k)
        || !['string', 'number'].includes(typeof r.updates[k]))) throw new Error('bad-updates');
    return { ...r.updates };
}

let allRequests = [];      // [{ id, ...data }]
let activeTab   = 'pending';
let current     = null;    // request being reviewed

// ---------- helpers ----------
function toast(msg) {
    const t = $('pc-toast');
    t.textContent = msg; t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3200);
}
function fmtDate(v) {
    if (!v) return '—';
    const d = v?.toDate ? v.toDate() : new Date(v);
    return isNaN(d) ? '—' : d.toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
}
function fmtVal(k, v) {
    if (v === undefined || v === null || v === '') return '(empty)';
    if (k === 'birthday') {
        const d = new Date(v);
        return isNaN(d) ? String(v) : d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
    }
    if (/resid/i.test(k)) return `${v} year(s)`;
    return String(v);
}
// Profile pictures are shown as images, not text. Only https URLs or data:image/ are allowed.
function photoCell(cls, v) {
    const cell = el('div', cls);
    const s = String(v || '');
    if (!/^(https:\/\/|data:image\/)/.test(s)) { cell.textContent = '(no photo)'; return cell; }
    cell.style.textDecoration = 'none';
    cell.style.textAlign = 'center';
    const img = document.createElement('img');
    img.src = s; img.alt = 'Profile picture';
    img.style.cssText = 'width:96px;height:96px;object-fit:cover;border-radius:50%;cursor:zoom-in;border:2px solid #fff;box-shadow:0 0 0 1px #D0DCF0';
    img.addEventListener('click', () => { $('pc-lightbox').querySelector('img').src = s; $('pc-lightbox').classList.add('show'); });
    cell.appendChild(img);
    return cell;
}
function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;   // textContent → no HTML injection
    return e;
}

// ---------- notify resident (in-app record + SMS) ----------
async function notifyResident(r, requestId, approved, note) {
    try {
        await addDoc(collection(db, 'auditLogs'), {
            action:       approved ? 'profile_approved' : 'profile_rejected',
            targetType:   'profileChange',
            targetId:     requestId,
            referenceNo:  '',
            residentName: r.residentName || '',
            residentUid:  r.uid || '',
            documentType: isSectorReq(r) ? 'Priority sector' : 'Information change',
            details:      (r.changedFields || []).join(', ') + (note ? ' — Reason: ' + note : ''),
            adminUid:     auth.currentUser?.uid || '',
            adminEmail:   auth.currentUser?.email || '',
            createdAt:    serverTimestamp()
        });
    } catch (e) { console.error('Audit log failed (check Firestore rules):', e); }

    const what = (r.changedFields || []).join(', ') || 'personal information';
    const sectorLabel = isSectorReq(r) ? SECTOR_DEFS[r.sector].label : '';
    const message = sectorLabel
        ? (approved
            ? `BarangayDocs: Your ${sectorLabel} declaration was APPROVED. Your priority sector is now verified.`
            : `BarangayDocs: Your ${sectorLabel} declaration was not approved.${note ? ' Reason: ' + note : ''}`)
        : approved
            ? `BarangayDocs: Your request to change ${what} was APPROVED and your information has been updated.`
            : `BarangayDocs: Your request to change ${what} was not approved.${note ? ' Reason: ' + note : ''}`;

    try {
        await addDoc(collection(db, 'notifications'), {
            uid: r.uid, requestId, type: 'profile_change',
            status: approved ? 'approved' : 'rejected',
            title: isSectorReq(r)
                ? (approved ? 'Priority sector approved' : 'Priority sector not approved')
                : (approved ? 'Information change approved' : 'Information change rejected'),
            message, read: false, createdAt: serverTimestamp()
        });
    } catch (e) { console.error('In-app notification failed (check Firestore rules):', e); }

    try {
        const rs = await getDoc(doc(db, 'residents', r.uid));
        const d  = rs.exists() ? rs.data() : {};
        await sendSMS(d.contactNumber || d.phone || d.mobile, message);
    } catch (e) { console.error('SMS failed:', e); }
}

// ---------- list ----------
function renderList() {
    const list = $('pc-list');
    list.innerHTML = '';
    const rows = allRequests
        .filter(r => activeTab === 'all' || r.status === activeTab)
        .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));

    $('pc-count-pending').textContent = allRequests.filter(r => r.status === 'pending').length;

    if (!rows.length) {
        list.appendChild(el('div', 'pc-empty', activeTab === 'pending' ? 'No pending profile change requests.' : 'Nothing here yet.'));
        return;
    }
    rows.forEach(r => {
        const row  = el('div', 'pc-row');
        const who  = el('div', 'who');
        who.append(el('h4', '', r.residentName || '—'), el('p', '', r.email || ''));
        const what = el('div', 'what', (r.changedFields || []).join(', ') || '—');
        what.appendChild(el('small', '', proofCount(r) + ' document(s) attached'));
        what.firstChild.after(document.createElement('br'));
        const when = el('div', 'when', fmtDate(r.createdAt));
        const st   = el('div', 'st');
        st.appendChild(el('span', 'pc-pill ' + (r.status || 'pending'), (r.status || 'pending').replace(/^./, c => c.toUpperCase())));
        const act  = el('div', 'act');
        const btn  = el('button', 'pc-review', r.status === 'pending' ? 'Review' : 'View');
        btn.addEventListener('click', () => openReview(r));
        act.appendChild(btn);
        row.append(who, what, when, st, act);
        list.appendChild(row);
    });
}

// ---------- review modal ----------
function openReview(r) {
    current = r;
    const pending = r.status === 'pending';
    $('pc-title').textContent = r.residentName || 'Review request';
    $('pc-sub').textContent = `Submitted ${fmtDate(r.createdAt)} · ${r.email || ''}`;

    const diff = $('pc-diff');
    diff.innerHTML = ''; diff.className = 'pc-diff';
    if (isSectorReq(r)) {
        const d = SECTOR_DEFS[r.sector];
        const prev = r.previous?.[d.status];
        diff.append(
            el('div', 'lbl', 'Priority sector'),
            el('div', 'pc-old', prev === 'denied' ? 'Previously not approved' : 'Not declared'),
            el('div', 'pc-arrow', '→'),
            el('div', 'pc-new', `Declared as ${d.label}`)
        );
    }
    Object.keys(r.updates || {}).forEach(k => {
        diff.append(
            el('div', 'lbl', labelOf(k)),
            k === 'faceUrl' ? photoCell('pc-old', r.previous?.[k]) : el('div', 'pc-old', fmtVal(k, r.previous?.[k])),
            el('div', 'pc-arrow', '→'),
            k === 'faceUrl' ? photoCell('pc-new', r.updates[k]) : el('div', 'pc-new', fmtVal(k, r.updates[k]))
        );
    });

    $('pc-reason').textContent = r.reason || '—';

    const proofs = $('pc-proofs');
    proofs.innerHTML = '';
    (r.proof || []).forEach(p => {
        if (!p?.dataUrl || !String(p.dataUrl).startsWith('data:image/')) return;
        const img = document.createElement('img');
        img.src = p.dataUrl; img.alt = p.name || 'Supporting document';
        img.addEventListener('click', () => {
            $('pc-lightbox').querySelector('img').src = p.dataUrl;
            $('pc-lightbox').classList.add('show');
        });
        proofs.appendChild(img);
    });
    if (isSectorReq(r) && isCloudUrl(r.sectorProofUrl)) {
        const img = document.createElement('img');
        img.src = r.sectorProofUrl; img.alt = SECTOR_DEFS[r.sector].label + ' proof';
        img.addEventListener('click', () => {
            $('pc-lightbox').querySelector('img').src = r.sectorProofUrl;
            $('pc-lightbox').classList.add('show');
        });
        proofs.appendChild(img);
    }
    $('pc-proof-block').hidden = !proofs.children.length;

    // Senior declared but the birth date on record says under 60: hint for the reviewer
    $('pc-sector-note').hidden = true;
    if (isSectorReq(r) && r.sector === 'senior') {
        getDoc(doc(db, 'residents', r.uid)).then((snap) => {
            if (current !== r || !snap.exists()) return;
            const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(snap.data().birthday || ''));
            if (!m) return;
            const t = new Date();
            let age = t.getFullYear() - (+m[1]);
            if (t.getMonth() + 1 < +m[2] || (t.getMonth() + 1 === +m[2] && t.getDate() < +m[3])) age--;
            if (age < 60) {
                $('pc-sector-note-txt').textContent = `Declared as Senior Citizen, but the age on record is ${age}. Check the ID carefully.`;
                $('pc-sector-note').hidden = false;
            }
        }).catch((e) => console.error('Could not read birth date:', e));
    }

    $('pc-note').value = ''; $('pc-note-err').textContent = '';
    $('pc-note-block').hidden = true;
    $('pc-actions').hidden = !pending;
    $('pc-approve').disabled = $('pc-reject').disabled = false;
    $('pc-reject').textContent = 'Reject';

    if (!pending && r.status === 'rejected' && r.adminNote) {
        $('pc-note-block').hidden = false;
        $('pc-note').value = r.adminNote; $('pc-note').readOnly = true;
    } else { $('pc-note').readOnly = false; }

    $('pc-modal').classList.add('show');
}
const closeReview = () => { $('pc-modal').classList.remove('show'); current = null; };

async function approve() {
    if (!current) return;
    const r = current;
    $('pc-approve').disabled = $('pc-reject').disabled = true;
    $('pc-approve').textContent = 'Applying…';
    try {
        // 1) apply the new values to the resident's record (only fields this request type may write)
        await updateDoc(doc(db, 'residents', r.uid), { ...buildApplyPayload(r), updatedAt: serverTimestamp() });
        // 2) mark the request approved
        await updateDoc(doc(db, 'profileChangeRequests', r.id), {
            status: 'approved', reviewedAt: serverTimestamp(), reviewedBy: auth.currentUser?.uid || null
        });
        notifyResident(r, r.id, true);
        closeReview();
        toast('✓ Approved. Resident information updated.');
    } catch (err) {
        console.error('Approve failed:', err);
        toast(err?.code === 'permission-denied' ? 'Permission denied. Check Firestore rules.'
            : err?.message === 'bad-sector-proof' ? 'This request has no valid proof image. Please reject it instead.'
            : err?.message === 'bad-updates' ? 'This request contains fields that cannot be applied. Please reject it.'
            : 'Failed to approve. Please try again.');
    } finally { $('pc-approve').textContent = 'Approve & Apply Changes'; $('pc-approve').disabled = $('pc-reject').disabled = false; }
}

async function reject() {
    if (!current) return;
    // first click reveals the reason box, second click confirms
    if ($('pc-note-block').hidden) {
        $('pc-note-block').hidden = false;
        $('pc-note').focus();
        $('pc-reject').textContent = 'Confirm Reject';
        return;
    }
    const note = $('pc-note').value.trim();
    if (note.length < 5) { $('pc-note-err').textContent = 'Please enter a reason (at least 5 characters).'; return; }
    const r = current;
    $('pc-approve').disabled = $('pc-reject').disabled = true;
    try {
        await updateDoc(doc(db, 'profileChangeRequests', r.id), {
            status: 'rejected', adminNote: note,
            reviewedAt: serverTimestamp(), reviewedBy: auth.currentUser?.uid || null
        });
        notifyResident(r, r.id, false, note);
        closeReview();
        toast('Request rejected.');
    } catch (err) {
        console.error('Reject failed:', err);
        toast(err?.code === 'permission-denied'
            ? 'Permission denied. Check Firestore rules.' : 'Failed to reject. Please try again.');
    } finally { $('pc-approve').disabled = $('pc-reject').disabled = false; }
}

// ---------- sidebar / sign out ----------
let sidebarOpen = true;
window.toggleSidebar = function () {
    sidebarOpen = !sidebarOpen;
    $('sidebar').classList.toggle('collapsed', !sidebarOpen);
    $('mainContent').classList.toggle('expanded', !sidebarOpen);
};
$('sign-out-btn')?.addEventListener('click', async () => {
    await signOut(auth);
    window.location.href = '../barangaydocs_login.html';
});

function loadSidebarBadges() {
    onSnapshot(query(collection(db, 'requests'), where('status', 'in', ['pending', 'processing', 'approved'])),
        (s) => { const b = $('pending-requests-badge'); if (b) b.textContent = s.size; });
    onSnapshot(collection(db, 'residents'),
        (s) => { const b = $('pending-users-badge'); if (b) b.textContent = s.docs.filter(d => d.data().status === 'pending').length; });
}

// ---------- init ----------
onAuthStateChanged(auth, async (user) => {
    if (!user) { window.location.href = '../barangaydocs_login.html'; return; }
    const adminDoc = await getDoc(doc(db, 'admins', user.uid));
    if (!adminDoc.exists() || adminDoc.data().role !== 'admin') {
        alert('Access denied. Admins only.');
        await signOut(auth);
        window.location.href = '../barangaydocs_login.html';
        return;
    }

    onSnapshot(collection(db, 'profileChangeRequests'), (snap) => {
        allRequests = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        renderList();
        const b = $('profile-changes-badge');
        if (b) b.textContent = allRequests.filter(r => r.status === 'pending').length;
    }, (err) => {
        console.error('Profile change listener failed:', err);
        $('pc-list').innerHTML = '';
        $('pc-list').appendChild(el('div', 'pc-empty', 'Could not load requests. Check Firestore rules.'));
    });
    loadSidebarBadges();
});

document.querySelectorAll('.pc-tab').forEach(t => t.addEventListener('click', () => {
    document.querySelectorAll('.pc-tab').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    activeTab = t.dataset.status;
    renderList();
}));
$('pc-close').addEventListener('click', closeReview);
$('pc-modal').addEventListener('mousedown', (e) => { if (e.target === $('pc-modal')) closeReview(); });
$('pc-approve').addEventListener('click', approve);
$('pc-reject').addEventListener('click', reject);
$('pc-lightbox').addEventListener('click', () => $('pc-lightbox').classList.remove('show'));
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('pc-lightbox').classList.remove('show'); closeReview(); }
});