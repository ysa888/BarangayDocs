// =============================================
// adminpermissions.js  (shared by EVERY admin page)
// Page access control + sidebar filtering
// =============================================
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-firestore.js";
import { signOut } from "https://www.gstatic.com/firebasejs/12.12.1/firebase-auth.js";

// key = file name without "admin_" and ".html"
export const PAGES = [
    { key: 'dashboard',        label: 'Dashboard',        file: 'admin_dashboard.html' },
    { key: 'analytics',        label: 'Analytics',        file: 'admin_analytics.html' },
    { key: 'pending_requests', label: 'Pending Requests', file: 'admin_pending_requests.html' },
    { key: 'all_requests',     label: 'All Requests',     file: 'admin_all_requests.html' },
    { key: 'pending_users',    label: 'Pending Users',    file: 'admin_pending_users.html' },
    { key: 'profile_changes',  label: 'Profile Changes',  file: 'admin_profile_changes.html' },
    { key: 'all_users',        label: 'All Users',        file: 'admin_all_users.html' },
    { key: 'scanqr',           label: 'Scan QR',          file: 'admin_scanqr.html' },
    { key: 'documents',        label: 'Documents',        file: 'admin_documents.html' },
    { key: 'templates',        label: 'Templates',        file: 'admin_templates.html' },
    { key: 'ai_knowledge',     label: 'AI Knowledge',     file: 'admin_ai_knowledge.html' },
    { key: 'audit_log',        label: 'Audit Log',        file: 'admin_audit_log.html' }
];

export const pageKey = (path = location.pathname) =>
    (path.split('/').pop() || '').replace(/^admin_/, '').replace(/\.html$/, '');

// Admins created before this feature have no "permissions" map -> keep full access.
export function can(a, key) {
    if (!a || a.active === false) return false;
    if (a.role === 'superadmin') return true;
    if (a.role !== 'admin') return false;
    return !a.permissions || a.permissions[key] === true;
}

// Returns the admin's data if they may open THIS page, otherwise redirects and returns null.
export async function requireAccess(auth, db, user, loginUrl) {
    let a = null;
    try { const s = await getDoc(doc(db, 'admins', user.uid)); a = s.exists() ? s.data() : null; }
    catch (e) { console.error('Admin lookup failed:', e); }

    const key = pageKey();
    const ok = key === 'manage_admins' ? (a?.role === 'superadmin' && a.active !== false) : can(a, key);
    if (ok) return a;

    const fallback = a && PAGES.find(p => can(a, p.key));
    if (fallback && fallback.key !== key) {
        alert('You do not have access to this page.');
        location.href = fallback.file;
    } else {
        alert(a?.active === false ? 'This account has been deactivated.' : 'Access denied. Admins only.');
        await signOut(auth);
        location.href = loginUrl;
    }
    return null;
}

// Hides sidebar links the admin can't use; adds "Admin Accounts" for super admins.
export function applySidebar(a) {
    const sb = document.getElementById('sidebar');
    if (!sb) return;

    sb.querySelectorAll('.sidebar-item[onclick]').forEach(el => {
        const m = /'([^']+\.html)'/.exec(el.getAttribute('onclick') || '');
        const p = m && PAGES.find(x => x.file === m[1]);
        if (p && !can(a, p.key)) el.remove();
    });

    if (a.role === 'superadmin' && !sb.querySelector('[data-super]')) {
        const anchor = sb.querySelector('#sign-out-btn')?.closest('.sidebar-section')?.previousElementSibling;
        const active = pageKey() === 'manage_admins' ? ' active' : '';
        const wrap = document.createElement('div');
        wrap.innerHTML = `<div class="sidebar-divider"></div>
          <div class="sidebar-section"><div class="sidebar-section-label">Super Admin</div>
            <div class="sidebar-item${active}" data-super onclick="window.location.href='admin_manage_admins.html'">
              <svg viewBox="0 0 24 24" fill="none" stroke-width="2"><path d="M12 2l8 4v6c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z"/><path d="M9 12l2 2 4-4"/></svg>
              <span>Admin Accounts</span></div></div>`;
        [...wrap.children].forEach(c => sb.insertBefore(c, anchor || null));
    }

    // drop sections that ended up empty (and the divider above them)
    sb.querySelectorAll('.sidebar-section').forEach(s => {
        if (s.querySelector('.sidebar-item')) return;
        const prev = s.previousElementSibling;
        if (prev?.classList.contains('sidebar-divider')) prev.remove();
        s.remove();
    });
    if (sb.firstElementChild?.classList.contains('sidebar-divider')) sb.firstElementChild.remove();

    // Reveal the sidebar only after unauthorized items are removed, so it never flashes fully visible
    sb.style.visibility = 'visible';
}