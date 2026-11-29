// =============================================
// facecheck.js — "exactly one face" check (MediaPipe Face Detector)
// Used by: request.js, bdapp.js (home pop-up), bdlogsign.js (registration)
// It only finds faces. It does not tell WHOSE face it is - staff still compare photos.
// =============================================
const FC_LIB   = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const FC_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';
const FC_TIMEOUT_MS = 20000;   // weak mobile data should not block the resident

export const FACE_CHECK_MESSAGES = {
    none:     'No face found. Face the camera in good light, then try again.',
    multiple: 'More than one face found. Only you should be in the photo.'
};

let detectorPromise = null;

function loadDetector() {
    if (!detectorPromise) {
        detectorPromise = (async () => {
            const { FaceDetector, FilesetResolver } = await import(`${FC_LIB}/vision_bundle.mjs`);
            const files = await FilesetResolver.forVisionTasks(`${FC_LIB}/wasm`);
            return FaceDetector.createFromOptions(files, {
                baseOptions: { modelAssetPath: FC_MODEL },
                runningMode: 'IMAGE'
            });
        })();
        detectorPromise.catch(() => { detectorPromise = null; });   // allow another try later
    }
    return detectorPromise;
}

/** Start downloading early (when the camera opens) so the check is quicker */
export function preloadFaceCheck() {
    loadDetector().catch((err) => console.warn('Face check could not load:', err));
}

function loadImage(blob) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload  = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read the image')); };
        img.src = url;
    });
}

/**
 * 'passed'   exactly one face
 * 'none'     no face        (reject the photo)
 * 'multiple' two or more    (reject the photo)
 * 'skipped'  the check could not run (allowed; staff see a warning)
 */
export async function checkFace(blob) {
    let timer;
    try {
        const run = (async () => {
            const detector = await loadDetector();
            const img = await loadImage(blob);
            const count = detector.detect(img).detections.length;
            return count === 1 ? 'passed' : count === 0 ? 'none' : 'multiple';
        })();
        const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('skipped'), FC_TIMEOUT_MS); });
        return await Promise.race([run, timeout]);
    } catch (err) {
        console.warn('Face check skipped:', err);
        return 'skipped';
    } finally {
        clearTimeout(timer);
    }
}