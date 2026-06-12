/**
 * app.js - Frontend application logic for SariScan
 * Enhanced: better camera scanner, canvas frame capture, product image support.
 */

// ─── Application State ────────────────────────────────────────────────────────
const state = {
    currentView: 'scanner-view',
    inventory: { products: [], total: 0, page: 1, limit: 10, search: '' },
    scanner: {
        isCameraOn: false,
        html5QrCode: null,
        lastScannedBarcode: '',
        capturedImageDataUrl: null,
        isProcessing: false        // shared lock – prevents double decode
    }
};

// ─── Barcode Highlight Canvas ────────────────────────────────────────────────────────
/**
 * Draws a white outlined polygon around the detected barcode on the
 * canvas overlay (#barcode-canvas), using the cornerPoints returned
 * by BarcodeDetector. Gives the "inner white box" effect from the reference image.
 */
function drawBarcodeHighlight(cornerPoints, videoEl) {
    const canvas = document.getElementById('barcode-canvas');
    if (!canvas || !cornerPoints || !cornerPoints.length) return;

    // Match canvas logical size to its CSS-rendered size
    const rect = canvas.getBoundingClientRect();
    canvas.width  = rect.width;
    canvas.height = rect.height;

    const scaleX = rect.width  / (videoEl.videoWidth  || 1);
    const scaleY = rect.height / (videoEl.videoHeight || 1);

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // --- Outer glow ---
    ctx.save();
    ctx.strokeStyle = 'rgba(16,185,129,0.55)';
    ctx.lineWidth   = 8;
    ctx.shadowColor = '#10b981';
    ctx.shadowBlur  = 18;
    ctx.beginPath();
    ctx.moveTo(cornerPoints[0].x * scaleX, cornerPoints[0].y * scaleY);
    for (let i = 1; i < cornerPoints.length; i++)
        ctx.lineTo(cornerPoints[i].x * scaleX, cornerPoints[i].y * scaleY);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // --- Inner sharp white outline ---
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth   = 2.5;
    ctx.beginPath();
    ctx.moveTo(cornerPoints[0].x * scaleX, cornerPoints[0].y * scaleY);
    for (let i = 1; i < cornerPoints.length; i++)
        ctx.lineTo(cornerPoints[i].x * scaleX, cornerPoints[i].y * scaleY);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();

    // Clear highlight after 550 ms
    setTimeout(() => {
        const c2 = document.getElementById('barcode-canvas');
        if (c2) c2.getContext('2d').clearRect(0, 0, c2.width, c2.height);
    }, 550);
}

// ─── Offscreen processing canvas (reused to avoid allocation per frame) ─────────────
// We draw the video into this canvas with CSS filters to boost contrast,
// then run detect() on the processed bitmap – this helps with dim/curved labels.
const _procCanvas = document.createElement('canvas');
const _procCtx    = _procCanvas.getContext('2d');

function _buildProcessedBitmap(video, filter) {
    _procCanvas.width  = video.videoWidth;
    _procCanvas.height = video.videoHeight;
    _procCtx.filter = filter;
    _procCtx.drawImage(video, 0, 0);
    _procCtx.filter = 'none';
    return _procCanvas;
}

