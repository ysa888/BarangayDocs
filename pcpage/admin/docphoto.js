// =============================================
// docphoto.js
// Helpers for changing the resident photo on ONE document (docedit.js):
//   fileToPhotoBlob(file)   → resized JPEG blob from an uploaded picture
//   openCamera()            → small camera box; resolves a JPEG blob (or null if cancelled)
//   uploadPhoto(blob, id)   → Cloudinary (same account / unsigned preset as templates.js) → https URL
// The resident's profile is never touched; the URL is saved in requests/{id}.docOverrides.photoUrl
// =============================================

const CLOUDINARY = { cloudName: 'ddizbxtdd', uploadPreset: 'barangaydocs_preset' };
const MAX_SIDE = 800;          // longest side in px — plenty for a 1x1 / 2x2 photo, keeps the file small
const JPEG_QUALITY = 0.88;
const MAX_FILE_MB = 15;

function canvasToBlob(canvas) {
    return new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('Could not process the picture.')), 'image/jpeg', JPEG_QUALITY));
}

function drawScaled(source, w, h) {
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k));
    c.height = Math.max(1, Math.round(h * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);   // PNG transparency → white
    ctx.drawImage(source, 0, 0, c.width, c.height);
    return c;
}

/** Picture file → resized JPEG blob (respects phone-camera rotation). */
export async function fileToPhotoBlob(file) {
    if (!file || !/^image\//i.test(file.type || '')) throw new Error('Please choose an image file (JPG or PNG).');
    if (file.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`That picture is too large (max ${MAX_FILE_MB} MB).`);
    let bmp;
    try {
        bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch (_) {
        bmp = await new Promise((res, rej) => {                       // older browsers
            const url = URL.createObjectURL(file), img = new Image();
            img.onload = () => { URL.revokeObjectURL(url); res(img); };
            img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('That file could not be read as a picture.')); };
            img.src = url;
        });
    }
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight;
    return canvasToBlob(drawScaled(bmp, w, h));
}

/** Camera box. Resolves a JPEG blob, or null when the admin cancels. Rejects with a readable message if the camera can't start. */
export function openCamera() {
    return new Promise((resolve, reject) => {
        if (!navigator.mediaDevices?.getUserMedia) {
            reject(new Error('Camera is not available here. Use Upload instead (the camera needs https or localhost).'));
            return;
        }
        const ov = document.createElement('div');
        ov.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(10,20,40,.7);display:flex;align-items:center;justify-content:center;padding:16px;font-family:Nunito,sans-serif;';
        ov.innerHTML = `
            <div style="background:#fff;border-radius:14px;padding:16px;width:min(440px,100%);box-shadow:0 10px 40px rgba(0,0,0,.4);">
                <div style="font-weight:800;color:#1B3A6B;margin-bottom:10px;">Take a photo</div>
                <div style="position:relative;background:#000;border-radius:10px;overflow:hidden;aspect-ratio:4/3;">
                    <video id="dpc-video" autoplay playsinline muted style="width:100%;height:100%;object-fit:cover;transform:scaleX(-1);display:block;"></video>
                    <img id="dpc-shot" alt="" style="display:none;position:absolute;inset:0;width:100%;height:100%;object-fit:cover;">
                </div>
                <div id="dpc-msg" style="font-size:12px;font-weight:700;color:#DC3545;min-height:16px;margin-top:8px;"></div>
                <div style="display:flex;gap:8px;margin-top:6px;">
                    <button type="button" id="dpc-cancel" style="${btn('#fff', '#5A6A85', '#D0DCF0')}">Cancel</button>
                    <span style="flex:1"></span>
                    <button type="button" id="dpc-retake" style="${btn('#fff', '#1B3A6B', '#D0DCF0')};display:none;">Retake</button>
                    <button type="button" id="dpc-capture" style="${btn('#1B3A6B', '#fff', '#1B3A6B')}">📷 Capture</button>
                    <button type="button" id="dpc-use" style="${btn('#28A745', '#fff', '#28A745')};display:none;">Use photo</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        const $ = (id) => ov.querySelector('#' + id);
        const video = $('dpc-video'), shot = $('dpc-shot');
        let stream = null, blob = null, shotUrl = '';

        const close = (result) => {
            if (stream) stream.getTracks().forEach(t => t.stop());
            if (shotUrl) URL.revokeObjectURL(shotUrl);
            ov.remove();
            resolve(result);
        };
        const setMode = (captured) => {
            video.style.display = captured ? 'none' : '';
            shot.style.display = captured ? '' : 'none';
            $('dpc-capture').style.display = captured ? 'none' : '';
            $('dpc-retake').style.display = captured ? '' : 'none';
            $('dpc-use').style.display = captured ? '' : 'none';
        };

        $('dpc-cancel').onclick = () => close(null);
        ov.addEventListener('pointerdown', (e) => { if (e.target === ov) close(null); });
        $('dpc-capture').onclick = async () => {
            if (!video.videoWidth) return;
            try {
                blob = await canvasToBlob(drawScaled(video, video.videoWidth, video.videoHeight));
                if (shotUrl) URL.revokeObjectURL(shotUrl);
                shotUrl = URL.createObjectURL(blob);
                shot.src = shotUrl;
                setMode(true);
            } catch (e) { $('dpc-msg').textContent = e.message || String(e); }
        };
        $('dpc-retake').onclick = () => { blob = null; setMode(false); };
        $('dpc-use').onclick = () => close(blob);

        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false })
            .then(s => { stream = s; video.srcObject = s; })
            .catch(err => {
                ov.remove();
                reject(new Error(err && err.name === 'NotAllowedError'
                    ? 'Camera permission was blocked. Allow camera access in the browser, or use Upload.'
                    : 'Could not start the camera. Use Upload instead.'));
            });
    });
}
function btn(bg, color, border) {
    return `height:38px;padding:0 14px;border-radius:9px;font:800 12px Nunito,sans-serif;cursor:pointer;background:${bg};color:${color};border:2px solid ${border}`;
}

/** Upload a photo blob to Cloudinary; returns the permanent https URL. */
export async function uploadPhoto(blob, requestId) {
    const fd = new FormData();
    fd.append('file', blob, 'document-photo.jpg');
    fd.append('upload_preset', CLOUDINARY.uploadPreset);
    fd.append('folder', `barangay-doc-photos/${requestId || 'misc'}`);
    let res;
    try {
        res = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(CLOUDINARY.cloudName)}/image/upload`, { method: 'POST', body: fd });
    } catch (err) {
        throw new Error('Could not reach the image host. Check your internet connection.');
    }
    let data = null;
    try { data = await res.json(); } catch (_) { /* ignore */ }
    if (!res.ok || !data?.secure_url) {
        throw new Error('Photo upload failed: ' + (data?.error?.message || res.statusText || res.status));
    }
    return data.secure_url;
}