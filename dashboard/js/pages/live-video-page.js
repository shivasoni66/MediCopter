/**
 * Page 9: Live Video Renderer
 * Displays a clean unavailable state when no direct camera stream is configured,
 * and stays ready for future direct stream integration without backend WSS relay coupling.
 */
(function (global) {
    'use strict';

    let activeDirectUrl = '';
    let directStreamState = 'idle'; // idle | connecting | live | error
    let directLastLoadedMs = null;

    function tr(key, fallback, vars) {
        const i18n = global.MedicopterI18n;
        if (i18n && typeof i18n.t === 'function') {
            return i18n.t(key, fallback, vars);
        }
        if (!vars) return fallback;
        return String(fallback).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined ? vars[k] : ''));
    }

    function clearImgSource(imgEl) {
        if (!imgEl) return;
        imgEl.onload = null;
        imgEl.onerror = null;
        if (imgEl.getAttribute('src')) {
            imgEl.removeAttribute('src');
        }
    }

    function cleanupLiveVideoViewer() {
        const imgEl = document.getElementById('cam-video-img');
        clearImgSource(imgEl);
        activeDirectUrl = '';
        directStreamState = 'idle';
        directLastLoadedMs = null;
    }

    function startDirectStream(url) {
        const imgEl = document.getElementById('cam-video-img');
        if (!imgEl || !url) return;
        activeDirectUrl = url;
        directStreamState = 'connecting';
        directLastLoadedMs = null;
        imgEl.onload = () => {
            if (activeDirectUrl !== url) return;
            directStreamState = 'live';
            directLastLoadedMs = Date.now();
            renderLiveVideoPage({ camera: { localStreamUrl: url } });
        };
        imgEl.onerror = () => {
            if (activeDirectUrl !== url) return;
            directStreamState = 'error';
            renderLiveVideoPage({ camera: { localStreamUrl: url } });
        };
        imgEl.src = url;
    }

    function toggleLiveVideoFullscreen() {
        const stage = document.getElementById('cam-viewer-stage');
        const doc = global.document;
        if (!stage || !doc) return;
        if (doc.fullscreenElement) {
            doc.exitFullscreen().catch(() => { });
        } else if (typeof stage.requestFullscreen === 'function') {
            stage.requestFullscreen().catch(() => { });
        }
    }

    function renderLiveVideoPage(snap) {
        const helpers = global.MedicopterUIHelpers || {};
        const formatLocalTime = helpers.formatLocalTime || (() => 'N/A');
        const cam = (snap && snap.camera) || {};
        const directUrl = typeof cam.localStreamUrl === 'string' ? cam.localStreamUrl.trim() : '';

        const imgEl = document.getElementById('cam-video-img');
        const overlayEl = document.getElementById('cam-state-overlay');
        const stateIconEl = document.getElementById('cam-state-icon');
        const stateTitleEl = document.getElementById('cam-state-title');
        const stateDescEl = document.getElementById('cam-state-desc');
        const pillDotEl = document.getElementById('cam-live-dot');
        const pillTextEl = document.getElementById('cam-live-text');
        const infoDeviceEl = document.getElementById('cam-info-device');
        const infoStatusEl = document.getElementById('cam-info-status');
        const infoSourceEl = document.getElementById('cam-info-source');
        const infoLastFrameEl = document.getElementById('cam-info-last-frame');

        if (!directUrl) {
            if (activeDirectUrl) cleanupLiveVideoViewer();
            if (imgEl) {
                clearImgSource(imgEl);
                imgEl.classList.add('hidden');
            }
            if (overlayEl) overlayEl.classList.remove('hidden');
            if (stateIconEl) {
                stateIconEl.textContent = 'videocam_off';
                stateIconEl.className = 'material-symbols-outlined text-[28px] text-[#94A3B8] mb-2';
            }
            if (stateTitleEl) stateTitleEl.textContent = tr('cam.state.unavailable', 'Unavailable');
            if (stateDescEl) stateDescEl.textContent = tr('cam.desc.unavailable', 'Live camera feed is currently unavailable.');
            if (pillDotEl) pillDotEl.className = 'w-2 h-2 rounded-full bg-[#64748B]';
            if (pillTextEl) pillTextEl.textContent = tr('cam.state.unavailable', 'Unavailable');
            if (infoDeviceEl) infoDeviceEl.textContent = tr('hw.name.camera', 'AI Thinker ESP32-CAM');
            if (infoStatusEl) {
                infoStatusEl.textContent = tr('cam.state.unavailable', 'Unavailable');
                infoStatusEl.className = 'mc-card-title mt-1.5 truncate text-[#64748B]';
            }
            if (infoSourceEl) infoSourceEl.textContent = tr('cam.source.notConnected', 'Not connected');
            if (infoLastFrameEl) infoLastFrameEl.textContent = 'N/A';
            return;
        }

        const isHttpsPage = Boolean(global.location && global.location.protocol === 'https:');
        const isHttpStream = /^http:\/\//i.test(directUrl);
        if (isHttpsPage && isHttpStream) {
            clearImgSource(imgEl);
            activeDirectUrl = '';
            directStreamState = 'error';
        } else if (activeDirectUrl !== directUrl && directStreamState !== 'error') {
            startDirectStream(directUrl);
        }

        const isLive = directStreamState === 'live' && Boolean(imgEl && imgEl.complete && imgEl.naturalWidth > 0);
        if (imgEl) imgEl.classList.toggle('hidden', !isLive);
        if (overlayEl) overlayEl.classList.toggle('hidden', isLive);
        if (stateIconEl) {
            stateIconEl.textContent = directStreamState === 'connecting' ? 'sync' : 'videocam_off';
            stateIconEl.className = 'material-symbols-outlined text-[28px] text-[#94A3B8] mb-2';
        }
        if (stateTitleEl) {
            stateTitleEl.textContent = directStreamState === 'connecting'
                ? tr('cam.state.connectingShort', 'Connecting')
                : tr('cam.state.unavailable', 'Unavailable');
        }
        if (stateDescEl) {
            stateDescEl.textContent = directStreamState === 'connecting'
                ? tr('cam.desc.directConnecting', 'Connecting to camera stream...')
                : tr('cam.desc.unavailable', 'Live camera feed is currently unavailable.');
        }
        if (pillDotEl) {
            pillDotEl.className = isLive
                ? 'w-2 h-2 rounded-full bg-[#16A34A]'
                : directStreamState === 'connecting'
                    ? 'w-2 h-2 rounded-full bg-[#2563EB]'
                    : 'w-2 h-2 rounded-full bg-[#64748B]';
        }
        if (pillTextEl) {
            pillTextEl.textContent = isLive
                ? tr('cam.state.live', 'LIVE')
                : directStreamState === 'connecting'
                    ? tr('cam.state.connectingShort', 'Connecting')
                    : tr('cam.state.unavailable', 'Unavailable');
        }
        if (infoDeviceEl) infoDeviceEl.textContent = tr('hw.name.camera', 'AI Thinker ESP32-CAM');
        if (infoStatusEl) {
            infoStatusEl.textContent = isLive
                ? tr('cam.state.live', 'LIVE')
                : directStreamState === 'connecting'
                    ? tr('cam.state.connectingShort', 'Connecting')
                    : tr('cam.state.unavailable', 'Unavailable');
            infoStatusEl.className = isLive
                ? 'mc-card-title mt-1.5 truncate text-[#16A34A]'
                : directStreamState === 'connecting'
                    ? 'mc-card-title mt-1.5 truncate text-[#2563EB]'
                    : 'mc-card-title mt-1.5 truncate text-[#64748B]';
        }
        if (infoSourceEl) infoSourceEl.textContent = tr('cam.source.direct', 'Direct stream');
        if (infoLastFrameEl) {
            infoLastFrameEl.textContent = isLive && directLastLoadedMs ? formatLocalTime(directLastLoadedMs) : 'N/A';
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderLiveVideoPage = renderLiveVideoPage;
    global.MedicopterPages.cleanupLiveVideoViewer = cleanupLiveVideoViewer;
    global.MedicopterPages.toggleLiveVideoFullscreen = toggleLiveVideoFullscreen;
})(window);