// ─── Native BarcodeDetector Fast Path ─────────────────────────────────────────────────────────
const nativeDetect = (() => {
    let detector   = null;
    let rafId      = null;
    let cooldownMs = 0;
    let supported  = false;
    let _frameSkip = 0;   // only process every 2nd rAF to reduce CPU load when using multi-pass

    const FORMATS = [
        'ean_13', 'ean_8', 'qr_code', 'code_128', 'code_39', 'code_93',
        'upc_a',  'upc_e',  'itf',    'data_matrix', 'aztec', 'pdf417', 'codabar'
    ];

    async function _init() {
        if (!('BarcodeDetector' in window)) return false;
        try {
            const avail = await BarcodeDetector.getSupportedFormats();
            const use   = FORMATS.filter(f => avail.includes(f));
            if (!use.length) return false;
            detector  = new BarcodeDetector({ formats: use });
            supported = true;

            const pill = document.getElementById('scan-status-pill');
            if (pill) {
                const badge = document.createElement('span');
                badge.style.cssText = 'font-size:.68rem;background:rgba(16,185,129,.22);'
                    + 'color:#10b981;border-radius:4px;padding:1px 5px;margin-left:2px;';
                badge.textContent = '⚡ Native';
                badge.id = 'native-badge';
                pill.appendChild(badge);
            }
            return true;
        } catch { return false; }
    }

    /**
     * Multi-pass detection strategy:
     *  Pass 1 – raw video (fastest, works in good light)
     *  Pass 2 – high-contrast grayscale (dim products, curved labels)
     *  Pass 3 – boosted brightness + sharpening (faded or foil barcodes)
     * All three run in parallel (Promise.any) – the first hit wins.
     */
    async function _detectMultiPass(video) {
        const raw       = detector.detect(video);
        const hi        = detector.detect(_buildProcessedBitmap(video, 'contrast(2.2) grayscale(1)'));
        const bright    = detector.detect(_buildProcessedBitmap(video, 'contrast(1.8) brightness(1.3) grayscale(1)'));

        // Settle all three; return the first non-empty result
        const [r1, r2, r3] = await Promise.all([raw, hi, bright]);
        return r1.length ? r1 : r2.length ? r2 : r3.length ? r3 : [];
    }

    async function _loop() {
        if (!state.scanner.isCameraOn) return;

        // Run multi-pass every other frame to balance CPU vs. speed
        _frameSkip = (_frameSkip + 1) % 2;
        if (_frameSkip === 0 && !state.scanner.isProcessing && Date.now() > cooldownMs) {
            const video = document.querySelector('#reader video');
            if (video && video.videoWidth && video.readyState >= 2) {
                try {
                    const results = await _detectMultiPass(video);
                    if (results.length > 0) {
                        const hit = results[0];
                        // Draw live outline using the barcode's exact corner points
                        drawBarcodeHighlight(hit.cornerPoints, video);
                        cooldownMs = Date.now() + 750;
                        _onDetected(hit.rawValue);
                    }
                } catch { /* ignore per-frame errors */ }
            }
        }

        rafId = requestAnimationFrame(_loop);
    }

    function _onDetected(code) {
        if (state.scanner.isProcessing) return;
        state.scanner.isProcessing = true;

        // Pause the html5-qrcode decoder so it doesn’t also fire
        try { state.scanner.html5QrCode?.pause(true); } catch(_) {}

        scanOverlay.flashDetected();
        const snapshot = captureVideoFrame(0.82);
        state.scanner.capturedImageDataUrl = snapshot;

        lookupBarcode(code, snapshot).finally(() => {
            setTimeout(() => {
                state.scanner.isProcessing = false;
                if (state.scanner.isCameraOn) {
                    try { state.scanner.html5QrCode?.resume(); } catch(_) {}
                }
            }, 700);
        });
    }

    return {
        async start() {
            if (!supported) supported = await _init();
            if (!supported) return;
            cooldownMs = 0;
            _frameSkip = 0;
            rafId = requestAnimationFrame(_loop);
        },
        stop() {
            if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
            document.getElementById('native-badge')?.remove();
            // Clear canvas overlay
            const c = document.getElementById('barcode-canvas');
            if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height);
        },
        get isSupported() { return supported; }
    };
})();

