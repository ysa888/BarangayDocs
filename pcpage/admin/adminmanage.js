// =============================================
// adminmanage.js — Super Admin: manage admin accounts
// =============================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut, createUserWithEmailAndPassword,
         sendPasswordResetEmail, deleteUser } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";
import { getFirestore, collection, onSnapshot, doc, setDoc, updateDoc, deleteDoc,
         serverTimestamp } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { PAGES, requireAccess, applySidebar } from './adminpermissions.js';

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
// Second app instance: creating an account here does NOT sign the super admin out.
const secondaryAuth = getAuth(initializeApp(firebaseConfig, 'secondary'));

const LOGIN = 'admin_login.html';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let admins = [];

function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------- sidebar / sign out ----------
window.toggleSidebar = () => {
    const sb = $('sidebar'), mobile = matchMedia('(max-width: 640px)').matches;
    if (mobile) { sb.classList.toggle('open'); $('sidebarBackdrop')?.classList.toggle('show'); }
    else { sb.classList.toggle('collapsed'); $('mainContent').classList.toggle('expanded'); }
};
$('sidebarBackdrop')?.addEventListener('click', () => { $('sidebar').classList.remove('open'); $('sidebarBackdrop').classList.remove('show'); });
document.addEventListener('click', async e => {
    if (e.target.closest('#sign-out-btn')) { await signOut(auth); location.href = LOGIN; }
});

// ---------- auth guard ----------
onAuthStateChanged(auth, async user => {
    if (!user) { location.href = LOGIN; return; }
    const me = await requireAccess(auth, db, user, LOGIN);   // super admin only on this page
    if (!me) return;
    applySidebar(me);
    const av = document.querySelector('.av-ph');
    if (av) av.textContent = ((me.firstName?.[0] || '') + (me.lastName?.[0] || '')).toUpperCase() || 'S';

    onSnapshot(collection(db, 'admins'), snap => {
        admins = snap.docs.map(d => ({ id: d.id, ...d.data() }))
                          .sort((a, b) => (a.role === 'superadmin' ? -1 : 0) - (b.role === 'superadmin' ? -1 : 0)
                                          || (a.email || '').localeCompare(b.email || ''));
        render(user.uid);
    }, err => { console.error(err); $('adminList').innerHTML = '<div class="am-empty">Could not load admins.</div>'; });
});

// ---------- list ----------
function render(myUid) {
    if (!admins.length) { $('adminList').innerHTML = '<div class="am-empty">No admins yet.</div>'; return; }
    $('adminList').innerHTML = admins.map(a => {
        const sup = a.role === 'superadmin', off = a.active === false;
        const count = sup || !a.permissions ? PAGES.length : PAGES.filter(p => a.permissions[p.key]).length;
        const access = sup ? 'All pages' : !a.permissions ? 'All pages (legacy)' : `${count} of ${PAGES.length} pages`;
        const actions = (sup || a.id === myUid) ? '<span class="am-note">—</span>' : `
            <button class="am-btn sm" data-act="access" data-id="${a.id}">Edit access</button>
            <button class="am-btn sm" data-act="reset" data-id="${a.id}">Reset password</button>
            <button class="am-btn sm" data-act="toggle" data-id="${a.id}">${off ? 'Activate' : 'Deactivate'}</button>
            <button class="am-btn sm danger" data-act="delete" data-id="${a.id}">Remove</button>`;
        return `<div class="am-row${off ? ' off' : ''}">
            <div class="am-who"><strong>${esc(((a.firstName || '') + ' ' + (a.lastName || '')).trim() || '(no name)')}</strong>
                <span>${esc(a.email || a.id)}</span></div>
            <div><span class="badge ${sup ? 'ready' : off ? 'rejected' : 'processing'}">${sup ? 'Super Admin' : off ? 'Inactive' : 'Admin'}</span></div>
            <div class="am-note">${access}</div>
            <div class="am-actions">${actions}</div></div>`;
    }).join('');
}

$('adminList').addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const a = admins.find(x => x.id === b.dataset.id); if (!a) return;
    if (b.dataset.act === 'access') openAccess(a);
    if (b.dataset.act === 'reset')  resetPassword(a);
    if (b.dataset.act === 'toggle') {
        await updateDoc(doc(db, 'admins', a.id), { active: a.active === false, updatedAt: serverTimestamp() })
            .then(() => toast(a.active === false ? 'Admin activated.' : 'Admin deactivated.'))
            .catch(err => toast('Failed: ' + err.code));
    }
    if (b.dataset.act === 'delete' && confirm(`Remove ${a.email}? They will no longer be able to open the admin panel.`)) {
        await deleteDoc(doc(db, 'admins', a.id)).then(() => toast('Admin removed.')).catch(err => toast('Failed: ' + err.code));
    }
});

