/**
 * Page 6: Flight History & Exact GPS Route Visualization Renderer
 */
(function (global) {
    'use strict';

    let histMap = null;
    let histLayerGroup = null;
    let histTileBundle = null;
    let histBaseLayer = 'satellite';
    let histUsingStdFallback = false;
    let renderedRouteKey = '';
    let currentRoutePoints = [];
    let playbackMarker = null;
    let playbackTimer = null;
    let playbackIndex = 0;
    let playbackPlaying = false;
    let lastBounds = null;
    let lastRenderUnits = 'metric';

    function trHelper(key, fallback, vars) {
        const i18n = global.MedicopterI18n;
        if (i18n && typeof i18n.t === 'function') return i18n.t(key, fallback, vars);
        return String(fallback || key).replace(/\{\{(\w+)\}\}/g, (_, k) =>
            vars && vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''
        );
    }

    function getFilteredFlights(flightHistory, filterState = {}) {
        const historyFilter = filterState.historyFilter || 'all';
        const q = String(filterState.historySearch || '').trim().toLowerCase();
        return (Array.isArray(flightHistory) ? flightHistory : []).filter((f) => {
            const outcome = String(f.outcome || '');
            const matchFilter =
                historyFilter === 'all' ||
                f.storageType === historyFilter ||
                outcome.toLowerCase().includes(historyFilter.toLowerCase());
            const matchSearch =
                !q ||
                String(f.flightId || '').toLowerCase().includes(q) ||
                String(f.missionCode || '').toLowerCase().includes(q) ||
                String(f.missionTitle || '').toLowerCase().includes(q) ||
                String(f.destination || '').toLowerCase().includes(q);
            return matchFilter && matchSearch;
        });
    }

    function extractFlightRouteData(selected, loadedDetail, snap) {
        const helpers = global.MedicopterUIHelpers;
        const isValid = helpers && typeof helpers.isValidRoutePoint === 'function'
            ? helpers.isValidRoutePoint
            : ((p) => p && typeof p.lat === 'number' && typeof p.lng === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0));

        const src = loadedDetail && String(loadedDetail.flightId) === String(selected.flightId)
            ? { ...selected, ...loadedDetail }
            : { ...selected };

        const matchedMission = snap && Array.isArray(snap.missions) && src.missionCode && src.missionCode !== 'Unassigned'
            ? snap.missions.find((m) => String(m.id) === String(src.missionCode)) || null
            : null;

        let rawPoints = Array.isArray(src.routePoints) ? src.routePoints : [];
        if (rawPoints.length === 0 && matchedMission && Array.isArray(matchedMission.routePoints)) {
            rawPoints = matchedMission.routePoints;
        }
        const points = rawPoints.filter((p) => isValid(p));
        const pointCount = points.length;
        const hadGap = Boolean(src.routeHadGap || src.routeStatus === 'incomplete');

        let routeStatus = 'none';
        if (pointCount === 0) {
            routeStatus = 'none';
        } else if (pointCount === 1 || hadGap) {
            routeStatus = 'incomplete';
        } else {
            routeStatus = 'complete';
        }

        const distanceMeters = pointCount >= 2 && helpers && typeof helpers.computeRouteDistanceMeters === 'function'
            ? helpers.computeRouteDistanceMeters(points)
            : (pointCount === 1 ? 0 : null);

        let maxAltitude = null;
        let maxSpeed = null;
        for (const pt of points) {
            if (typeof pt.altitude === 'number' && Number.isFinite(pt.altitude)) {
                maxAltitude = maxAltitude === null ? pt.altitude : Math.max(maxAltitude, pt.altitude);
            }
            if (typeof pt.groundSpeed === 'number' && Number.isFinite(pt.groundSpeed)) {
                maxSpeed = maxSpeed === null ? pt.groundSpeed : Math.max(maxSpeed, pt.groundSpeed);
            }
        }

        const startPoint = pointCount > 0 ? points[0] : null;
        const endPoint = pointCount >= 2 ? points[pointCount - 1] : null;
        const missionTitle = src.missionTitle || (matchedMission && matchedMission.title) || null;

        let durationSec = typeof src.durationSec === 'number' && Number.isFinite(src.durationSec) ? src.durationSec : null;
        if (pointCount >= 2) {
            const t0 = points[0].timestampMs || Date.parse(points[0].timestamp);
            const t1 = points[pointCount - 1].timestampMs || Date.parse(points[pointCount - 1].timestamp);
            if (Number.isFinite(t0) && Number.isFinite(t1) && t1 >= t0) {
                const spanSec = Math.max(1, Math.round((t1 - t0) / 1000));
                if (durationSec === null || durationSec < 0 || (durationSec <= 1 && spanSec > 1)) {
                    durationSec = spanSec;
                }
            }
        }

        return {
            missionCode: src.missionCode || 'Unassigned',
            missionTitle,
            points,
            pointCount,
            hadGap,
            routeStatus,
            distanceMeters,
            maxAltitude,
            maxSpeed,
            startPoint,
            endPoint,
            durationSec
        };
    }

    function createRouteEndpointIcon(kind, label) {
        const { escapeHtml } = global.MedicopterUIHelpers;
        if (typeof L === 'undefined') return null;
        const isStart = kind === 'start';
        const isPlayback = kind === 'playback';
        const color = isPlayback ? '#2563EB' : isStart ? '#16A34A' : '#DC2626';
        const attrName = isPlayback ? 'playback' : isStart ? 'start' : 'end';
        const sizePx = isPlayback ? 16 : 18;
        const innerHtml = isPlayback
            ? `<div data-route-marker="${attrName}" class="mc-route-marker mc-route-marker-playback" style="width:${sizePx}px;height:${sizePx}px;background:${color};"></div>`
            : `<div data-route-marker="${attrName}" class="mc-route-marker mc-route-marker-${attrName}" style="display:flex;flex-direction:column;align-items:center;transform:translate(-50%,-50%);">
                <div style="width:${sizePx}px;height:${sizePx}px;border-radius:9999px;background:${color};border:2.5px solid #FFFFFF;box-shadow:0 2px 6px rgba(15,23,42,0.45);"></div>
                <span class="mc-caption-label" style="margin-top:2px;padding:1px 6px;border-radius:4px;background:rgba(15,23,42,0.88);color:#FFFFFF;white-space:nowrap;border-left:2px solid ${color};">${escapeHtml(label)}</span>
               </div>`;
        return L.divIcon({
            className: 'bg-transparent border-0',
            html: innerHtml,
            iconSize: isPlayback ? [sizePx, sizePx] : [0, 0],
            iconAnchor: isPlayback ? [sizePx / 2, sizePx / 2] : [0, 0]
        });
    }

    function syncHistLayerButtons(layer) {
        const satBtn = document.getElementById('btn-hist-layer-sat');
        const stdBtn = document.getElementById('btn-hist-layer-std');
        if (!satBtn || !stdBtn) return;
        const isSat = layer !== 'standard';
        satBtn.className = isSat
            ? 'mc-btn-compact h-7 px-2.5 rounded-[6px] bg-white text-[#1E293B] border border-[#E2E8F0] transition-colors'
            : 'mc-btn-compact h-7 px-2.5 rounded-[6px] text-[#64748B] hover:text-[#1E293B] font-medium transition-colors';
        stdBtn.className = !isSat
            ? 'mc-btn-compact h-7 px-2.5 rounded-[6px] bg-white text-[#1E293B] border border-[#E2E8F0] transition-colors'
            : 'mc-btn-compact h-7 px-2.5 rounded-[6px] text-[#64748B] hover:text-[#1E293B] font-medium transition-colors';
        satBtn.setAttribute('aria-pressed', isSat ? 'true' : 'false');
        stdBtn.setAttribute('aria-pressed', !isSat ? 'true' : 'false');
    }

    function applyHistBaseLayer(layerName) {
        histBaseLayer = layerName === 'standard' ? 'standard' : 'satellite';
        syncHistLayerButtons(histBaseLayer);
        if (!histMap || !histTileBundle) return;
        const stdTarget = histUsingStdFallback && histTileBundle.standardFallback
            ? histTileBundle.standardFallback
            : histTileBundle.standard;
        if (histBaseLayer === 'satellite') {
            if (histTileBundle.standard && histMap.hasLayer(histTileBundle.standard)) histMap.removeLayer(histTileBundle.standard);
            if (histTileBundle.standardFallback && histMap.hasLayer(histTileBundle.standardFallback)) histMap.removeLayer(histTileBundle.standardFallback);
            if (histTileBundle.satellite && !histMap.hasLayer(histTileBundle.satellite)) histMap.addLayer(histTileBundle.satellite);
        } else {
            if (histTileBundle.satellite && histMap.hasLayer(histTileBundle.satellite)) histMap.removeLayer(histTileBundle.satellite);
            if (stdTarget && !histMap.hasLayer(stdTarget)) histMap.addLayer(stdTarget);
        }
    }

    function ensureHistMapInitialized(defaultLayer) {
        const el = document.getElementById('hist-route-map');
        if (!el || typeof L === 'undefined') return null;
        if (!histMap) {
            histBaseLayer = defaultLayer === 'standard' ? 'standard' : 'satellite';
            histMap = L.map(el, {
                center: [23.2599, 77.4126],
                zoom: 14,
                zoomControl: true,
                attributionControl: true
            });
            const helpers = global.MedicopterUIHelpers;
            if (helpers && typeof helpers.createBaseTileLayers === 'function') {
                histTileBundle = helpers.createBaseTileLayers();
                if (histTileBundle && histTileBundle.standard && histTileBundle.standardFallback && typeof histTileBundle.standard.on === 'function') {
                    let errCount = 0;
                    histTileBundle.standard.on('tileerror', () => {
                        errCount += 1;
                        if (errCount >= 3 && !histUsingStdFallback && histMap && histMap.hasLayer(histTileBundle.standard)) {
                            histUsingStdFallback = true;
                            histMap.removeLayer(histTileBundle.standard);
                            histMap.addLayer(histTileBundle.standardFallback);
                        }
                    });
                }
            }
            histLayerGroup = L.layerGroup().addTo(histMap);
            applyHistBaseLayer(histBaseLayer);
            if (typeof ResizeObserver === 'function') {
                let resizeTimer = null;
                const ro = new ResizeObserver(() => {
                    clearTimeout(resizeTimer);
                    resizeTimer = setTimeout(() => invalidateHistoryMapSize(true), 60);
                });
                ro.observe(el);
            }
        }
        return histMap;
    }

    function fitHistRouteBounds() {
        if (!histMap || !lastBounds) return;
        try {
            if (lastBounds.type === 'single') {
                histMap.setView(lastBounds.coord, 16, { animate: false });
            } else if (lastBounds.bounds && (typeof lastBounds.bounds.isValid !== 'function' || lastBounds.bounds.isValid())) {
                histMap.fitBounds(lastBounds.bounds, {
                    paddingTopLeft: [38, 38],
                    paddingBottomRight: [38, 52],
                    maxZoom: 17,
                    animate: false
                });
            }
        } catch (_) {
            // Ignore fitBounds if container size is zero during teardown
        }
    }

    function invalidateHistoryMapSize(shouldFit = false) {
        const panel = document.getElementById('history-detail-panel');
        const mapWrap = document.getElementById('hist-route-map-wrap');
        if (!histMap || !panel || panel.classList.contains('hidden') || !mapWrap || mapWrap.classList.contains('hidden')) return;
        try {
            histMap.invalidateSize({ animate: false });
            if (shouldFit) fitHistRouteBounds();
        } catch (_) {
            // Safe no-op in unmounted DOM
        }
    }

    function updatePlaybackUi() {
        const { formatLocalTime, fmtAlt } = global.MedicopterUIHelpers;
        const bar = document.getElementById('hist-playback-bar');
        const toggleBtn = document.getElementById('btn-hist-playback-toggle');
        const iconEl = document.getElementById('hist-playback-icon');
        const lblEl = document.getElementById('hist-playback-label');
        const slider = document.getElementById('hist-playback-slider');
        const readoutEl = document.getElementById('hist-playback-readout');

        if (!bar || currentRoutePoints.length < 2) {
            if (bar) bar.classList.add('hidden');
            return;
        }
        bar.classList.remove('hidden');

        if (playbackIndex >= currentRoutePoints.length) playbackIndex = currentRoutePoints.length - 1;
        if (playbackIndex < 0) playbackIndex = 0;

        const pt = currentRoutePoints[playbackIndex];
        if (iconEl) iconEl.textContent = playbackPlaying ? 'pause' : 'play_arrow';
        if (lblEl) {
            lblEl.textContent = playbackPlaying
                ? trHelper('hist.playback.pause', 'Pause')
                : trHelper('hist.playback.play', 'Play');
        }
        if (toggleBtn) toggleBtn.setAttribute('aria-pressed', playbackPlaying ? 'true' : 'false');

        if (slider) {
            slider.min = '0';
            slider.max = String(currentRoutePoints.length - 1);
            slider.value = String(playbackIndex);
        }

        if (pt && readoutEl) {
            const tsLabel = formatLocalTime(pt.timestamp || pt.timestampMs, 'N/A');
            const altLabel = typeof pt.altitude === 'number' ? fmtAlt(pt.altitude, lastRenderUnits) : trHelper('common.unavailable', 'Unavailable');
            readoutEl.textContent = trHelper(
                'hist.playback.readout',
                'Point {{idx}}/{{total}} · {{time}} · Alt: {{alt}}',
                {
                    idx: playbackIndex + 1,
                    total: currentRoutePoints.length,
                    time: tsLabel,
                    alt: altLabel
                }
            );
        }

        if (histMap && histLayerGroup && pt) {
            if (!playbackMarker) {
                playbackMarker = L.marker([pt.lat, pt.lng], {
                    icon: createRouteEndpointIcon('playback', 'UAV'),
                    zIndexOffset: 200
                }).addTo(histLayerGroup);
            } else {
                playbackMarker.setLatLng([pt.lat, pt.lng]);
            }
        }
    }

    function stopPlayback({ resetIndex = false } = {}) {
        if (playbackTimer) {
            clearTimeout(playbackTimer);
            playbackTimer = null;
        }
        playbackPlaying = false;
        if (resetIndex) playbackIndex = 0;
        updatePlaybackUi();
    }

    function scheduleNextPlaybackStep() {
        if (!playbackPlaying || currentRoutePoints.length < 2) return;
        if (playbackIndex >= currentRoutePoints.length - 1) {
            playbackPlaying = false;
            updatePlaybackUi();
            return;
        }
        const cur = currentRoutePoints[playbackIndex];
        const next = currentRoutePoints[playbackIndex + 1];
        const curMs = typeof cur.timestampMs === 'number' ? cur.timestampMs : Date.parse(cur.timestamp);
        const nextMs = typeof next.timestampMs === 'number' ? next.timestampMs : Date.parse(next.timestamp);
        let delayMs = 600;
        if (Number.isFinite(curMs) && Number.isFinite(nextMs) && nextMs > curMs) {
            delayMs = Math.min(1800, Math.max(180, nextMs - curMs));
        }
        playbackTimer = setTimeout(() => {
            playbackTimer = null;
            if (!playbackPlaying) return;
            playbackIndex = Math.min(currentRoutePoints.length - 1, playbackIndex + 1);
            updatePlaybackUi();
            if (playbackIndex < currentRoutePoints.length - 1) {
                scheduleNextPlaybackStep();
            } else {
                playbackPlaying = false;
                updatePlaybackUi();
            }
        }, delayMs);
    }

    function toggleHistoryPlayback() {
        if (currentRoutePoints.length < 2) return;
        if (playbackPlaying) {
            stopPlayback({ resetIndex: false });
            return;
        }
        if (playbackIndex >= currentRoutePoints.length - 1) {
            playbackIndex = 0;
        }
        playbackPlaying = true;
        updatePlaybackUi();
        scheduleNextPlaybackStep();
    }

    function restartHistoryPlayback() {
        if (currentRoutePoints.length < 2) return;
        stopPlayback({ resetIndex: true });
        playbackPlaying = true;
        updatePlaybackUi();
        scheduleNextPlaybackStep();
    }

    function scrubHistoryPlayback(indexValue) {
        if (currentRoutePoints.length < 2) return;
        const num = Number(indexValue);
        if (!Number.isFinite(num)) return;
        stopPlayback({ resetIndex: false });
        playbackIndex = Math.max(0, Math.min(currentRoutePoints.length - 1, Math.round(num)));
        updatePlaybackUi();
    }

    function clearHistMapRoute() {
        if (playbackTimer) {
            clearTimeout(playbackTimer);
            playbackTimer = null;
        }
        playbackPlaying = false;
        playbackIndex = 0;
        playbackMarker = null;
        currentRoutePoints = [];
        lastBounds = null;
        renderedRouteKey = '';
        if (histLayerGroup && typeof histLayerGroup.clearLayers === 'function') {
            histLayerGroup.clearLayers();
        }
    }

    function cleanupHistoryRouteViewer() {
        clearHistMapRoute();
    }

    function drawHistRouteOnMap(routeData, flightId, snap) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const points = routeData.points;
        const first = points[0] || {};
        const last = points[points.length - 1] || {};
        const units = snap && snap.settings ? snap.settings.units : 'metric';
        lastRenderUnits = units;
        const nextKey = `${flightId}|${points.length}|${first.lat ?? ''},${first.lng ?? ''}|${last.lat ?? ''},${last.lng ?? ''}|${last.timestampMs ?? ''}`;

        if (nextKey === renderedRouteKey && histMap) {
            updatePlaybackUi();
            return;
        }

        // Critical isolation: ALWAYS clear prior mission route layers before drawing the new route
        clearHistMapRoute();
        currentRoutePoints = points;
        renderedRouteKey = nextKey;

        const defaultLayer = snap && snap.settings ? snap.settings.mapDefaultLayer : 'satellite';
        const mapInst = ensureHistMapInitialized(defaultLayer);
        if (!mapInst || !histLayerGroup || !points.length) {
            updatePlaybackUi();
            return;
        }

        const latLngs = points.map((p) => [p.lat, p.lng]);

        if (latLngs.length >= 2) {
            L.polyline(latLngs, {
                color: '#2563EB',
                weight: 3.5,
                opacity: 0.92,
                lineJoin: 'round',
                className: 'mc-hist-route-polyline'
            }).addTo(histLayerGroup);
        }

        if (points.length >= 3) {
            const maxMarkers = 120;
            const step = points.length > maxMarkers ? Math.ceil((points.length - 2) / maxMarkers) : 1;
            for (let i = 1; i < points.length - 1; i += step) {
                const pt = points[i];
                const cm = L.circleMarker([pt.lat, pt.lng], {
                    radius: 4,
                    color: '#FFFFFF',
                    weight: 1.5,
                    fillColor: '#2563EB',
                    fillOpacity: 0.9,
                    className: 'mc-hist-route-pt'
                }).addTo(histLayerGroup);
                const ptTime = formatLocalTime(pt.timestamp || pt.timestampMs, 'N/A');
                const ptAlt = typeof pt.altitude === 'number' ? fmtAlt(pt.altitude, units) : 'N/A';
                const ptSpd = typeof pt.groundSpeed === 'number' ? fmtSpeed(pt.groundSpeed, units) : 'N/A';
                cm.bindPopup(
                    `<div class="mc-caption-label leading-5"><strong>Point #${i + 1}</strong><br>${escapeHtml(pt.lat.toFixed(5))}, ${escapeHtml(pt.lng.toFixed(5))}<br>${escapeHtml(ptTime)} · Alt: ${escapeHtml(ptAlt)} · Spd: ${escapeHtml(ptSpd)}</div>`
                );
            }
        }

        const startPt = points[0];
        const startMarker = L.marker([startPt.lat, startPt.lng], {
            icon: createRouteEndpointIcon('start', trHelper('hist.legendStart', 'Start')),
            zIndexOffset: 100
        }).addTo(histLayerGroup);
        startMarker.bindPopup(
            `<div class="mc-caption-label leading-5"><strong style="color:#16A34A;">${escapeHtml(trHelper('hist.legendStart', 'Start'))}</strong><br>${escapeHtml(startPt.lat.toFixed(5))}, ${escapeHtml(startPt.lng.toFixed(5))}<br>${escapeHtml(formatLocalTime(startPt.timestamp || startPt.timestampMs, 'N/A'))}</div>`
        );

        if (points.length >= 2) {
            const endPt = points[points.length - 1];
            const endMarker = L.marker([endPt.lat, endPt.lng], {
                icon: createRouteEndpointIcon('end', trHelper('hist.legendEnd', 'End')),
                zIndexOffset: 120
            }).addTo(histLayerGroup);
            endMarker.bindPopup(
                `<div class="mc-caption-label leading-5"><strong style="color:#DC2626;">${escapeHtml(trHelper('hist.legendEnd', 'End'))}</strong><br>${escapeHtml(endPt.lat.toFixed(5))}, ${escapeHtml(endPt.lng.toFixed(5))}<br>${escapeHtml(formatLocalTime(endPt.timestamp || endPt.timestampMs, 'N/A'))}</div>`
            );
        }

        if (latLngs.length >= 2 && typeof L.latLngBounds === 'function') {
            lastBounds = { type: 'bounds', bounds: L.latLngBounds(latLngs) };
        } else {
            lastBounds = { type: 'single', coord: latLngs[0] };
        }
        fitHistRouteBounds();
        setTimeout(() => invalidateHistoryMapSize(true), 60);
        updatePlaybackUi();
    }

    function renderRouteMetricsGrid(selected, routeData, units) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed, fmtDistance, fmtDurationSec } = global.MedicopterUIHelpers;
        const container = document.getElementById('hist-route-metrics');
        if (!container) return;

        const unavail = trHelper('common.unavailable', 'Unavailable');
        const missionLabel = routeData.missionTitle
            ? `${routeData.missionCode} — ${routeData.missionTitle}`
            : routeData.missionCode;
        const rawDate = selected.startedAt || selected.endedAt || selected.dateTime;
        let dateStr = unavail;
        if (rawDate) {
            const d = new Date(rawDate);
            dateStr = !Number.isNaN(d.getTime()) ? d.toLocaleDateString() : String(rawDate);
        }

        const startText = routeData.startPoint
            ? `${routeData.startPoint.lat.toFixed(5)}, ${routeData.startPoint.lng.toFixed(5)}`
            : unavail;
        const startSub = routeData.startPoint
            ? formatLocalTime(routeData.startPoint.timestamp || routeData.startPoint.timestampMs, '')
            : '';

        const endText = routeData.endPoint
            ? `${routeData.endPoint.lat.toFixed(5)}, ${routeData.endPoint.lng.toFixed(5)}`
            : unavail;
        const endSub = routeData.endPoint
            ? formatLocalTime(routeData.endPoint.timestamp || routeData.endPoint.timestampMs, '')
            : '';

        const durFormatted = routeData.durationSec !== null && fmtDurationSec
            ? fmtDurationSec(routeData.durationSec)
            : unavail;
        const distFormatted = routeData.distanceMeters !== null && routeData.pointCount >= 2 && fmtDistance
            ? fmtDistance(routeData.distanceMeters, units)
            : unavail;
        const maxAltFormatted = routeData.maxAltitude !== null ? fmtAlt(routeData.maxAltitude, units) : unavail;
        const maxSpdFormatted = routeData.maxSpeed !== null ? fmtSpeed(routeData.maxSpeed, units) : unavail;

        const cards = [
            { label: trHelper('hist.metric.mission', 'Mission'), value: missionLabel, sub: selected.destination || '', tech: true },
            { label: trHelper('hist.metric.date', 'Mission Date'), value: dateStr, sub: `${formatLocalTime(selected.startedAt, selected.startTime || '')} – ${formatLocalTime(selected.endedAt, selected.endTime || '')}`, tech: false },
            { label: trHelper('hist.metric.startCoord', 'Starting Coordinates'), value: startText, sub: startSub, tech: true },
            { label: trHelper('hist.metric.endCoord', 'Ending Coordinates'), value: endText, sub: endSub, tech: true },
            { label: trHelper('hist.metric.duration', 'Total Flight Duration'), value: durFormatted, sub: routeData.durationSec !== null ? `${routeData.durationSec}s` : '', tech: true },
            { label: trHelper('hist.metric.distance', 'Actual Distance Travelled'), value: distFormatted, sub: routeData.distanceMeters !== null && routeData.pointCount >= 2 ? `${routeData.distanceMeters} m` : '', tech: true },
            { label: trHelper('hist.metric.maxAlt', 'Max Recorded Altitude'), value: maxAltFormatted, sub: '', tech: true },
            { label: trHelper('hist.metric.maxSpd', 'Max Recorded Speed'), value: maxSpdFormatted, sub: '', tech: true },
            { label: trHelper('hist.metric.points', 'Valid GPS Points'), value: String(routeData.pointCount), sub: '', tech: true }
        ];

        container.innerHTML = cards
            .map(
                (c) => `<div class="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] px-3 py-2.5 min-w-0">
                    <div class="mc-caption-label text-[#64748B] truncate">${escapeHtml(c.label)}</div>
                    <div class="${c.tech ? 'mc-tech-value' : 'mc-body-text'} font-semibold text-[#1E293B] mt-0.5 break-words tabular-nums">${escapeHtml(c.value)}</div>
                    ${c.sub ? `<div class="mc-caption-label text-[#64748B] mt-0.5 truncate">${escapeHtml(c.sub)}</div>` : ''}
                </div>`
            )
            .join('');
    }

    function renderHistoryPage(snap, filterState = {}) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const { selectedFlightId, loadedRouteFlight, loadingRoute, routeError } = filterState;
        const u = snap.settings.units;
        lastRenderUnits = u;

        const localizeOutcome = (outcome) => {
            if (outcome === 'Confirmed RTL & Disarm') return trHelper('hist.outcome.rtl', outcome);
            if (outcome === 'Confirmed Landing / Disarm') return trHelper('hist.outcome.land', outcome);
            if (outcome === 'Mission Completed') return trHelper('hist.outcome.completed', outcome);
            if (outcome === 'Mission Cancelled') return trHelper('hist.outcome.cancelled', outcome);
            return outcome;
        };
        const localizeStorage = (st) => {
            if (!st || st === 'Local Browser Storage') return trHelper('hist.filter.local', 'Local Browser Storage');
            return st;
        };

        const list = getFilteredFlights(snap.flightHistory, filterState);
        const tbody = document.getElementById('history-table-body');
        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center mc-body-text text-[#64748B]">${escapeHtml(trHelper('hist.empty', 'No flight records.'))}</td></tr>`;
        } else {
            tbody.innerHTML = list
                .map((f) => {
                    const startLocal = formatLocalTime(f.startedAt, f.startTime || f.dateTime);
                    const endLocal = formatLocalTime(f.endedAt, f.endTime || '');
                    const isSelected = Boolean(selectedFlightId && String(f.flightId) === String(selectedFlightId));
                    const missionCaption = f.missionTitle
                        ? `${f.missionCode || 'Unassigned'} · ${f.missionTitle}`
                        : (f.missionCode && f.missionCode !== 'Unassigned' ? f.missionCode : '');
                    const outcomeIsCancelled = String(f.outcome || '').toLowerCase().includes('cancel');
                    const outcomePillCls = outcomeIsCancelled
                        ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                        : 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]';
                    return `<tr class="${isSelected ? 'bg-[#EFF6FF]/40' : 'hover:bg-[#F8FAFC]'} transition-colors">
                        <td class="px-4 py-3.5">
                            <div class="mc-tech-value font-semibold text-[#1E293B] whitespace-nowrap">${escapeHtml(f.flightId)}</div>
                            ${missionCaption ? `<div class="mc-caption-label text-[#64748B] truncate max-w-[200px]">${escapeHtml(missionCaption)}</div>` : ''}
                        </td>
                        <td class="px-4 py-3.5 text-[#64748B] whitespace-nowrap tabular-nums">${escapeHtml(startLocal)} → ${escapeHtml(endLocal)}</td>
                        <td class="px-4 py-3.5 mc-tech-value text-[#1E293B] whitespace-nowrap">${f.durationSec}s</td>
                        <td class="px-4 py-3.5 mc-tech-value text-[#1E293B] whitespace-nowrap">${escapeHtml(fmtAlt(f.maxAltitude, u))}</td>
                        <td class="px-4 py-3.5 mc-tech-value text-[#1E293B] whitespace-nowrap">${escapeHtml(fmtSpeed(f.maxSpeed, u))}</td>
                        <td class="px-4 py-3.5 whitespace-nowrap"><span class="mc-caption-label px-2 py-0.5 rounded-[6px] border ${outcomePillCls}">${escapeHtml(localizeOutcome(f.outcome))}</span> <span class="mc-supporting-text">(${escapeHtml(localizeStorage(f.storageType))})</span></td>
                        <td class="px-4 py-3.5 text-right whitespace-nowrap"><button type="button" data-flight-id="${escapeHtml(f.flightId)}" aria-expanded="${isSelected ? 'true' : 'false'}" class="mc-btn-compact h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] inline-flex items-center gap-1.5 transition-colors">${escapeHtml(trHelper('hist.viewFlightRoute', 'View Flight Route'))}</button></td>
                    </tr>`;
                })
                .join('');
        }

        const detailBox = document.getElementById('history-detail-panel');
        const idEl = document.getElementById('hist-det-id');
        const badgeEl = document.getElementById('hist-det-status-badge');
        const noticeEl = document.getElementById('hist-route-notice');
        const mapWrapEl = document.getElementById('hist-route-map-wrap');
        const metricsEl = document.getElementById('hist-route-metrics');
        const destEl = document.getElementById('hist-det-dest');
        const routeEl = document.getElementById('hist-det-route');
        const summaryEl = document.getElementById('hist-det-summary');

        const selected = selectedFlightId
            ? (Array.isArray(snap.flightHistory) ? snap.flightHistory : []).find((f) => String(f.flightId) === String(selectedFlightId))
            : null;

        if (selected && detailBox) {
            detailBox.classList.remove('hidden');
            detailBox.setAttribute('aria-hidden', 'false');

            const routeData = extractFlightRouteData(selected, loadedRouteFlight, snap);
            const missionDisplay = routeData.missionTitle
                ? `${routeData.missionCode} (${routeData.missionTitle})`
                : routeData.missionCode;
            if (idEl) {
                idEl.textContent = trHelper('hist.detMissionId', '{{id}} · Mission: {{mission}}', {
                    id: selected.flightId,
                    mission: missionDisplay
                });
            }

            if (badgeEl) {
                badgeEl.classList.remove('hidden');
                if (routeData.routeStatus === 'complete') {
                    badgeEl.textContent = trHelper('hist.routeStatus.complete', 'Recorded GPS Route');
                    badgeEl.className = 'mc-caption-label px-2.5 py-0.5 rounded-[6px] border whitespace-nowrap bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]';
                } else if (routeData.routeStatus === 'incomplete') {
                    badgeEl.textContent = trHelper('hist.routeStatus.incomplete', 'Incomplete Recording');
                    badgeEl.className = 'mc-caption-label px-2.5 py-0.5 rounded-[6px] border whitespace-nowrap bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]';
                } else {
                    badgeEl.textContent = trHelper('hist.routeStatus.none', 'No Route Recorded');
                    badgeEl.className = 'mc-caption-label px-2.5 py-0.5 rounded-[6px] border whitespace-nowrap bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]';
                }
            }

            if (loadingRoute && routeData.pointCount === 0) {
                if (noticeEl) {
                    noticeEl.textContent = trHelper('hist.routeLoading', 'Loading recorded GPS route...');
                    noticeEl.className = 'mc-body-text rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] px-3.5 py-2.5';
                }
                if (mapWrapEl) mapWrapEl.classList.add('hidden');
                clearHistMapRoute();
            } else if (routeError && routeData.pointCount === 0) {
                if (noticeEl) {
                    noticeEl.textContent = routeError;
                    noticeEl.className = 'mc-body-text rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] text-[#DC2626] px-3.5 py-2.5';
                }
                if (mapWrapEl) mapWrapEl.classList.add('hidden');
                clearHistMapRoute();
            } else if (routeData.pointCount === 0) {
                if (noticeEl) {
                    noticeEl.textContent = trHelper('hist.routeUnavailable', 'Route data is not available for this mission.');
                    noticeEl.className = 'mc-body-text rounded-[8px] border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] px-3.5 py-3';
                }
                if (mapWrapEl) mapWrapEl.classList.add('hidden');
                clearHistMapRoute();
            } else {
                if (noticeEl) {
                    if (routeData.routeStatus === 'incomplete') {
                        noticeEl.textContent = trHelper(
                            'hist.routeIncompleteMsg',
                            'Route recording is incomplete (GPS signal loss, temporary link dropout, or fewer than 2 continuous points). Displaying only valid recorded coordinates.'
                        );
                        noticeEl.className = 'mc-body-text rounded-[8px] border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] px-3.5 py-2.5';
                    } else {
                        noticeEl.textContent = '';
                        noticeEl.className = 'hidden';
                    }
                }
                if (mapWrapEl) mapWrapEl.classList.remove('hidden');
                drawHistRouteOnMap(routeData, selected.flightId, snap);
            }

            renderRouteMetricsGrid(selected, routeData, u);

            if (destEl) destEl.textContent = `${selected.destination} (${localizeStorage(selected.storageType)})`;
            if (routeEl) {
                routeEl.textContent =
                    selected.waypoints && selected.waypoints.length
                        ? selected.waypoints.map((w) => w.label).join(' → ')
                        : trHelper('hist.noWaypoints', 'No route waypoints associated');
            }
            const selStart = formatLocalTime(selected.startedAt, selected.startTime || selected.dateTime);
            const selEnd = formatLocalTime(selected.endedAt, selected.endTime || 'N/A');
            if (summaryEl) {
                summaryEl.textContent = trHelper(
                    'hist.summaryLine',
                    'Window: {{start}} – {{end}} · Max Alt: {{alt}} · Max Speed: {{spd}} · Min Volt: {{volt}} V · Trail Pts: {{pts}}',
                    {
                        start: selStart,
                        end: selEnd,
                        alt: fmtAlt(selected.maxAltitude, u),
                        spd: fmtSpeed(selected.maxSpeed, u),
                        volt: selected.minVoltage ?? 'N/A',
                        pts: routeData.pointCount > 0 ? routeData.pointCount : (selected.trailPointsCount || 0)
                    }
                );
            }
        } else if (detailBox) {
            detailBox.classList.add('hidden');
            detailBox.setAttribute('aria-hidden', 'true');
            clearHistMapRoute();
            if (idEl) idEl.textContent = '';
            if (badgeEl) {
                badgeEl.textContent = '';
                badgeEl.className = 'hidden';
            }
            if (noticeEl) {
                noticeEl.textContent = '';
                noticeEl.className = 'hidden';
            }
            if (mapWrapEl) mapWrapEl.classList.add('hidden');
            if (metricsEl) metricsEl.innerHTML = '';
            if (destEl) destEl.textContent = '';
            if (routeEl) routeEl.textContent = '';
            if (summaryEl) summaryEl.textContent = '';
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.getFilteredFlights = getFilteredFlights;
    global.MedicopterPages.renderHistoryPage = renderHistoryPage;
    global.MedicopterPages.switchHistoryMapLayer = applyHistBaseLayer;
    global.MedicopterPages.fitHistoryRouteMap = fitHistRouteBounds;
    global.MedicopterPages.invalidateHistoryMapSize = invalidateHistoryMapSize;
    global.MedicopterPages.toggleHistoryPlayback = toggleHistoryPlayback;
    global.MedicopterPages.restartHistoryPlayback = restartHistoryPlayback;
    global.MedicopterPages.scrubHistoryPlayback = scrubHistoryPlayback;
    global.MedicopterPages.pauseHistoryPlayback = () => stopPlayback({ resetIndex: false });
    global.MedicopterPages.cleanupHistoryRouteViewer = cleanupHistoryRouteViewer;
})(window);