// ─── Scan Overlay Manager ─────────────────────────────────────────────────────
const scanOverlay = {
    _tipInterval: null,
    _statusTimeout: null,

    // Rotating tips shown at the bottom of the scanner while active
    tips: [
        '📦 Align the barcode to the centre of the green box',
        '🔦 Ensure there is enough light on the barcode',
        '🤚 Hold still — keep the barcode steady',
        '📏 Move the camera 10–20 cm from the barcode',
        '↔️  Tilt the phone slightly if the scan stalls',
        '🔍 EAN-13, QR Code, Code-128 are all supported',
        '📷 Camera will auto-focus — wait a moment',
        '🌀 Avoid glare or direct sunlight on the barcode',
    ],
    _tipIdx: 0,

    show() {
        const overlay = document.getElementById('scan-overlay');
        const tipBar  = document.getElementById('scan-tip-bar');
        if (overlay) overlay.style.display = 'flex';
        if (tipBar)  tipBar.style.display  = 'flex';
        this.setStatus('scanning', 'Scanning — hold still');
        this._startTips();
    },

    hide() {
        const overlay = document.getElementById('scan-overlay');
        const tipBar  = document.getElementById('scan-tip-bar');
        if (overlay) overlay.style.display = 'none';
        if (tipBar)  tipBar.style.display  = 'none';
        this._stopTips();
    },

    /**
     * Update the status pill.
     * @param {'scanning'|'found'|'notfound'|'error'} type
     * @param {string} text
     */
    setStatus(type, text) {
        const pill = document.getElementById('scan-status-pill');
        const txt  = document.getElementById('scan-status-text');
        const dot  = document.getElementById('scan-status-dot');
        if (!pill || !txt) return;

        pill.classList.remove('status-found', 'status-notfound');
        if (type === 'found')    pill.classList.add('status-found');
        if (type === 'notfound') pill.classList.add('status-notfound');

        if (dot) {
            dot.style.background  = type === 'notfound' ? '#f43f5e'
                                  : type === 'error'    ? '#f59e0b'
                                  : '#10b981';
            dot.style.boxShadow   = `0 0 6px ${dot.style.background}`;
        }
        txt.textContent = text;

        // Auto-revert to scanning state after 3 s
        clearTimeout(this._statusTimeout);
        if (type !== 'scanning') {
            this._statusTimeout = setTimeout(() => {
                this.setStatus('scanning', 'Scanning — hold still');
            }, 3000);
        }
    },

    /** Flash the corner brackets and freeze the laser when a barcode is detected */
    flashDetected() {
        const box = document.getElementById('scan-box');
        if (!box) return;
        box.classList.add('detected');
        setTimeout(() => box.classList.remove('detected'), 500);
    },

    _startTips() {
        this._stopTips();
        this._tipIdx = 0;
        this._showTip();
        this._tipInterval = setInterval(() => this._rotateTip(), 3800);
    },

    _stopTips() {
        clearInterval(this._tipInterval);
        this._tipInterval = null;
    },

    _showTip() {
        const el = document.getElementById('scan-tip-text');
        if (!el) return;
        el.style.opacity = '0';
        setTimeout(() => {
            el.textContent  = this.tips[this._tipIdx % this.tips.length];
            el.style.opacity = '1';
        }, 180);
    },

    _rotateTip() {
        this._tipIdx = (this._tipIdx + 1) % this.tips.length;
        this._showTip();
    }
};

// ─── Audio Synthesizer ────────────────────────────────────────────────────────
let audioCtx = null;
function getAudioContext() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
}

