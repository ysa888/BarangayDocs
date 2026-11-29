// =============================================
// Firebase Imports
// =============================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";
import {
    getFirestore,
    collection,
    getDocs,
    doc,
    updateDoc,
    getDoc,
    onSnapshot,
    query,
    where
} from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";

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

const app  = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db   = getFirestore(app);

const el = (id) => document.getElementById(id);

// =============================================
// Auth Guard — admins only
// =============================================
onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = '../barangaydocs_login.html';
        return;
    }

    const adminDoc = await getDoc(doc(db, 'admins', user.uid));
    if (!adminDoc.exists() || adminDoc.data().role !== 'admin') {
        alert('Access denied. Admins only.');
        await signOut(auth);
        window.location.href = '../barangaydocs_login.html';
        return;
    }

    loadPendingUsers();
    loadSidebarBadges();
});

// =============================================
// Sidebar Toggle
// =============================================
let sidebarOpen = true;
window.toggleSidebar = function () {
    sidebarOpen = !sidebarOpen;
    el('sidebar').classList.toggle('collapsed', !sidebarOpen);
    el('mainContent').classList.toggle('expanded', !sidebarOpen);
};

// =============================================
// Sign Out
// =============================================
el('sign-out-btn')?.addEventListener('click', async () => {
    await signOut(auth);
    window.location.href = '../barangaydocs_login.html';
});

// =============================================
// Toast
// =============================================
function showToast(msg) {
    const t = el('toast');
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 2800);
}

// =============================================
// Helpers
// =============================================
function getInitials(firstName, lastName) {
    return ((firstName?.[0] || '') + (lastName?.[0] || '')).toUpperCase();
}

// Shows the resident's face photo in a circle avatar, falling back to initials
function setAvatar(node, data) {
    node.textContent = getInitials(data.firstName, data.lastName);
    if (!data.faceUrl) return;
    const img = new Image();
    img.alt = '';
    img.onload = () => {
        node.textContent = '';
        node.appendChild(img);
    };
    img.src = data.faceUrl;
}

function formatDate(isoString) {
    if (!isoString) return '—';
    return new Date(isoString).toLocaleDateString('en-PH', {
        month: 'short', day: 'numeric', year: 'numeric'
    });
}

// =============================================
// Priority sectors (PWD / Senior Citizen)
// Staff verify the proof. Approving the account never changes a sector.
// =============================================
const SECTORS = {
    pwd:    { label: 'PWD',    status: 'pwdStatus',    proof: 'pwdProofUrl',    by: 'pwdVerifiedBy',    at: 'pwdVerifiedAt' },
    senior: { label: 'Senior', status: 'seniorStatus', proof: 'seniorProofUrl', by: 'seniorVerifiedBy', at: 'seniorVerifiedAt' }
};
const SECTOR_KEYS  = Object.keys(SECTORS);
const SECTOR_BADGE = { pending: ['waiting', 'Pending'], verified: ['active', 'Verified'], denied: ['inactive', 'Denied'] };

// Missing (older accounts) or unknown values count as "not declared"
function sectorStatusOf(data, key) {
    const s = data?.[SECTORS[key].status];
    return SECTOR_BADGE[s] ? s : 'none';
}

// Whole years from yyyy-mm-dd, parsed by hand so time zones cannot shift the day
function ageFromBirthday(iso, today = new Date()) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    let age = today.getFullYear() - (+m[1]);
    const tm = today.getMonth() + 1, td = today.getDate();
    if (tm < +m[2] || (tm === +m[2] && td < +m[3])) age--;
    return age;
}

// Small PWD / Senior badges under the name in a list row (fixed strings only)
function renderRowSectorBadges(row) {
    const box = row.querySelector('.sector-badges');
    if (!box) return;
    box.textContent = '';
    SECTOR_KEYS.forEach(key => {
        const status = sectorStatusOf(row._userData, key);
        if (status === 'none') return;
        const [cls, lbl] = SECTOR_BADGE[status];
        const b = document.createElement('span');
        b.className = `badge ${cls} sector-badge`;
        b.textContent = `${SECTORS[key].label} (${lbl})`;
        box.appendChild(b);
    });
}

