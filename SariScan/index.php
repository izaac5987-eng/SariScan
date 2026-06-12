<?php
/**
 * index.php - Main entry point of the SariScan barcode scanning application.
 * Renders the single-page application structure.
 */
?>
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>SariScan - Barcode System</title>
    <link rel="stylesheet" href="style.css?v=<?php echo time(); ?>">
    <style>
        /* ── Inline additions for image features ── */
        #result-image-wrap {
            display: none;
            margin: .25rem 0;
            border-radius: var(--radius-md);
            overflow: hidden;
            border: 1px solid var(--card-border);
            max-height: 200px;
            background: var(--bg-darker);
        }
        #result-image-wrap img {
            width: 100%;
            max-height: 200px;
            object-fit: cover;
            display: block;
            border-radius: var(--radius-md);
        }
        #quick-reg-image-preview {
            display: none;
            width: 100%;
            max-height: 160px;
            object-fit: cover;
            border-radius: var(--radius-sm);
            border: 1px solid rgba(16,185,129,.3);
            margin-top: .25rem;
        }
        #quick-reg-image-label {
            display: none;
            font-size: .82rem;
            color: var(--accent-emerald);
            font-weight: 600;
            margin-bottom: .25rem;
        }
        #edit-current-img {
            display: none;
            width: 100%;
            max-height: 140px;
            object-fit: cover;
            border-radius: var(--radius-sm);
            border: 1px solid var(--card-border);
            margin-bottom: .5rem;
        }
        .img-badge { font-size: .8rem; margin-left: .3rem; }
        input[type="file"] {
            background: var(--bg-darker);
            border: 1px solid var(--card-border);
            border-radius: var(--radius-sm);
            color: var(--text-secondary);
            padding: .5rem .75rem;
            font-family: var(--font-sans);
            font-size: .85rem;
            width: 100%;
            cursor: pointer;
        }
        input[type="file"]:hover { border-color: var(--text-muted); }

        /* ─── Scanner Viewport & Overlay ─── */
        .scanner-viewport {
            position: relative;
            overflow: hidden;
            background: #000;
        }

        /* Full-cover overlay sits above the video */
        #scan-overlay {
            position: absolute;
            inset: 0;
            z-index: 10;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            pointer-events: none;
        }

        /* Dark vignette that darkens everything OUTSIDE the scan box */
        .scan-vignette {
            position: absolute;
            inset: 0;
            background:
                linear-gradient(to bottom,
                    rgba(0,0,0,.55) 0%,
                    transparent 28%,
                    transparent 72%,
                    rgba(0,0,0,.55) 100%),
                linear-gradient(to right,
                    rgba(0,0,0,.55) 0%,
                    transparent 18%,
                    transparent 82%,
                    rgba(0,0,0,.55) 100%);
        }

        /* The targeting rectangle – large so barcodes anywhere in frame are covered */
        .scan-box {
            position: relative;
            width: 88%;                  /* wider: covers most of the camera feed */
            max-width: 480px;
            aspect-ratio: 1.65;          /* wider rectangle ideal for EAN / Code-128 */
            box-sizing: border-box;
            z-index: 11;
        }

        /* Corner bracket shared styles */
        .corner {
            position: absolute;
            width: 24px;
            height: 24px;
            border-color: #10b981;
            border-style: solid;
            border-width: 0;
            transition: border-color .3s;
        }
        /* Each corner gets two borders (top+left, top+right, etc.) */
        .corner.tl { top: 0; left: 0;  border-top-width:3px; border-left-width:3px;  border-top-left-radius:4px; }
        .corner.tr { top: 0; right: 0; border-top-width:3px; border-right-width:3px; border-top-right-radius:4px; }
        .corner.bl { bottom: 0; left: 0;  border-bottom-width:3px; border-left-width:3px;  border-bottom-left-radius:4px; }
        .corner.br { bottom: 0; right: 0; border-bottom-width:3px; border-right-width:3px; border-bottom-right-radius:4px; }

        /* Breathing pulse on the corners */
        @keyframes cornerPulse {
            0%, 100% { opacity: 1;   transform: scale(1); }
            50%       { opacity: .55; transform: scale(0.93); }
        }
        .corner { animation: cornerPulse 2s ease-in-out infinite; }
        .corner.tr { animation-delay: .15s; }
        .corner.bl { animation-delay: .3s; }
        .corner.br { animation-delay: .45s; }

        /* Detected flash: corners turn white and scale out briefly */
        @keyframes cornerFlash {
            0%   { border-color: #fff; transform: scale(1.18); opacity: 1; }
            100% { border-color: #10b981; transform: scale(1);  opacity: 1; }
        }
        .scan-box.detected .corner {
            animation: cornerFlash .45s ease-out forwards !important;
        }

        /* Laser line sweeps inside the scan box */
        .scan-laser {
            position: absolute;
            left: 4px; right: 4px;
            height: 2px;
            background: linear-gradient(90deg,
                transparent 0%,
                rgba(16,185,129,.15) 10%,
                #10b981 50%,
                rgba(16,185,129,.15) 90%,
                transparent 100%);
            box-shadow: 0 0 8px 2px rgba(16,185,129,.55);
            border-radius: 2px;
            top: 0;
            animation: laserSweep 2s ease-in-out infinite;
        }
        @keyframes laserSweep {
            0%   { top: 4px;   opacity: 0; }
            5%   { opacity: 1; }
            95%  { opacity: 1; }
            100% { top: calc(100% - 6px); opacity: 0; }
        }
        /* Freeze & flash the laser on detect */
        .scan-box.detected .scan-laser {
            animation: none !important;
            top: 50%;
            background: linear-gradient(90deg, transparent, #fff, transparent);
            box-shadow: 0 0 14px 4px rgba(255,255,255,.8);
        }

        /* ── Status Pill ── */
        .scan-status-pill {
            position: absolute;
            top: -38px;
            left: 50%;
            transform: translateX(-50%);
            display: flex;
            align-items: center;
            gap: 7px;
            background: rgba(9,13,22,.82);
            backdrop-filter: blur(8px);
            border: 1px solid rgba(255,255,255,.08);
            border-radius: 999px;
            padding: 5px 14px 5px 10px;
            font-size: .82rem;
            font-weight: 600;
            color: #f3f4f6;
            white-space: nowrap;
            letter-spacing: .02em;
            z-index: 12;
            transition: background .3s, border-color .3s;
        }
        .scan-status-dot {
            width: 8px; height: 8px;
            border-radius: 50%;
            background: #10b981;
            box-shadow: 0 0 6px #10b981;
            flex-shrink: 0;
            transition: background .3s, box-shadow .3s;
        }
        .scan-status-pill.status-found {
            border-color: rgba(16,185,129,.45);
            background: rgba(16,185,129,.18);
        }
        .scan-status-pill.status-notfound {
            border-color: rgba(244,63,94,.4);
            background: rgba(244,63,94,.14);
        }
        .scan-status-pill.status-notfound .scan-status-dot {
            background: #f43f5e;
            box-shadow: 0 0 6px #f43f5e;
        }
        .scan-status-pill.status-found .scan-status-dot {
            background: #10b981;
            box-shadow: 0 0 10px #10b981;
        }

        /* ── Tip bar below the scan box ── */
        .scan-tip-bar {
            position: absolute;
            bottom: 10px;
            left: 50%;
            transform: translateX(-50%);
            z-index: 12;
            display: flex;
            align-items: center;
            gap: 6px;
            background: rgba(9,13,22,.78);
            backdrop-filter: blur(8px);
            border: 1px solid rgba(255,255,255,.07);
            border-radius: 999px;
            padding: 5px 14px;
            font-size: .78rem;
            font-weight: 500;
            color: #9ca3af;
            white-space: nowrap;
            pointer-events: none;
            animation: tipFadeIn .4s ease;
        }
        @keyframes tipFadeIn {
            from { opacity: 0; transform: translateX(-50%) translateY(6px); }
            to   { opacity: 1; transform: translateX(-50%) translateY(0); }
        }
        #scan-tip-text {
            transition: opacity .35s;
        }
    </style>
</head>
<body>

    <!-- Toast Notification Container -->
    <div id="toast-container" class="toast-container"></div>

    <!-- Navigation Header -->
    <header>
        <div class="nav-container">
            <a href="#" class="logo">
                <div class="logo-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="3" y1="5" x2="3" y2="19"></line>
                        <line x1="6" y1="5" x2="6" y2="19"></line>
                        <line x1="9" y1="5" x2="9" y2="19"></line>
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="15" y1="5" x2="15" y2="19"></line>
                        <line x1="18" y1="5" x2="18" y2="19"></line>
                        <line x1="21" y1="5" x2="21" y2="19"></line>
                    </svg>
                </div>
                <span>SariScan</span>
            </a>
            <nav>
                <button class="nav-btn active" data-view="scanner-view">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                        <line x1="12" y1="8" x2="12" y2="16"></line>
                        <line x1="8" y1="12" x2="16" y2="12"></line>
                    </svg>
                    Scan Product
                </button>
                <button class="nav-btn" data-view="inventory-view">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
                    </svg>
                    Inventory
                </button>
            </nav>
        </div>
    </header>

    <!-- Main Content Container -->
    <main>
        
        <!-- ================= SCANNER SECTION ================= -->
        <section id="scanner-view" class="view-section active">
            <h1 class="text-gradient-emerald">Barcode Lookup & Register</h1>
            
            <!-- Hidden input for USB Barcode Reader autofocus -->
            <form id="usb-scanner-form" class="usb-scanner-input-container">
                <input type="text" id="usb-scanner-input" autocomplete="off" placeholder="USB Scanner Target">
            </form>

            <div class="scanner-grid">
                
                <!-- Camera / Webcam Stream Card -->
                <div class="card scanner-card">
                    <div class="scanner-header">
                        <div class="scanner-title">
                            <span class="status-indicator"></span>
                            Scan Area
                        </div>
                        <button id="camera-toggle-btn" class="camera-toggle-btn">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                                <circle cx="12" cy="13" r="4"></circle>
                            </svg>
                            Start Camera Scanner
                        </button>
                    </div>

                    <div id="scanner-viewport" class="scanner-viewport">

                        <!-- html5-qrcode video container (stays behind overlay) -->
                        <div id="reader" style="display:none;position:absolute;inset:0;z-index:1;"></div>

                        <!-- ── SCAN OVERLAY (sits on top of the video) ── -->
                        <div id="scan-overlay" style="display:none">

                            <!-- Darkened vignette corners -->
                            <div class="scan-vignette"></div>

                            <!-- Animated corner brackets (targeting reticle) -->
                            <div class="scan-box" id="scan-box">
                                <div class="corner tl"></div>
                                <div class="corner tr"></div>
                                <div class="corner bl"></div>
                                <div class="corner br"></div>

                                <!-- Laser sweep inside the box -->
                                <div class="scan-laser" id="scan-laser"></div>
                            </div>

                            <!-- Status pill (shown inside the overlay above the box) -->
                            <div class="scan-status-pill" id="scan-status-pill">
                                <span class="scan-status-dot" id="scan-status-dot"></span>
                                <span id="scan-status-text">Initializing…</span>
                            </div>

                            <!-- Live barcode outline canvas: drawn by drawBarcodeHighlight() -->
                            <canvas id="barcode-canvas" style="position:absolute;inset:0;z-index:13;width:100%;height:100%;pointer-events:none;"></canvas>

                        </div>

                        <!-- Idle prompt (shown when camera is OFF) -->
                        <div id="scan-prompt" class="scan-prompt">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
                                <path d="M3 7V5a2 2 0 0 1 2-2h2"></path>
                                <path d="M17 3h2a2 2 0 0 1 2 2v2"></path>
                                <path d="M21 17v2a2 2 0 0 1-2 2h-2"></path>
                                <path d="M7 21H5a2 2 0 0 1-2-2v-2"></path>
                                <rect x="7" y="7" width="10" height="10" rx="1"></rect>
                            </svg>
                            <p>USB scanner ready in background.</p>
                            <span>Point the scanner at a barcode — or start the camera below.</span>
                        </div>

                        <!-- Rotating tip ticker (shown below the scan box while camera is live) -->
                        <div class="scan-tip-bar" id="scan-tip-bar" style="display:none">
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
                            <span id="scan-tip-text">Align the barcode inside the green box</span>
                        </div>

                    </div>


                    <!-- Keyboard override for testing / manual entry -->
                    <form id="manual-scan-form" class="manual-barcode-form">
                        <input type="text" id="manual-scan-input" placeholder="Type barcode manually (e.g. 48000123)..." required>
                        <button type="submit" class="btn btn-primary btn-sm">Lookup</button>
                    </form>
                </div>

                <!-- Display Result / Action Card -->
                <div class="card display-card" id="display-card-container">
                    
                    <!-- State A: Empty / Waiting -->
                    <div class="display-empty" id="display-empty">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="12" cy="12" r="10"></circle>
                            <line x1="8" y1="12" x2="16" y2="12"></line>
                        </svg>
                        <h3>No Scans Yet</h3>
                        <p>Scan a product barcode or type it manually to check its name and price.</p>
                    </div>

                    <!-- State B: Product Found Details -->
                    <div class="display-result" id="display-result" style="display: none;">
                        <span class="result-badge">Product Found</span>

                        <div class="result-barcode">
                            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                                <line x1="3" y1="5" x2="3" y2="19"></line><line x1="8" y1="5" x2="8" y2="19"></line>
                                <line x1="12" y1="5" x2="12" y2="19"></line><line x1="16" y1="5" x2="16" y2="19"></line>
                                <line x1="21" y1="5" x2="21" y2="19"></line>
                            </svg>
                            <span id="result-barcode-text"></span>
                        </div>

                        <!-- Captured / stored product image -->
                        <div id="result-image-wrap"></div>

                        <h2 class="result-title" id="result-name"></h2>

                        <div class="result-price-box">
                            <span class="result-price-label">Selling Price</span>
                            <span class="result-price" id="result-price"></span>
                        </div>

                        <div class="result-actions">
                            <button class="btn btn-secondary" id="result-btn-edit">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 1 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                                Edit Product
                            </button>
                            <button class="btn btn-danger" id="result-btn-delete">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                                Delete Product
                            </button>
                        </div>
                    </div>

                    <!-- State C: Product Not Found Registration Form -->
                    <div class="display-register" id="display-register" style="display: none;">
                        <span class="notfound-badge">Not Registered</span>
                        <h3>New Barcode Detected</h3>
                        <p>This product is not in the system yet. Register it now to save it for future lookups.</p>

                        <div style="margin: .5rem 0;">
                            <span style="font-size:.85rem;color:var(--text-secondary)">Scanned Barcode:</span>
                            <div id="quick-reg-barcode-display" class="form-barcode-display"></div>
                        </div>

                        <!-- Captured image preview -->
                        <div id="quick-reg-image-label">📷 Captured at time of scan</div>
                        <img id="quick-reg-image-preview" alt="Captured scan frame">

                        <form id="quick-reg-form" style="display:flex;flex-direction:column;gap:1rem;">
                            <input type="hidden" id="quick-reg-barcode">
                            <div class="form-group">
                                <label for="quick-reg-name">Product Name</label>
                                <input type="text" id="quick-reg-name" placeholder="e.g. Chippy BBQ 100g" required>
                            </div>
                            <div class="form-group">
                                <label for="quick-reg-price">Price (₱)</label>
                                <input type="number" id="quick-reg-price" step="0.01" min="0" placeholder="e.g. 10.00" required>
                            </div>
                            <button type="submit" class="btn btn-success" style="width:100%">
                                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
                                Save Product
                            </button>
                        </form>
                    </div>

                </div>

            </div>

            <!-- Help box -->
            <div class="help-container">
                <div class="help-title">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
                    Sari-Sari Barcode Tips
                </div>
                <ul class="help-list">
                    <li><strong>USB Scanner Mode:</strong> Simply plug in your USB barcode scanner. It automatically listens in the background. Keep your browser window open and active on this tab, then pull the scanner trigger!</li>
                    <li><strong>Webcam / Mobile Camera:</strong> Click "Start Camera Scanner" and authorize camera access. Hold the barcode about 3-5 inches away from the lens. Ensure proper lighting.</li>
                    <li><strong>Autofocus Indicator:</strong> The system locks typing focus to the scanner listener whenever you are not editing inputs. Click anywhere on the screen if focus is lost.</li>
                </ul>
            </div>
        </section>

        <!-- ================= INVENTORY MANAGER SECTION ================= -->
        <section id="inventory-view" class="view-section">
            <h1 class="text-gradient-indigo">Product Inventory</h1>

            <!-- Summary Cards -->
            <div class="dashboard-stats">
                <div class="card stat-card">
                    <div class="stat-icon emerald">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"></path>
                        </svg>
                    </div>
                    <div class="stat-info">
                        <span class="stat-val" id="stat-total-products">0</span>
                        <span class="stat-label">Total Items</span>
                    </div>
                </div>
            </div>

            <!-- Control Bar -->
            <div class="inventory-controls">
                <div class="search-container">
                    <div class="input-with-icon">
                        <svg class="input-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <circle cx="11" cy="11" r="8"></circle>
                            <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                        </svg>
                        <input type="search" id="inventory-search" placeholder="Search by name or barcode...">
                    </div>
                </div>

                <button class="btn btn-primary" onclick="openAddModal()">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <line x1="12" y1="5" x2="12" y2="19"></line>
                        <line x1="5" y1="12" x2="19" y2="12"></line>
                    </svg>
                    Register New Product
                </button>
            </div>

            <!-- Products List Table -->
            <div class="table-responsive">
                <table>
                    <thead>
                        <tr>
                            <th>Barcode</th>
                            <th>Product Name</th>
                            <th>Selling Price</th>
                            <th style="width: 170px;">Actions</th>
                        </tr>
                    </thead>
                    <tbody id="inventory-table-body">
                        <!-- Filled by JS -->
                    </tbody>
                </table>
            </div>

            <!-- Pagination container -->
            <div class="pagination" id="inventory-pagination">
                <!-- Filled by JS -->
            </div>
        </section>

    </main>

    <!-- ================= MODALS SECTION ================= -->

    <!-- Add Product Modal -->
    <div id="add-product-modal" class="modal-overlay">
        <div class="modal">
            <div class="modal-header">
                <h3 class="modal-title">Register Product</h3>
                <button class="modal-close">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <form id="add-product-form">
                <div class="modal-body">
                    <div class="form-group">
                        <label for="add-barcode">Barcode</label>
                        <input type="text" id="add-barcode" placeholder="e.g. 4800012345678" required>
                    </div>
                    <div class="form-group">
                        <label for="add-name">Product Name</label>
                        <input type="text" id="add-name" placeholder="e.g. Chippy BBQ 100g" required>
                    </div>
                    <div class="form-group">
                        <label for="add-price">Price (₱)</label>
                        <input type="number" id="add-price" step="0.01" min="0" placeholder="e.g. 10.00" required>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary btn-close-modal">Cancel</button>
                    <button type="submit" class="btn btn-success">Save Product</button>
                </div>
            </form>
        </div>
    </div>

    <!-- Edit Product Modal -->
    <div id="edit-product-modal" class="modal-overlay">
        <div class="modal">
            <div class="modal-header">
                <h3 class="modal-title">Edit Product Details</h3>
                <button class="modal-close">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <form id="edit-product-form">
                <div class="modal-body">
                    <div class="form-group">
                        <label for="edit-barcode">Barcode (Cannot Change)</label>
                        <input type="text" id="edit-barcode" readonly style="opacity:.6;cursor:not-allowed">
                    </div>
                    <div class="form-group">
                        <label for="edit-name">Product Name</label>
                        <input type="text" id="edit-name" required>
                    </div>
                    <div class="form-group">
                        <label for="edit-price">Price (₱)</label>
                        <input type="number" id="edit-price" step="0.01" min="0" required>
                    </div>
                    <div class="form-group">
                        <label>Current Photo</label>
                        <img id="edit-current-img" alt="Current product photo">
                        <label for="edit-photo-input">Replace Photo (optional)</label>
                        <input type="file" id="edit-photo-input" accept="image/*">
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary btn-close-modal">Cancel</button>
                    <button type="submit" class="btn btn-primary">Update Product</button>
                </div>
            </form>
        </div>
    </div>

    <!-- Delete Confirmation Modal -->
    <div id="delete-confirm-modal" class="modal-overlay">
        <div class="modal">
            <div class="modal-header">
                <h3 class="modal-title">Delete Product?</h3>
                <button class="modal-close">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                </button>
            </div>
            <div class="modal-body">
                <p>Are you sure you want to delete this product? This action cannot be undone.</p>
                <div style="margin-top: 1rem; padding: 0.75rem; background: rgba(244, 63, 94, 0.05); border: 1px dashed rgba(244, 63, 94, 0.2); border-radius: var(--radius-sm); font-weight: 500;" id="delete-prod-details">
                    <!-- product details placeholder -->
                </div>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn btn-secondary btn-close-modal">Cancel</button>
                <button type="button" class="btn btn-danger" id="confirm-delete-btn">Delete Permanently</button>
            </div>
        </div>
    </div>

    <!-- Scripts -->
    <script src="html5-qrcode.min.js"></script>
    <script src="app.js?v=<?php echo time(); ?>"></script>
</body>
</html>