function playBeep(type) {
    try {
        const ctx = getAudioContext();
        if (!ctx) return;
        const osc  = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        const now = ctx.currentTime;

        if (type === 'success') {
            osc.type = 'sine';
            osc.frequency.setValueAtTime(1000, now);
            gain.gain.setValueAtTime(0.22, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
            osc.start(now); osc.stop(now + 0.09);
            // Second harmonic for a richer chime
            const osc2 = ctx.createOscillator();
            const gain2 = ctx.createGain();
            osc2.connect(gain2); gain2.connect(ctx.destination);
            osc2.type = 'sine';
            osc2.frequency.setValueAtTime(1500, now + 0.07);
            gain2.gain.setValueAtTime(0, now);
            gain2.gain.setValueAtTime(0.15, now + 0.07);
            gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
            osc2.start(now + 0.07); osc2.stop(now + 0.18);
        } else if (type === 'not_found') {
            osc.type = 'triangle';
            osc.frequency.setValueAtTime(380, now);
            gain.gain.setValueAtTime(0.15, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
            osc.start(now); osc.stop(now + 0.12);
            const osc2 = ctx.createOscillator();
            const gain2 = ctx.createGain();
            osc2.connect(gain2); gain2.connect(ctx.destination);
            osc2.type = 'triangle';
            osc2.frequency.setValueAtTime(250, now + 0.16);
            gain2.gain.setValueAtTime(0, now);
            gain2.gain.setValueAtTime(0.14, now + 0.16);
            gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.33);
            osc2.start(now + 0.16); osc2.stop(now + 0.33);
        } else if (type === 'error') {
            osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(140, now);
            gain.gain.setValueAtTime(0.2, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
            osc.start(now); osc.stop(now + 0.25);
        }
    } catch (e) { console.warn('Audio error:', e); }
}

// ─── Toast Notifications ──────────────────────────────────────────────────────
function showToast(title, message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    const icons = {
        success: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-emerald)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`,
        error:   `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-rose)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>`,
        warning: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-amber)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>`,
        info:    `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--accent-blue)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>`
    };
    toast.innerHTML = `
        <div style="display:flex;gap:.75rem;align-items:flex-start">
            ${icons[type] || icons.info}
            <div class="toast-content">
                <div class="toast-title">${title}</div>
                <div class="toast-msg">${message}</div>
            </div>
        </div>
        <button class="toast-close">&times;</button>`;
    container.appendChild(toast);
    toast.querySelector('.toast-close').addEventListener('click', () => dismissToast(toast));
    setTimeout(() => dismissToast(toast), 5000);
}
function dismissToast(toast) {
    toast.style.transform = 'translateX(110px)';
    toast.style.opacity = '0';
    setTimeout(() => toast.remove(), 220);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
const formatPeso = price => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(price);

// ─── Canvas Frame Capture ─────────────────────────────────────────────────────
/**
 * Grabs the current frame from the live <video> element inside the #reader container.
 * Returns a base64 PNG data URI, or null if no video stream is active.
 */
function captureVideoFrame(quality = 0.88) {
    try {
        const video = document.querySelector('#reader video');
        if (!video || !video.videoWidth) return null;

        const canvas = document.createElement('canvas');
        // Use natural video resolution for best quality
        canvas.width  = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');

        // Draw with a slight green border flash to indicate successful capture
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // Overlay a subtle green "captured" tint at the center scan region
        const boxW = Math.floor(canvas.width * 0.75);
        const boxH = Math.max(80, Math.floor(boxW * 0.45));
        const bx   = (canvas.width  - boxW) / 2;
        const by   = (canvas.height - boxH) / 2;
        ctx.strokeStyle = 'rgba(16,185,129,0.9)';
        ctx.lineWidth   = 4;
        ctx.strokeRect(bx, by, boxW, boxH);

        return canvas.toDataURL('image/jpeg', quality);
    } catch (e) {
        console.warn('Frame capture error:', e);
        return null;
    }
}

// ─── DOM Ready ────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    switchView(state.currentView);

    // Navigation tabs
    document.querySelectorAll('.nav-btn').forEach(btn =>
        btn.addEventListener('click', () => switchView(btn.getAttribute('data-view')))
    );

    // USB scanner autofocus (hidden field)
    setInterval(() => {
        const active = document.activeElement;
        const isTyping = active && ['INPUT','TEXTAREA','SELECT'].includes(active.tagName);
        if (!isTyping && state.currentView === 'scanner-view') {
            document.getElementById('usb-scanner-input')?.focus();
        }
    }, 400);

    // USB scanner form
    document.getElementById('usb-scanner-form').addEventListener('submit', e => {
        e.preventDefault();
        const field = document.getElementById('usb-scanner-input');
        const barcode = field.value.trim();
        if (barcode) { lookupBarcode(barcode); field.value = ''; }
    });

    // Manual input form
    document.getElementById('manual-scan-form').addEventListener('submit', e => {
        e.preventDefault();
        const inp = document.getElementById('manual-scan-input');
        const barcode = inp.value.trim();
        if (barcode) { lookupBarcode(barcode); inp.value = ''; }
    });

    // Camera toggle
    document.getElementById('camera-toggle-btn').addEventListener('click', toggleCamera);

    // Quick registration form
    document.getElementById('quick-reg-form').addEventListener('submit', async e => {
        e.preventDefault();
        const barcode = document.getElementById('quick-reg-barcode').value.trim();
        const name    = document.getElementById('quick-reg-name').value.trim();
        const price   = parseFloat(document.getElementById('quick-reg-price').value);
        if (!barcode || !name || isNaN(price)) {
            showToast('Validation Error', 'Please fill in all fields.', 'error');
            playBeep('error'); return;
        }
        const image = state.scanner.capturedImageDataUrl;
        const result = await saveProduct(barcode, name, price, image);
        if (result) showProductDetails(result);
    });

    // Add product modal
    document.getElementById('add-product-form').addEventListener('submit', async e => {
        e.preventDefault();
        const barcode = document.getElementById('add-barcode').value.trim();
        const name    = document.getElementById('add-name').value.trim();
        const price   = parseFloat(document.getElementById('add-price').value);
        if (!barcode || !name || isNaN(price)) {
            showToast('Validation Error', 'All fields are required.', 'error'); return;
        }
        const result = await saveProduct(barcode, name, price, null);
        if (result) {
            closeModal('add-product-modal');
            document.getElementById('add-product-form').reset();
            fetchInventory(state.inventory.search, state.inventory.page);
        }
    });

    // Edit product modal
    document.getElementById('edit-product-form').addEventListener('submit', async e => {
        e.preventDefault();
        const barcode = document.getElementById('edit-barcode').value.trim();
        const name    = document.getElementById('edit-name').value.trim();
        const price   = parseFloat(document.getElementById('edit-price').value);
        if (!barcode || !name || isNaN(price)) {
            showToast('Validation Error', 'All fields are required.', 'error'); return;
        }
        // Allow user to optionally attach a new photo from file input
        const fileInput = document.getElementById('edit-photo-input');
        let newImage = null;
        if (fileInput && fileInput.files && fileInput.files[0]) {
            newImage = await readFileAsDataURL(fileInput.files[0]);
        }
        const result = await saveProduct(barcode, name, price, newImage);
        if (result) {
            closeModal('edit-product-modal');
            const resultCard = document.getElementById('display-result');
            if (resultCard && resultCard.style.display !== 'none' && state.scanner.lastScannedBarcode === barcode) {
                showProductDetails(result);
            }
            fetchInventory(state.inventory.search, state.inventory.page);
        }
    });

    // Delete confirm
    document.getElementById('confirm-delete-btn').addEventListener('click', async () => {
        const btn     = document.getElementById('confirm-delete-btn');
        const id      = btn.getAttribute('data-id');
        const barcode = btn.getAttribute('data-barcode');
        if (id) {
            const ok = await deleteProduct(id);
            if (ok) {
                closeModal('delete-confirm-modal');
                if (state.scanner.lastScannedBarcode === barcode) resetScannerCard();
                fetchInventory(state.inventory.search, state.inventory.page);
            }
        }
    });

    // Modal close hooks
    document.querySelectorAll('.modal-overlay').forEach(overlay =>
        overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(overlay.id); })
    );
    document.querySelectorAll('.modal-close, .btn-close-modal').forEach(btn =>
        btn.addEventListener('click', () => closeModal(btn.closest('.modal-overlay')?.id))
    );

    // Inventory search debounce
    let searchTimeout;
    document.getElementById('inventory-search').addEventListener('input', e => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => {
            state.inventory.search = e.target.value.trim();
            state.inventory.page   = 1;
            fetchInventory(state.inventory.search, 1);
        }, 280);
    });

    document.addEventListener('click', () => getAudioContext(), { once: true });
});

