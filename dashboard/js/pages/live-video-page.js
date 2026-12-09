/**
 * Standalone Page: Live Video (Independent ESP32-CAM Stream Viewer)
 * Renders incoming JPEG frames safely via ObjectURL with strict stale/offline isolation.
 */
(function (global) {
    'use strict';

    let currentObjectUrl = null;
    const localStream = {
        active: false,
        state: 'idle', // idle | connecting | live | disconnected | error
        hadConnectedFrame: false,
        urlWithBust: '',
        timeoutId: null,
        reconnectDelayId: null,
        startDelayId: null,
        lastClosedAtMs: 0,
        lastFrameAtMs: null,
        width: null,
        height: null,
        errorMsg: '',
        seq: 0
    };

    function clearLocalStreamTimer() {
        if (localStream.timeoutId) {
            clearTimeout(localStream.timeoutId);
            localStream.timeoutId = null;
        }
        if (localStream.reconnectDelayId) {
            clearTimeout(localStream.reconnectDelayId);
            localStream.reconnectDelayId = null;
        }
        if (localStream.startDelayId) {
            clearTimeout(localStream.startDelayId);
            localStream.startDelayId = null;
        }
    }

    function teardownLocalStream() {
        localStream.seq += 1;
        clearLocalStreamTimer();
        localStream.active = false;
        localStream.state = 'idle';
        localStream.hadConnectedFrame = false;
        localStream.urlWithBust = '';
        localStream.lastFrameAtMs = null;
        localStream.width = null;
        localStream.height = null;
        localStream.errorMsg = '';
    }

    function revokeCurrentObjectUrl() {
        const img = document.getElementById('cam-video-img');
        if (img && img.getAttribute('src')) {
            const prevSrc = img.getAttribute('src') || '';
            if (/^https?:/i.test(prevSrc)) {
                localStream.lastClosedAtMs = Date.now();
            }
            img.onload = null;
            img.onerror = null;
            img.src = '';
            img.removeAttribute('src');
        }
        if (currentObjectUrl && typeof global.URL !== 'undefined' && typeof global.URL.revokeObjectURL === 'function') {
            try {
                global.URL.revokeObjectURL(currentObjectUrl);
            } catch (_) { }
        }
        currentObjectUrl = null;
    }

    function cleanupLiveVideoViewer() {
        teardownLocalStream();
        revokeCurrentObjectUrl();
        const img = document.getElementById('cam-video-img');
        if (img) img.classList.add('hidden');
        const testBadge = document.getElementById('cam-test-badge');
        if (testBadge) testBadge.classList.add('hidden');
    }

    function handleIncomingCameraFrame(framePayload) {
        const sourceEl = document.getElementById('cam-source-mode');
        if (sourceEl && sourceEl.value === 'local_http') {
            return;
        }
        if (localStream.active) {
            return;
        }
        const img = document.getElementById('cam-video-img');
        const testBadge = document.getElementById('cam-test-badge');
        if (!framePayload || !framePayload.frame) {
            cleanupLiveVideoViewer();
            return;
        }
        if (!img || typeof Blob === 'undefined' || typeof global.URL === 'undefined' || typeof global.URL.createObjectURL !== 'function') {
            return;
        }

        try {
            const raw = framePayload.frame;
            const bytes = raw instanceof Uint8Array
                ? raw
                : (raw instanceof ArrayBuffer
                    ? new Uint8Array(raw)
                    : (raw && raw.type === 'Buffer' && Array.isArray(raw.data)
                        ? new Uint8Array(raw.data)
                        : (Array.isArray(raw) ? new Uint8Array(raw) : null)));
            if (!bytes || bytes.length < 4) return;

            const blob = new Blob([bytes], { type: framePayload.mimeType || 'image/jpeg' });
            const nextUrl = global.URL.createObjectURL(blob);
            const prevUrl = currentObjectUrl;
            currentObjectUrl = nextUrl;
            img.src = nextUrl;
            img.classList.remove('hidden');
            const overlay = document.getElementById('cam-state-overlay');
            if (overlay) overlay.classList.add('hidden');

            if (prevUrl && prevUrl !== nextUrl) {
                try {
                    global.URL.revokeObjectURL(prevUrl);
                } catch (_) { }
            }

            if (testBadge) {
                testBadge.classList.toggle('hidden', !framePayload.isTestFrame);
            }
        } catch (_) { }
    }

    function resolveUiState(snap) {
        const camState = snap && snap.camera ? snap.camera : null;
        if (camState && camState.sourceMode === 'local_http') {
            if (!camState.localStreamUrl) return 'no_camera_configured';
            if (localStream.state === 'live') return 'live';
            if (localStream.state === 'disconnected') return 'disconnected';
            if (localStream.state === 'error') return 'error';
            return 'connecting';
        }
        if (!snap || !snap.operatorAuthenticated) {
            return 'auth_required';
        }
        if (!snap.backendConnected) {
            if (snap.connectionState === 'reconnecting' || snap.connectionState === 'connecting') {
                return 'connecting';
            }
            return 'disconnected';
        }
        if (camState && !camState.configured && camState.error) {
            return 'error';
        }
        if (!camState || !camState.configured) {
            return 'no_camera_configured';
        }
        const activeCam = camState.activeCamera;
        if (!activeCam) {
            return 'no_camera_configured';
        }
        if (activeCam.state === 'error' || camState.error) return 'error';
        if (activeCam.state === 'live') return 'live';
        if (activeCam.state === 'stale') return 'stale';
        if (activeCam.state === 'starting') return 'starting';
        if (activeCam.state === 'ready') return 'ready';
        if (activeCam.state === 'connecting') return 'connecting';
        if (camState.subscribedId && !activeCam.connected && snap.backendConnected && activeCam.state === 'connecting') {
            return 'connecting';
        }
        return 'offline';
    }

    function toggleLiveVideoFullscreen() {
        const stage = document.getElementById('cam-viewer-stage');
        if (!stage) return;
        const doc = global.document;
        if (!doc) return;
        if (doc.fullscreenElement) {
            if (typeof doc.exitFullscreen === 'function') doc.exitFullscreen().catch(() => { });
        } else if (typeof stage.requestFullscreen === 'function') {
            stage.requestFullscreen().catch(() => { });
        }
    }

    function syncFullscreenButton() {
        const doc = global.document;
        const icon = document.getElementById('cam-fullscreen-icon');
        const label = document.getElementById('cam-fullscreen-label');
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : (_k, fb) => fb;
        const active = Boolean(doc && doc.fullscreenElement && doc.fullscreenElement.id === 'cam-viewer-stage');
        if (icon) icon.textContent = active ? 'fullscreen_exit' : 'fullscreen';
        if (label) label.textContent = active ? tr('cam.exitFullscreen', 'Exit Fullscreen') : tr('cam.fullscreen', 'Fullscreen');
    }

    function buildLocalUnreachableMessage(streamUrl, tr) {
        const pageProto = global.location && global.location.protocol ? String(global.location.protocol).toLowerCase() : '';
        if (pageProto === 'https:' && /^http:\/\//i.test(streamUrl || '')) {
            return tr(
                'cam.desc.localMixedContent',
                'Browser blocked direct HTTP mDNS stream on an HTTPS page. Open the dashboard locally over HTTP or switch Source to Backend WSS Relay.'
            );
        }
        return tr(
            'cam.desc.localUnreachable',
            'Unable to resolve local camera hostname or reach the stream ({{url}}). Verify same 2.4 GHz Wi-Fi/hotspot and mDNS support.',
            { url: streamUrl || 'N/A' }
        );
    }

    function startLocalHttpStream(snap) {
        const cam = (snap && snap.camera) || {};
        const baseUrl = cam.localStreamUrl || '';
        const i18n = global.MedicopterI18n;
        const tr = i18n
            ? i18n.t
            : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));

        if (!baseUrl) {
            teardownLocalStream();
            localStream.state = 'error';
            localStream.errorMsg = tr('cam.desc.localMissingUrl', 'No local camera stream URL configured.');
            renderLiveVideoPage(snap);
            return;
        }

        const pageProto = global.location && global.location.protocol ? String(global.location.protocol).toLowerCase() : '';
        if (pageProto === 'https:' && /^http:\/\//i.test(baseUrl)) {
            teardownLocalStream();
            revokeCurrentObjectUrl();
            localStream.state = 'error';
            localStream.errorMsg = buildLocalUnreachableMessage(baseUrl, tr);
            renderLiveVideoPage(snap);
            return;
        }

        const img = document.getElementById('cam-video-img');
        if (!img) return;

        revokeCurrentObjectUrl();
        clearLocalStreamTimer();

        localStream.seq += 1;
        const seq = localStream.seq;
        localStream.active = true;
        localStream.hadConnectedFrame = false;
        localStream.state = 'connecting';
        localStream.lastFrameAtMs = null;
        localStream.width = null;
        localStream.height = null;
        localStream.errorMsg = '';

        const sep = baseUrl.includes('?') ? '&' : '?';
        localStream.urlWithBust = `${baseUrl}${sep}t=${Date.now()}`;

        img.onload = () => {
            if (!localStream.active || localStream.seq !== seq) return;
            clearLocalStreamTimer();
            if (!img.naturalWidth || !img.naturalHeight) return;
            localStream.hadConnectedFrame = true;
            localStream.state = 'live';
            localStream.lastFrameAtMs = Date.now();
            localStream.width = img.naturalWidth;
            localStream.height = img.naturalHeight;
            img.classList.remove('hidden');
            renderLiveVideoPage(snap);
        };

        img.onerror = () => {
            if (!localStream.active || localStream.seq !== seq) return;
            clearLocalStreamTimer();
            revokeCurrentObjectUrl();
            img.classList.add('hidden');
            localStream.lastFrameAtMs = null;
            if (localStream.hadConnectedFrame) {
                localStream.state = 'disconnected';
                localStream.errorMsg = tr(
                    'cam.desc.localDisconnected',
                    'Local camera stream disconnected. Check camera power or Wi-Fi and click Reconnect Stream.'
                );
            } else {
                localStream.state = 'error';
                localStream.errorMsg = buildLocalUnreachableMessage(baseUrl, tr);
            }
            renderLiveVideoPage(snap);
        };

        localStream.timeoutId = setTimeout(() => {
            if (!localStream.active || localStream.seq !== seq || localStream.state === 'live') return;
            revokeCurrentObjectUrl();
            img.classList.add('hidden');
            localStream.lastFrameAtMs = null;
            localStream.state = 'error';
            localStream.errorMsg = buildLocalUnreachableMessage(baseUrl, tr);
            renderLiveVideoPage(snap);
        }, 8000);

        img.classList.add('hidden');
        const elapsedSinceClose = localStream.lastClosedAtMs ? Date.now() - localStream.lastClosedAtMs : 9999;
        const waitMs = elapsedSinceClose < 240 ? 240 - elapsedSinceClose : 0;
        if (waitMs > 0) {
            localStream.startDelayId = setTimeout(() => {
                localStream.startDelayId = null;
                if (!localStream.active || localStream.seq !== seq) return;
                img.src = localStream.urlWithBust;
            }, waitMs);
        } else {
            img.src = localStream.urlWithBust;
        }
        renderLiveVideoPage(snap);
    }

    function reconnectLocalCameraStream(snap) {
        const hadPrevSocket = Boolean(localStream.urlWithBust);
        teardownLocalStream();
        revokeCurrentObjectUrl();
        const img = document.getElementById('cam-video-img');
        if (img) img.classList.add('hidden');
        if (!hadPrevSocket) {
            startLocalHttpStream(snap);
            return;
        }
        // Brief pause lets single-client ESP32 stream_httpd release the closed socket cleanly.
        localStream.active = true;
        localStream.state = 'connecting';
        renderLiveVideoPage(snap);
        const seqSnap = localStream.seq;
        localStream.reconnectDelayId = setTimeout(() => {
            if (localStream.seq !== seqSnap) return;
            startLocalHttpStream(snap);
        }, 180);
    }

    function renderLiveVideoPage(snap) {
        const { formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n
            ? i18n.t
            : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));

        const cam = (snap && snap.camera) || { configured: false, sourceMode: 'wss', localStreamUrl: '', cameras: [], selectedCameraId: 'MEDICOPTER-01', activeCamera: null, frameMeta: null, error: null };
        const isLocalMode = cam.sourceMode === 'local_http';
        const sourceEl = document.getElementById('cam-source-mode');
        if (sourceEl && sourceEl.value !== (cam.sourceMode || 'wss')) {
            sourceEl.value = cam.sourceMode || 'wss';
        }
        if (isLocalMode && !localStream.active && localStream.state === 'idle' && cam.localStreamUrl) {
            startLocalHttpStream(snap);
            return;
        }
        if (!isLocalMode && (localStream.active || localStream.state !== 'idle')) {
            teardownLocalStream();
        }

        const activeCam = cam.activeCamera;
        const frameMeta = cam.frameMeta;
        const uiState = resolveUiState(snap);

        const selectEl = document.getElementById('cam-select');
        const selectWrap = document.getElementById('cam-select-wrap');
        if (selectEl) {
            const list = cam.cameras && cam.cameras.length ? cam.cameras : [{ deviceId: cam.selectedCameraId || 'MEDICOPTER-01' }];
            const desiredOptions = list.map((c) => c.deviceId);
            const currentOptions = Array.from(selectEl.options || []).map((o) => o.value);
            if (desiredOptions.join('|') !== currentOptions.join('|')) {
                selectEl.innerHTML = '';
                list.forEach((c) => {
                    const opt = document.createElement('option');
                    opt.value = c.deviceId;
                    opt.textContent = c.deviceId;
                    selectEl.appendChild(opt);
                });
            }
            if (cam.selectedCameraId && selectEl.value !== cam.selectedCameraId) {
                selectEl.value = cam.selectedCameraId;
            }
            selectEl.disabled = isLocalMode || !cam.configured || !snap.operatorAuthenticated;
        }
        if (selectWrap) {
            selectWrap.classList.toggle('opacity-60', isLocalMode);
        }

        const reconnectBtn = document.getElementById('btn-cam-reconnect');
        if (reconnectBtn) {
            reconnectBtn.disabled = isLocalMode ? !cam.localStreamUrl : (!snap || !snap.operatorAuthenticated);
        }

        const img = document.getElementById('cam-video-img');
        const overlay = document.getElementById('cam-state-overlay');
        const stateIcon = document.getElementById('cam-state-icon');
        const stateTitle = document.getElementById('cam-state-title');
        const stateDesc = document.getElementById('cam-state-desc');
        const liveDot = document.getElementById('cam-live-dot');
        const liveText = document.getElementById('cam-live-text');
        const testBadge = document.getElementById('cam-test-badge');

        const isLive = uiState === 'live';
        if (isLocalMode) {
            if (img) img.classList.toggle('hidden', !isLive);
            if (testBadge) testBadge.classList.add('hidden');
            if (overlay) overlay.classList.toggle('hidden', isLive);
        } else {
            if (!isLive && uiState !== 'stale') {
                revokeCurrentObjectUrl();
                if (img) img.classList.add('hidden');
                if (testBadge) testBadge.classList.add('hidden');
            }
            if (overlay) {
                overlay.classList.toggle('hidden', isLive && Boolean(currentObjectUrl));
            }
        }

        const lastFrameStr = isLocalMode
            ? (localStream.lastFrameAtMs ? formatLocalTime(localStream.lastFrameAtMs, 'N/A') : tr('common.na', 'N/A'))
            : ((frameMeta && frameMeta.timestampMs) || (activeCam && activeCam.lastFrameAt)
                ? formatLocalTime((frameMeta && frameMeta.timestampMs) || activeCam.lastFrameAt, 'N/A')
                : tr('common.na', 'N/A'));
        const resolutionStr = isLocalMode
            ? (localStream.width && localStream.height
                ? `${localStream.width}x${localStream.height}`
                : (localStream.state === 'connecting' ? tr('cam.detecting', 'Detecting...') : tr('common.unavailable', 'Unavailable')))
            : ((frameMeta && frameMeta.resolution) || (activeCam && activeCam.resolution) || tr('common.unavailable', 'Unavailable'));
        const fpsVal = isLocalMode
            ? 'MJPEG'
            : `${isLive ? Number((frameMeta && typeof frameMeta.fps === 'number' ? frameMeta.fps : (activeCam && activeCam.measuredFps)) || 0).toFixed(1) : '0.0'} fps`;
        let localHostLabel = 'medicopter-cam.local:81';
        if (isLocalMode && cam.localStreamUrl) {
            try { localHostLabel = new URL(cam.localStreamUrl).host || cam.localStreamUrl; } catch (_) { localHostLabel = cam.localStreamUrl; }
        }
        const deviceLabel = isLocalMode
            ? localHostLabel
            : (cam.selectedCameraId || (snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01');

        const errorDetail = isLocalMode
            ? (localStream.errorMsg || tr('cam.desc.localUnreachable', 'Unable to reach local camera stream.'))
            : ((activeCam && activeCam.error) || cam.error || tr('cam.desc.error', 'Unable to start camera feed right now. Check camera power and Wi-Fi link.'));

        const stateConfig = {
            live: {
                dot: 'bg-[#16A34A] animate-pulse',
                statusClass: 'text-[#16A34A]',
                pillText: tr('cam.state.live', 'LIVE'),
                statusLabel: tr('cam.state.live', 'LIVE'),
                icon: 'videocam',
                title: tr('cam.state.live', 'LIVE'),
                desc: ''
            },
            ready: {
                dot: 'bg-[#16A34A]',
                statusClass: 'text-[#16A34A]',
                pillText: tr('cam.state.ready', 'Camera Online / Ready'),
                statusLabel: tr('cam.state.ready', 'Camera Online / Ready'),
                icon: 'videocam',
                title: tr('cam.state.ready', 'Camera Online / Ready'),
                desc: tr('cam.desc.ready', 'ESP32-CAM is connected and authenticated. Waiting for active viewer demand.')
            },
            starting: {
                dot: 'bg-[#2563EB] animate-pulse',
                statusClass: 'text-[#2563EB]',
                pillText: tr('cam.state.starting', 'Starting Video'),
                statusLabel: tr('cam.state.starting', 'Starting Video'),
                icon: 'sync',
                title: tr('cam.state.starting', 'Starting live camera stream...'),
                desc: tr('cam.desc.starting', 'Stream demand sent to ESP32-CAM. Waiting for first validated JPEG frame...')
            },
            connecting: {
                dot: 'bg-[#2563EB] animate-pulse',
                statusClass: 'text-[#2563EB]',
                pillText: isLocalMode ? 'CONNECTING' : tr('cam.state.connecting', 'Connecting...'),
                statusLabel: isLocalMode ? tr('cam.state.connectingShort', 'Connecting') : tr('cam.state.connectingShort', 'Connecting'),
                icon: 'sync',
                title: tr('cam.state.connecting', 'Connecting to camera stream...'),
                desc: isLocalMode
                    ? tr('cam.desc.localConnecting', 'Connecting directly to local camera stream ({{url}})...', { url: cam.localStreamUrl || 'N/A' })
                    : (cam.error || tr('cam.desc.connecting', 'Establishing authenticated camera subscription with backend relay...'))
            },
            disconnected: {
                dot: 'bg-[#DC2626]',
                statusClass: 'text-[#DC2626]',
                pillText: tr('cam.state.disconnected', 'Disconnected'),
                statusLabel: tr('cam.state.disconnected', 'Disconnected'),
                icon: 'videocam_off',
                title: tr('cam.state.disconnected', 'Camera Disconnected'),
                desc: errorDetail
            },
            error: {
                dot: 'bg-[#DC2626]',
                statusClass: 'text-[#DC2626]',
                pillText: tr('cam.state.error', 'Stream Error'),
                statusLabel: tr('cam.state.errorShort', 'Error'),
                icon: 'error',
                title: tr('cam.state.error', 'Camera Stream Error'),
                desc: errorDetail
            },
            stale: {
                dot: 'bg-[#D97706]',
                statusClass: 'text-[#D97706]',
                pillText: tr('cam.state.stale', 'Video Stale'),
                statusLabel: tr('cam.state.staleShort', 'Stale'),
                icon: 'warning',
                title: tr('cam.state.stale', 'Video Stale — Fresh Frames Delayed'),
                desc: `${tr('cam.desc.stale', 'Camera link is open but no fresh JPEG frame arrived within the threshold.')} (${tr('cam.meta.lastFrame', 'Last Frame')}: ${lastFrameStr})`
            },
            offline: {
                dot: 'bg-[#DC2626]',
                statusClass: 'text-[#DC2626]',
                pillText: tr('cam.state.offline', 'Camera Offline'),
                statusLabel: tr('cam.state.offlineShort', 'Offline'),
                icon: 'videocam_off',
                title: tr('cam.state.offline', 'Camera Offline'),
                desc: isLocalMode
                    ? buildLocalUnreachableMessage(cam.localStreamUrl, tr)
                    : (cam.error || tr('cam.desc.offline', 'No active ESP32-CAM connection on /camera. Last stale frames are hidden for safety.'))
            },
            no_camera_configured: {
                dot: 'bg-[#64748B]',
                statusClass: 'text-[#64748B]',
                pillText: tr('cam.state.unconfigured', 'No Camera Configured'),
                statusLabel: tr('cam.state.unconfigured', 'No Camera Configured'),
                icon: 'linked_camera',
                title: tr('cam.state.unconfigured', 'No Camera Configured'),
                desc: isLocalMode
                    ? tr('cam.desc.localMissingUrl', 'No local camera stream URL configured.')
                    : (cam.error || tr('cam.desc.unconfigured', 'No camera credentials or registered camera IDs are active on the backend (CAMERA_TOKEN / ALLOWED_CAMERA_IDS).'))
            },
            auth_required: {
                dot: 'bg-[#D97706]',
                statusClass: 'text-[#D97706]',
                pillText: tr('medreq.authRequiredShort', 'Auth Required'),
                statusLabel: tr('medreq.authRequiredShort', 'Auth Required'),
                icon: 'lock',
                title: tr('cam.authRequired', 'Operator sign-in is required before viewing drone camera feeds.'),
                desc: tr('hdr.authSignInBtn', 'Open Settings')
            }
        }[uiState];

        if (liveDot) liveDot.className = `w-2 h-2 rounded-full ${stateConfig.dot}`;
        if (liveText) liveText.textContent = stateConfig.pillText;
        if (stateIcon) stateIcon.textContent = stateConfig.icon;
        if (stateTitle) stateTitle.textContent = stateConfig.title;
        if (stateDesc) stateDesc.textContent = stateConfig.desc;

        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) {
                const sVal = String(val ?? '');
                el.textContent = sVal;
                if (el.id && el.id.startsWith('cam-info-') && !el.id.endsWith('-label')) {
                    el.title = sVal;
                }
            }
        };

        setText('cam-info-device-label', isLocalMode ? tr('cam.meta.localHost', 'Camera URL') : tr('cam.meta.device', 'Camera / Device ID'));
        setText('cam-info-res-fps-label', isLocalMode ? tr('cam.meta.resFormat', 'Resolution & Format') : tr('cam.meta.resFps', 'Resolution & Rate'));
        setText('cam-meta-hud', `${deviceLabel} · ${resolutionStr} · ${fpsVal}`);
        setText('cam-info-device', deviceLabel);
        const statusEl = document.getElementById('cam-info-status');
        if (statusEl) {
            statusEl.textContent = stateConfig.statusLabel;
            statusEl.title = stateConfig.statusLabel;
            statusEl.className = `mc-card-title mt-1.5 truncate ${stateConfig.statusClass || 'text-[#1E293B]'}`;
        }
        setText('cam-info-last-frame', lastFrameStr);
        setText('cam-info-res-fps', `${resolutionStr} · ${fpsVal}`);

        if (!isLocalMode && testBadge && activeCam) {
            testBadge.classList.toggle('hidden', !(isLive && activeCam.isTestStream));
        }

        syncFullscreenButton();
    }

    if (global.document && typeof global.document.addEventListener === 'function') {
        global.document.addEventListener('fullscreenchange', syncFullscreenButton);
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderLiveVideoPage = renderLiveVideoPage;
    global.MedicopterPages.handleIncomingCameraFrame = handleIncomingCameraFrame;
    global.MedicopterPages.cleanupLiveVideoViewer = cleanupLiveVideoViewer;
    global.MedicopterPages.reconnectLocalCameraStream = reconnectLocalCameraStream;
    global.MedicopterPages.toggleLiveVideoFullscreen = toggleLiveVideoFullscreen;
})(window);