let modalUid = null;   // whose Info modal is open

// =============================================
// View User — INFO Modal
// =============================================
function viewUser(uid, data) {
    setAvatar(el('modal-initials'), data);
    el('modal-name').textContent     = `${data.firstName} ${data.middleName ? data.middleName + ' ' : ''}${data.lastName}`;
    el('modal-email').textContent    = data.email || '—';
    el('modal-contact').textContent  = data.contactNumber || '—';
    el('modal-birthday').textContent = data.birthday || '—';
    el('modal-sex').textContent      = data.sex || '—';
    el('modal-civil').textContent    = data.civilStatus || '—';
    el('modal-address').textContent  = [data.houseNumber, data.street, data.barangay, data.city, data.province].filter(Boolean).join(', ') || '—';
    el('modal-years').textContent    = data.yearsResidency ? `${data.yearsResidency} year(s)` : '—';
    el('modal-joined').textContent   = formatDate(data.createdAt);

    // Status badge
    const statusBadge = el('modal-status');
    const statusMap   = { approved: ['active','Active'], rejected: ['inactive','Rejected'], pending: ['waiting','Waiting'] };
    const [cls, lbl]  = statusMap[data.status] || ['waiting','Waiting'];
    statusBadge.className   = `badge ${cls}`;
    statusBadge.textContent = lbl;

    // Valid ID + Face photo (shown for pending, approved and rejected users)
    const nonRes = data.residencyType === 'non-resident';
    renderPhoto('modal-valid-id-wrap', 'modal-open-id-btn', data.validIdUrl, 'Valid ID',
        nonRes ? 'No ID provided (optional for non-residents)' : 'No ID uploaded');
    renderPhoto('modal-face-wrap', 'modal-open-face-btn', data.faceUrl, 'Face photo', 'No face photo uploaded');

    // Non-resident (boarder): tag, label change, and landlord consent image
    el('modal-restype').style.display = nonRes ? 'inline-block' : 'none';
    el('modal-years-label').textContent = nonRes ? 'Length of Stay' : 'Years of Residency';
    el('modal-consent-section').style.display = nonRes ? 'block' : 'none';
    if (nonRes) {
        renderPhoto('modal-consent-wrap', 'modal-open-consent-btn', data.consentUrl, 'Landlord consent', 'No landlord consent uploaded');
    }

    modalUid = uid;
    renderSectorBlock(data);

    el('user-modal').classList.add('open');
}

// Fills the "Priority Sectors" block of the Info modal
function renderSectorBlock(data) {
    const declared = SECTOR_KEYS.filter(key => sectorStatusOf(data, key) !== 'none');
    el('modal-sector-none').style.display = declared.length ? 'none' : 'block';

    SECTOR_KEYS.forEach(key => {
        const cfg    = SECTORS[key];
        const status = sectorStatusOf(data, key);
        const block  = el(`modal-${key}-block`);
        block.style.display = status === 'none' ? 'none' : 'block';
        if (status === 'none') return;

        const [cls, lbl] = SECTOR_BADGE[status];
        const badge = el(`modal-${key}-status`);
        badge.className   = `badge ${cls}`;
        badge.textContent = lbl;

        renderPhoto(`modal-${key}-wrap`, `modal-open-${key}-btn`, data[cfg.proof],
            `${cfg.label} proof`, 'No proof uploaded');

        // Verify / Deny only while the decision is still open
        el(`modal-${key}-actions`).style.display = status === 'pending' ? 'flex' : 'none';
        el(`modal-${key}-verify`).disabled = false;
        el(`modal-${key}-deny`).disabled   = false;
    });

    // Declared Senior but the birth date on record says under 60: hint for the reviewer
    const note = el('modal-senior-warn');
    const age  = ageFromBirthday(data.birthday);
    const seniorDeclared = sectorStatusOf(data, 'senior') !== 'none';
    if (seniorDeclared && age !== null && age < 60) {
        note.textContent = `Declared as Senior Citizen, but the age on record is ${age}. Check the ID carefully.`;
        note.style.display = 'block';
    } else {
        note.textContent = '';
        note.style.display = 'none';
    }
}