// ─── View Switcher ────────────────────────────────────────────────────────────
function switchView(viewId) {
    state.currentView = viewId;
    document.querySelectorAll('.nav-btn').forEach(btn =>
        btn.classList.toggle('active', btn.getAttribute('data-view') === viewId)
    );
    document.querySelectorAll('.view-section').forEach(s => s.classList.remove('active'));
    document.getElementById(viewId)?.classList.add('active');

    if (viewId === 'scanner-view') {
        document.getElementById('usb-scanner-input')?.focus();
    } else if (viewId === 'inventory-view') {
        if (state.scanner.isCameraOn) toggleCamera();
        fetchInventory(state.inventory.search, state.inventory.page);
    }
}

// ─── Camera (Enhanced) ────────────────────────────────────────────────────────
async function toggleCamera() {
    const viewport = document.getElementById('scanner-viewport');
    const prompt   = document.getElementById('scan-prompt');
    const reader   = document.getElementById('reader');
    const btn      = document.getElementById('camera-toggle-btn');
    getAudioContext();

    const CAM_SVG  = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path><circle cx="12" cy="13" r="4"></circle></svg>`;
    const STOP_SVG = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>`;

    if (state.scanner.isCameraOn) {
        // ── Stop ──
        try { await state.scanner.html5QrCode?.stop(); } catch (_) {}
        nativeDetect.stop();
        state.scanner.isCameraOn    = false;
        state.scanner.isProcessing  = false;
        viewport.classList.remove('scanning');
        reader.style.display  = 'none';
        prompt.style.display  = 'flex';
        btn.innerHTML = `${CAM_SVG} Start Camera Scanner`;
        scanOverlay.hide();
        return;
    }

    // ── Start ──
    if (!state.scanner.html5QrCode) {
        state.scanner.html5QrCode = new Html5Qrcode('reader', {
            experimentalFeatures: { useBarCodeDetectorIfSupported: true }
        });
    }

    prompt.style.display = 'none';
    reader.style.display = 'block';
    viewport.classList.add('scanning');
    btn.innerHTML = `${STOP_SVG} Stop Camera Scanner`;
    state.scanner.isCameraOn   = true;
    state.scanner.isProcessing = false;

    // Show overlay
    scanOverlay.setStatus('scanning', 'Initializing camera…');
    scanOverlay.show();

    // Start native BarcodeDetector in parallel (will no-op on unsupported browsers)
    nativeDetect.start();

    // ── Enhanced formats: every 1D/2D barcode the library supports ──
    const formats = [
        Html5QrcodeSupportedFormats.QR_CODE,
        Html5QrcodeSupportedFormats.DATA_MATRIX,
        Html5QrcodeSupportedFormats.PDF_417,
        Html5QrcodeSupportedFormats.AZTEC,
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E,
        Html5QrcodeSupportedFormats.CODE_39,
        Html5QrcodeSupportedFormats.CODE_93,
        Html5QrcodeSupportedFormats.CODE_128,
        Html5QrcodeSupportedFormats.ITF,
        Html5QrcodeSupportedFormats.CODABAR,
    ];

    try {
        await state.scanner.html5QrCode.start(
            { facingMode: 'environment' },
            {
                fps: 30,                        // 30 FPS = decode attempt every ~33 ms
                qrbox: (w, h) => {
                    // Tight box = fewer pixels decoded per frame = faster
                    const bw = Math.floor(Math.min(w, h) * 0.75);
                    return { width: bw, height: Math.max(80, Math.floor(bw * 0.40)) };
                },
                aspectRatio: 1.7778,
                formatsToSupport: formats,
                rememberLastUsedCamera: true,
                showTorchButtonIfSupported: true,
                videoConstraints: {
                    facingMode: { ideal: 'environment' },
                    width:  { ideal: 1280 },    // 720p: half the pixels of 1080p, 2× faster
                    height: { ideal: 720 }
                }
            },
            (decodedText) => {
                // Guard: skip if native detector already handled this frame
                if (state.scanner.isProcessing) return;
                state.scanner.isProcessing = true;

                // Pause immediately to prevent duplicate fires
                state.scanner.html5QrCode.pause(true);

                // Flash the overlay reticle
                scanOverlay.flashDetected();

                // Capture frame AFTER decode (non-blocking)
                const snapshot = captureVideoFrame(0.82);
                state.scanner.capturedImageDataUrl = snapshot;

                lookupBarcode(decodedText, snapshot).finally(() => {
                    setTimeout(() => {
                        state.scanner.isProcessing = false;
                        if (state.scanner.isCameraOn && state.scanner.html5QrCode) {
                            try { state.scanner.html5QrCode.resume(); } catch (_) {}
                        }
                    }, 700);
                });
            },
            () => { /* suppress per-frame decode failures */ }
        );
    } catch (err) {
        showToast('Camera Error', 'Could not open camera. Check browser permissions.', 'error');
        console.error('Camera start failed:', err);
        state.scanner.isCameraOn = false;
        viewport.classList.remove('scanning');
        reader.style.display = 'none';
        prompt.style.display = 'flex';
        btn.innerHTML = `${CAM_SVG} Start Camera Scanner`;
        scanOverlay.hide();
    }
}