// ---------- modal helpers ----------
function openModal(title, body, footer) {
    $('amTitle').textContent = title; $('amBody').innerHTML = body; $('amFoot').innerHTML = footer;
    $('amModal').classList.add('show');
}
const closeModal = () => $('amModal').classList.remove('show');
$('amModal').addEventListener('click', e => { if (e.target.id === 'amModal' || e.target.closest('[data-close]')) closeModal(); });

function permBoxes(values) {
    return `<div class="am-permhead"><b>Pages this admin can open</b>
        <span><a href="#" data-all="1">Check all</a> · <a href="#" data-all="0">Uncheck all</a></span></div>
        <div class="am-perms">${PAGES.map(p => `<label><input type="checkbox" value="${p.key}" ${!values || values[p.key] === true ? 'checked' : ''}> ${p.label}</label>`).join('')}</div>`;
}
const readPerms = () => Object.fromEntries([...document.querySelectorAll('.am-perms input')].map(i => [i.value, i.checked]));
$('amBody').addEventListener('click', e => {
    const l = e.target.closest('[data-all]'); if (!l) return; e.preventDefault();
    document.querySelectorAll('.am-perms input').forEach(i => i.checked = l.dataset.all === '1');
});

// ---------- create admin ----------
const genPassword = () => {
    const c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$';
    return Array.from(crypto.getRandomValues(new Uint32Array(12)), n => c[n % c.length]).join('');
};
$('addAdminBtn').addEventListener('click', () => {
    openModal('New Admin Account', `
        <div class="am-grid"><div><label>First name</label><input id="nFirst"></div><div><label>Last name</label><input id="nLast"></div></div>
        <label>Email</label><input id="nEmail" type="email">
        <label>Temporary password</label>
        <div class="am-pw"><input id="nPw" type="text" value="${genPassword()}"><button class="am-btn sm" id="nGen" type="button">Generate</button></div>
        <p class="am-note">Share this with the admin securely, then have them use "Reset password" to set their own.</p>
        ${permBoxes(null)}`,
        `<button class="am-btn" data-close>Cancel</button><button class="am-btn primary" id="nCreate">Create admin</button>`);
    $('nGen').onclick = () => $('nPw').value = genPassword();
    $('nCreate').onclick = createAdmin;
});

async function createAdmin() {
    const firstName = $('nFirst').value.trim(), lastName = $('nLast').value.trim();
    const email = $('nEmail').value.trim(), pw = $('nPw').value;
    if (!firstName || !lastName) return toast('Enter first and last name.');
    if (!email) return toast('Enter an email.');
    if (pw.length < 8) return toast('Password must be at least 8 characters.');

    const btn = $('nCreate'); btn.disabled = true; btn.textContent = 'Creating...';
    try {
        const cred = await createUserWithEmailAndPassword(secondaryAuth, email, pw);
        try {
            await setDoc(doc(db, 'admins', cred.user.uid), {
                firstName, lastName, email, role: 'admin', active: true,
                permissions: readPerms(), createdAt: serverTimestamp(), createdBy: auth.currentUser.uid
            });
        } catch (err) {                         // don't leave a login with no admin record
            await deleteUser(cred.user).catch(() => {});
            throw err;
        }
        await signOut(secondaryAuth);
        closeModal(); toast('Admin account created.');
    } catch (err) {
        console.error(err);
        const m = { 'auth/email-already-in-use': 'That email already has an account.',
                    'auth/invalid-email': 'Invalid email address.',
                    'auth/weak-password': 'Password is too weak.' }[err.code];
        toast(m || 'Failed: ' + (err.code || err.message));
        btn.disabled = false; btn.textContent = 'Create admin';
    }
}

// ---------- edit access ----------
function openAccess(a) {
    openModal('Edit access — ' + (a.email || ''), permBoxes(a.permissions || null),
        `<button class="am-btn" data-close>Cancel</button><button class="am-btn primary" id="aSave">Save</button>`);
    $('aSave').onclick = async () => {
        try { await updateDoc(doc(db, 'admins', a.id), { permissions: readPerms(), updatedAt: serverTimestamp() });
              closeModal(); toast('Access updated.'); }
        catch (err) { toast('Failed: ' + (err.code || err.message)); }
    };
}

// ---------- change password ----------
// The browser SDK cannot set another user's password; it can email them a reset link.
async function resetPassword(a) {
    if (!confirm(`Send a password reset email to ${a.email}?`)) return;
    try { await sendPasswordResetEmail(auth, a.email); toast('Reset email sent to ' + a.email); }
    catch (err) { toast('Failed: ' + (err.code || err.message)); }
}