// Verify or Deny one sector. Records who decided and when.
async function decideSector(uid, key, decision) {
    const cfg      = SECTORS[key];
    const adminUid = auth.currentUser?.uid;
    if (!adminUid) { showToast('Session expired. Please sign in again.'); return; }

    const verifyBtn = el(`modal-${key}-verify`);
    const denyBtn   = el(`modal-${key}-deny`);
    verifyBtn.disabled = true;
    denyBtn.disabled   = true;

    try {
        const stamp = {
            [cfg.status]: decision,
            [cfg.by]:     adminUid,
            [cfg.at]:     new Date().toISOString()
        };
        await updateDoc(doc(db, 'residents', uid), stamp);

        const row = el('row-' + uid);
        if (row) {
            row._userData = { ...row._userData, ...stamp };
            renderRowSectorBadges(row);
            if (modalUid === uid) renderSectorBlock(row._userData);
        }
        showToast(decision === 'verified' ? `✓ ${cfg.label} verified` : `${cfg.label} denied`);
    } catch (err) {
        console.error('Sector decision error:', err);
        verifyBtn.disabled = false;
        denyBtn.disabled   = false;
        showToast('Failed to save the decision.');
    }
}

SECTOR_KEYS.forEach(key => {
    el(`modal-${key}-verify`)?.addEventListener('click', () => decideSector(modalUid, key, 'verified'));
    el(`modal-${key}-deny`)?.addEventListener('click',   () => decideSector(modalUid, key, 'denied'));
});

// Renders a submitted photo into its box, with "Open Full Image" + click-to-enlarge
function renderPhoto(wrapId, btnId, url, altText, emptyText) {
    const wrap = el(wrapId);
    const btn  = el(btnId);
    if (!wrap) return;

    if (!url) {
        wrap.innerHTML = `<div class="valid-id-no-img">${emptyText}</div>`;
        if (btn) btn.style.display = 'none';
        return;
    }

    wrap.innerHTML = '';
    const img = document.createElement('img');
    img.alt = altText;
    img.addEventListener('error', () => {
        wrap.innerHTML = '<div class="valid-id-no-img">Image failed to load</div>';
    });
    img.addEventListener('click', () => {
        el('lightbox-img').src = url;
        el('lightbox').classList.add('open');
    });
    img.src = url;
    wrap.appendChild(img);

    if (btn) {
        btn.href = url;
        btn.style.display = 'inline-block';
    }
}

// Close the enlarged photo
el('lightbox')?.addEventListener('click', () => {
    el('lightbox').classList.remove('open');
    el('lightbox-img').src = '';
});

el('close-modal')?.addEventListener('click', () => el('user-modal').classList.remove('open'));
el('user-modal')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) el('user-modal').classList.remove('open');
});

// =============================================
// Approve User
// =============================================
async function approveUser(uid, row) {
    try {
        await updateDoc(doc(db, 'residents', uid), {
            status:     'approved',
            role:       'resident',
            approvedAt: new Date().toISOString()
        });

        row._userData = { ...row._userData, status: 'approved' };
        row.querySelector('.col-status .badge').className   = 'badge active';
        row.querySelector('.col-status .badge').textContent = 'Active';
        row.querySelector('.col-action').innerHTML =
            '<div class="action-row"><button class="btn-info">Info</button></div>';
        row.querySelector('.btn-info').addEventListener('click', () => viewUser(uid, row._userData));

        showToast('✓ User approved successfully');
    } catch (err) {
        console.error('Approve error:', err);
        showToast('Failed to approve user.');
    }
}