// ─── Barcode Lookup ───────────────────────────────────────────────────────────
async function lookupBarcode(barcode, capturedImage = null) {
    state.scanner.lastScannedBarcode   = barcode;
    if (capturedImage) state.scanner.capturedImageDataUrl = capturedImage;

    const card = document.getElementById('display-card-container');
    card.style.opacity = '0.55';

    try {
        const res  = await fetch(`api.php?action=lookup&barcode=${encodeURIComponent(barcode)}`);
        const data = await res.json();
        card.style.opacity = '1';

        if (!data.success) {
            playBeep('error');
            showToast('Lookup Failed', data.message || 'Server error.', 'error');
            return;
        }

        if (data.found) {
            playBeep('success');
            scanOverlay.setStatus('found', '✓ Product found!');
            if (!data.product.image && capturedImage) data.product.image = capturedImage;
            showProductDetails(data.product);
        } else {
            playBeep('not_found');
            scanOverlay.setStatus('notfound', '✗ Not registered — please add it');
            showRegistrationForm(barcode, capturedImage);
        }
    } catch (err) {
        card.style.opacity = '1';
        playBeep('error');
        showToast('Network Error', 'Could not reach API. Is XAMPP running?', 'error');
        console.error('Lookup error:', err);
    }
}

// ─── Show Product Details Card ────────────────────────────────────────────────
function showProductDetails(product) {
    document.getElementById('display-empty').style.display    = 'none';
    document.getElementById('display-register').style.display = 'none';

    const card = document.getElementById('display-result');
    card.style.display = 'flex';

    document.getElementById('result-barcode-text').textContent = product.barcode;
    document.getElementById('result-name').textContent         = product.name;
    document.getElementById('result-price').textContent        = formatPeso(product.price);

    // ── Product image ──
    const imgWrap = document.getElementById('result-image-wrap');
    if (product.image) {
        imgWrap.innerHTML = `<img src="${product.image}" alt="Product photo" id="result-product-img">`;
        imgWrap.style.display = 'block';
    } else {
        imgWrap.innerHTML = '';
        imgWrap.style.display = 'none';
    }

    document.getElementById('result-btn-edit').onclick   = () => openEditModal(product);
    document.getElementById('result-btn-delete').onclick = () => openDeleteModal(product.id, product.barcode, product.name);
}

// ─── Show Registration Form ───────────────────────────────────────────────────
function showRegistrationForm(barcode, capturedImage = null) {
    document.getElementById('display-empty').style.display  = 'none';
    document.getElementById('display-result').style.display = 'none';

    document.getElementById('display-register').style.display = 'flex';
    document.getElementById('quick-reg-barcode').value         = barcode;
    document.getElementById('quick-reg-barcode-display').textContent = barcode;
    document.getElementById('quick-reg-name').value  = '';
    document.getElementById('quick-reg-price').value = '';

    // Show the captured snapshot if we have one
    const imgPreview = document.getElementById('quick-reg-image-preview');
    if (capturedImage && imgPreview) {
        imgPreview.src = capturedImage;
        imgPreview.style.display = 'block';
        document.getElementById('quick-reg-image-label').style.display = 'block';
    } else if (imgPreview) {
        imgPreview.style.display = 'none';
        document.getElementById('quick-reg-image-label').style.display = 'none';
    }

    setTimeout(() => document.getElementById('quick-reg-name').focus(), 120);
}

function resetScannerCard() {
    document.getElementById('display-result').style.display   = 'none';
    document.getElementById('display-register').style.display = 'none';
    document.getElementById('display-empty').style.display    = 'flex';
    state.scanner.lastScannedBarcode   = '';
    state.scanner.capturedImageDataUrl = null;
}

// ─── Save Product (Insert / Update) ──────────────────────────────────────────
async function saveProduct(barcode, name, price, image = null) {
    try {
        const res = await fetch('api.php?action=save', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ barcode, name, price, image })
        });
        const data = await res.json();
        if (data.success) {
            playBeep('success');
            showToast('Saved', data.message, 'success');
            return data.product;      // return the full product object
        } else {
            playBeep('error');
            showToast('Save Failed', data.message || 'Could not save.', 'error');
            return null;
        }
    } catch (err) {
        playBeep('error');
        showToast('Network Error', 'Could not reach API server.', 'error');
        console.error('Save error:', err);
        return null;
    }
}

// ─── Delete Product ───────────────────────────────────────────────────────────
async function deleteProduct(productId) {
    try {
        const res  = await fetch('api.php?action=delete', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ product_id: productId })
        });
        const data = await res.json();
        if (data.success) { showToast('Deleted', data.message, 'success'); return true; }
        showToast('Delete Failed', data.message, 'error'); return false;
    } catch (err) {
        showToast('Network Error', 'Could not reach API.', 'error');
        console.error('Delete error:', err); return false;
    }
}

// ─── Fetch & Render Inventory ─────────────────────────────────────────────────
async function fetchInventory(search = '', page = 1) {
    try {
        const res  = await fetch(`api.php?action=list&search=${encodeURIComponent(search)}&page=${page}&limit=${state.inventory.limit}`);
        const data = await res.json();
        if (!data.success) { showToast('Fetch Error', 'Could not load inventory.', 'error'); return; }
        state.inventory.products = data.products;
        state.inventory.total    = data.total;
        state.inventory.page     = data.page;
        document.getElementById('stat-total-products').textContent = data.total;
        renderInventoryTable(data.products);
        renderPagination(data.total, data.page, data.limit);
    } catch (err) {
        showToast('Network Error', 'Could not fetch inventory.', 'error');
        console.error('Fetch inventory error:', err);
    }
}