// =============================================
// Reject User
// =============================================
async function rejectUser(uid, row) {
    try {
        await updateDoc(doc(db, 'residents', uid), {
            status:     'rejected',
            rejectedAt: new Date().toISOString()
        });

        row._userData = { ...row._userData, status: 'rejected' };
        row.querySelector('.col-status .badge').className   = 'badge inactive';
        row.querySelector('.col-status .badge').textContent = 'Rejected';
        row.querySelector('.col-action').innerHTML =
            '<div class="action-row"><button class="btn-info">Info</button></div>';
        row.querySelector('.btn-info').addEventListener('click', () => viewUser(uid, row._userData));

        showToast('User rejected');
    } catch (err) {
        console.error('Reject error:', err);
        showToast('Failed to reject user.');
    }
}

// =============================================
// Build Row
// =============================================
function buildRow(uid, data) {
    const row = document.createElement('div');
    row.className = 'table-row';
    row.id = 'row-' + uid;

    row.innerHTML = `
        <div style="width:38px;flex-shrink:0;">
            <div class="user-avatar-sm"></div>
        </div>
        <div class="col-uname">
            <div>
                <h4>${data.firstName} ${data.lastName}</h4>
                <p>${data.email}</p>
                <div class="sector-badges"></div>
            </div>
        </div>
        <div class="col-contact"><span>${data.contactNumber || '—'}</span></div>
        <div class="col-date"><span>${formatDate(data.createdAt)}</span></div>
        <div class="col-brgy"><span>${[data.houseNumber, data.street].filter(Boolean).join(' ') || '—'}</span></div>
        <div class="col-restype">${data.residencyType === 'non-resident' ? '<span class="badge nonres">Non-Resident</span>' : '<span class="badge res">Resident</span>'}</div>
        <div class="col-status"><span class="badge waiting">Waiting</span></div>
        <div class="col-action">
            <div class="action-row">
                <button class="btn-info">Info</button>
                <button class="btn-approve">Approve</button>
                <button class="btn-reject">Reject</button>
            </div>
        </div>
    `;

    setAvatar(row.querySelector('.user-avatar-sm'), data);

    // Store data on row for re-use after approve/reject
    row._userData = data;
    renderRowSectorBadges(row);

    row.querySelector('.btn-info').addEventListener('click',    () => viewUser(uid, row._userData));
    row.querySelector('.btn-approve').addEventListener('click', () => approveUser(uid, row));
    row.querySelector('.btn-reject').addEventListener('click',  () => rejectUser(uid, row));

    return row;
}

// =============================================
// Load Pending Users — same getDocs pattern as allusers.js
// =============================================
async function loadPendingUsers() {
    const tbody = el('pending-table-body');
    tbody.innerHTML = '<div style="padding:24px;text-align:center;color:var(--text-sub);font-size:13px;">Loading...</div>';

    try {
        // Read full collection (same as allusers.js), filter pending client-side
        const snapshot = await getDocs(collection(db, 'residents'));

        const pending = snapshot.docs.filter(d => d.data().status === 'pending');

        if (pending.length === 0) {
            tbody.innerHTML = '<div style="padding:32px;text-align:center;color:var(--text-sub);font-size:13px;">No pending users at the moment.</div>';
            return;
        }

        tbody.innerHTML = '';
        pending.forEach(docSnap => {
            tbody.appendChild(buildRow(docSnap.id, docSnap.data()));
        });

    } catch (err) {
        console.error('Load error:', err);
        tbody.innerHTML = `<div style="padding:24px;text-align:center;color:var(--red);font-size:13px;">Error: ${err.message}</div>`;
    }
}

// =============================================
// Sidebar Badges — real-time
// =============================================
function loadSidebarBadges() {
    // Red badge — pending requests only
    onSnapshot(
        query(collection(db, 'requests'), where('status', '==', 'pending')),
        (snap) => {
            const badge = el('pending-requests-badge');
            if (badge) badge.textContent = snap.size;
        }
    );

    // Yellow badge — pending users only
    onSnapshot(
        query(collection(db, 'residents'), where('status', '==', 'pending')),
        (snap) => {
            const badge = el('pending-users-badge');
            if (badge) badge.textContent = snap.size;
        }
    );
}