function renderInventoryTable(products) {
    const tbody = document.getElementById('inventory-table-body');
    tbody.innerHTML = '';
    if (!products.length) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:var(--text-muted);padding:3rem 0">
            <div style="display:flex;flex-direction:column;align-items:center;gap:.5rem">
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity:.45"><rect x="2" y="2" width="20" height="8" rx="2"></rect><rect x="2" y="14" width="20" height="8" rx="2"></rect><line x1="6" y1="6" x2="6.01" y2="6"></line><line x1="6" y1="18" x2="6.01" y2="18"></line></svg>
                No products found
            </div></td></tr>`;
        return;
    }
    products.forEach(p => {
        const tr = document.createElement('tr');
        const imgBadge = p.has_image
            ? `<span class="img-badge" title="Has photo">📷</span>`
            : '';
        tr.innerHTML = `
            <td class="barcode-col">${p.barcode}</td>
            <td style="font-weight:500">${p.name} ${imgBadge}</td>
            <td class="price-col">${formatPeso(p.price)}</td>
            <td>
                <div class="actions-cell">
                    <button class="btn btn-secondary btn-sm btn-edit" title="Edit">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                        Edit
                    </button>
                    <button class="btn btn-danger btn-sm btn-delete" title="Delete">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                        Delete
                    </button>
                </div>
            </td>`;
        tr.querySelector('.btn-edit').onclick   = () => openEditModal(p);
        tr.querySelector('.btn-delete').onclick = () => openDeleteModal(p.id, p.barcode, p.name);
        tbody.appendChild(tr);
    });
}

function renderPagination(total, currentPage, limit) {
    const div = document.getElementById('inventory-pagination');
    div.innerHTML = '';
    const totalPages = Math.ceil(total / limit);
    if (totalPages <= 1) return;
    const start = (currentPage - 1) * limit + 1;
    const end   = Math.min(currentPage * limit, total);
    div.innerHTML = `
        <span>Showing ${start}–${end} of ${total}</span>
        <div class="pagination-controls">
            <button class="pagination-btn" id="pg-prev" ${currentPage === 1 ? 'disabled' : ''}>&larr; Prev</button>
            <span style="align-self:center;margin:0 .5rem;font-weight:500">Page ${currentPage} / ${totalPages}</span>
            <button class="pagination-btn" id="pg-next" ${currentPage === totalPages ? 'disabled' : ''}>Next &rarr;</button>
        </div>`;
    document.getElementById('pg-prev')?.addEventListener('click', () => { state.inventory.page--; fetchInventory(state.inventory.search, state.inventory.page); });
    document.getElementById('pg-next')?.addEventListener('click', () => { state.inventory.page++; fetchInventory(state.inventory.search, state.inventory.page); });
}

// ─── Modals ───────────────────────────────────────────────────────────────────
function openModal(id) {
    const m = document.getElementById(id);
    if (!m) return;
    m.classList.add('active');
    setTimeout(() => m.querySelector('input:not([readonly])')?.focus(), 150);
}
function closeModal(id) { document.getElementById(id)?.classList.remove('active'); }

function openAddModal() {
    document.getElementById('add-product-form').reset();
    openModal('add-product-modal');
}

function openEditModal(product) {
    document.getElementById('edit-barcode').value = product.barcode;
    document.getElementById('edit-name').value    = product.name;
    document.getElementById('edit-price').value   = product.price;
    // Show existing image thumbnail in edit modal if present
    const thumb = document.getElementById('edit-current-img');
    if (thumb) {
        if (product.image) { thumb.src = product.image; thumb.style.display = 'block'; }
        else                { thumb.style.display = 'none'; }
    }
    // Reset file input
    const fi = document.getElementById('edit-photo-input');
    if (fi) fi.value = '';
    openModal('edit-product-modal');
}

function openDeleteModal(id, barcode, name) {
    document.getElementById('delete-prod-details').textContent = `${name} (${barcode})`;
    const btn = document.getElementById('confirm-delete-btn');
    btn.setAttribute('data-id',      id);
    btn.setAttribute('data-barcode', barcode);
    openModal('delete-confirm-modal');
}

// ─── File → Data-URL helper ───────────────────────────────────────────────────
function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload  = e => resolve(e.target.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}
