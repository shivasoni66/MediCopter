/**
 * MEDICOPTER Main Application Controller, Hash Router & Shared Map Coordinator
 * Consumes solely validated live telemetry & operator configuration from TelemetryService.
 */
(function (global) {
    'use strict';

    const ROUTES = ['dashboard', 'gps', 'telemetry', 'missions', 'hardware', 'history', 'alerts', 'settings'];

    function initApp() {
        const telemetry = new global.MedicopterTelemetryService();
        const { escapeHtml, downloadFile } = global.MedicopterUIHelpers;
        const { toggleSidebar, renderHeaderAndChrome } = global.MedicopterChrome;
        const Pages = global.MedicopterPages;

        let currentRoute = 'dashboard';
        let latestSnap = telemetry.getLatestTelemetry();

        const historyState = { historySearch: '', historyFilter: 'all', selectedFlightId: null };
        const alertState = { alertFilter: 'all', selectedAlertId: null };
        let editingMissionId = null;

        // Shared Single Leaflet Map Instance (reparented between Dashboard & GPS page)
        const mapCardEl = document.getElementById('shared-map-card');
        const dashboardMapSlot = document.getElementById('dashboard-map-slot');
        const gpsMapSlot = document.getElementById('gps-map-slot');

        let map = null;
        let esriLayer = null;
        let stdLayer = null;
        let geofenceCircle = null;
        let plannedLine = null;
        let trailLine = null;
        let homeMarker = null;
        let targetMarker = null;
        let droneMarker = null;
        let droneImageFailed = false;
        let activeDroneImgEl = null;
        let activeDroneImgCleanup = null;
        let lastDroneIconKey = '';
        let followDrone = telemetry.getSettings().followDroneDefault;
        let setTargetMode = false;
        let hasCenteredOnHardwareGps = false;
        const mapOverlays = { route: true, trail: true, geofence: true };
        const DRONE_MARKER_IMAGE_PATH = './assets/images/aeron-actual-quadcopter-map-marker.png';

        function isFreshLiveHardwareTelemetry(snap) {
            const wsOpen = Boolean(
                snap && (
                    snap.wsStatusLabel === 'OPEN' ||
                    (snap.health && snap.health.connection && snap.health.connection.wsOpen) ||
                    snap.deviceWsOpen
                )
            );
            return Boolean(
                snap &&
                snap.isLiveGps &&
                !snap.isStale &&
                wsOpen &&
                snap.connectionState !== 'disconnected'
            );
        }

        function formatHeadingDisplay(snap) {
            if (!snap || typeof snap.heading !== 'number' || !Number.isFinite(snap.heading)) {
                return 'N/A';
            }
            const deg = Math.round(snap.heading);
            return snap.headingCompass ? `${deg}° (${snap.headingCompass})` : `${deg}°`;
        }

        function cleanupDroneMarkerHandlers() {
            if (typeof activeDroneImgCleanup === 'function') {
                activeDroneImgCleanup();
            }
            activeDroneImgCleanup = null;
            activeDroneImgEl = null;
        }

        function createDroneIcon(headingDeg, isLastKnownOrStale, options = {}) {
            const droneIdRaw = options.droneId || telemetry.getSettings().droneId || 'MEDICOPTER-01';
            const idTxt = escapeHtml(droneIdRaw);
            const badgeText = isLastKnownOrStale ? `${idTxt} (LAST KNOWN POSITION)` : idTxt;
            const useFallback = Boolean(options.forceFallback || droneImageFailed);
            const dotCls = isLastKnownOrStale ? 'medicopter-drone-status-dot--stale' : 'medicopter-drone-status-dot--live';
            const dotTitle = isLastKnownOrStale ? 'Stale / Last Known Position' : 'Live Telemetry';

            let innerVisualHtml;
            if (useFallback) {
                const deg = typeof headingDeg === 'number' && Number.isFinite(headingDeg) ? headingDeg : 0;
                const arrowCls = isLastKnownOrStale ? 'medicopter-drone-fallback-arrow--stale' : 'medicopter-drone-fallback-arrow--live';
                innerVisualHtml = `<div class="medicopter-drone-fallback-arrow ${arrowCls}" style="transform: rotate(${deg}deg)">
                    <span class="material-symbols-outlined text-[20px]">navigation</span>
                </div>`;
            } else {
                innerVisualHtml = `<img src="${DRONE_MARKER_IMAGE_PATH}" alt="${idTxt}" class="medicopter-drone-img" draggable="false" />`;
            }

            return L.divIcon({
                className: 'drone-marker-icon',
                html: `<div class="medicopter-drone-anchor" data-marker-mode="${useFallback ? 'fallback-arrow' : 'image'}" data-telemetry-status="${isLastKnownOrStale ? 'stale' : 'live'}">
                    <div class="medicopter-drone-badge">
                        ${innerVisualHtml}
                        <span class="medicopter-drone-status-dot ${dotCls}" title="${dotTitle}"></span>
                    </div>
                    <div class="medicopter-drone-label">
                        <span>${badgeText}</span>
                    </div>
                </div>`,
                iconSize: [0, 0],
                iconAnchor: [0, 0]
            });
        }

        function buildDronePopupHtml(snap, isLastKnownOrStale) {
            const idTxt = escapeHtml((snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01');
            const statusText = !isLastKnownOrStale
                ? 'Live Telemetry'
                : snap && snap.connectionState === 'disconnected'
                    ? 'Disconnected · Last Known'
                    : snap && snap.isStale
                        ? 'Stale · Last Known'
                        : 'Last Known Position';
            const statusColor = isLastKnownOrStale ? '#D97706' : '#16A34A';
            const hdgTxt = escapeHtml(formatHeadingDisplay(snap));
            const fixLabel = escapeHtml(`${(snap && snap.gpsFix) || 'No Fix'}${snap && typeof snap.satellites === 'number' ? ` · ${snap.satellites} sats` : ''}`);
            const coordArr = snap && snap.isLiveGps ? [snap.lat, snap.lng] : snap && snap.lastKnownCoord;
            const coordTxt = Array.isArray(coordArr) && coordArr.length === 2
                ? `${Number(coordArr[0]).toFixed(6)}, ${Number(coordArr[1]).toFixed(6)}`
                : 'N/A';

            return `<div class="text-[12px] text-[#1E293B] space-y-1 min-w-[180px]">
                <div class="flex items-center justify-between gap-2 pb-1 border-b border-[#E2E8F0]">
                    <span class="font-semibold">${idTxt}</span>
                    <span class="inline-flex items-center gap-1 font-medium text-[11px]" style="color:${statusColor}">
                        <span class="inline-block w-2 h-2 rounded-full" style="background:${statusColor}"></span>${escapeHtml(statusText)}
                    </span>
                </div>
                <div class="flex justify-between gap-3"><span class="text-[#64748B]">Heading</span><strong class="font-mono">${hdgTxt}</strong></div>
                <div class="flex justify-between gap-3"><span class="text-[#64748B]">GNSS</span><strong class="font-mono">${fixLabel}</strong></div>
                <div class="flex justify-between gap-3"><span class="text-[#64748B]">Position</span><span class="font-mono">${escapeHtml(coordTxt)}</span></div>
            </div>`;
        }

        function buildDroneTooltipText(snap, isLastKnownOrStale) {
            const idTxt = (snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01';
            const hdgTxt = formatHeadingDisplay(snap);
            const stateTxt = isLastKnownOrStale ? 'LAST KNOWN POSITION' : 'LIVE';
            return `${idTxt} · Heading ${hdgTxt} · ${stateTxt}`;
        }

        function attachDroneMarkerImageListeners(marker) {
            cleanupDroneMarkerHandlers();
            if (!marker || droneImageFailed || typeof marker.getElement !== 'function') return;
            const el = marker.getElement();
            const imgEl = el && typeof el.querySelector === 'function' ? el.querySelector('.medicopter-drone-img') : null;
            if (!imgEl) return;

            const switchToFallback = () => {
                if (droneImageFailed) return;
                droneImageFailed = true;
                cleanupDroneMarkerHandlers();
                lastDroneIconKey = '';
                if (droneMarker && map && map.hasLayer(droneMarker)) {
                    const isStale = !isFreshLiveHardwareTelemetry(latestSnap);
                    const droneId = (latestSnap && latestSnap.settings && latestSnap.settings.droneId) || telemetry.getSettings().droneId || 'MEDICOPTER-01';
                    droneMarker.setIcon(createDroneIcon(latestSnap && latestSnap.heading, isStale, { forceFallback: true, droneId }));
                }
            };

            if (imgEl.complete && imgEl.naturalWidth === 0) {
                switchToFallback();
                return;
            }

            const onLoad = () => { cleanupDroneMarkerHandlers(); };
            const onError = () => { switchToFallback(); };
            imgEl.addEventListener('load', onLoad);
            imgEl.addEventListener('error', onError);
            activeDroneImgEl = imgEl;
            activeDroneImgCleanup = () => {
                imgEl.removeEventListener('load', onLoad);
                imgEl.removeEventListener('error', onError);
            };
        }

        function createHomeIcon(label) {
            return L.divIcon({
                className: 'drone-marker-icon',
                html: `<div class="flex flex-col items-center -translate-x-1/2 -translate-y-1/2">
                    <div class="w-8 h-8 rounded-full bg-[#16A34A] text-white flex items-center justify-center font-bold text-xs ring-2 ring-white">H</div>
                    <span class="mt-1 px-2 py-0.5 rounded-[6px] bg-[#0F172A]/90 text-white font-medium text-[11px] whitespace-nowrap">${escapeHtml(label)}</span>
                </div>`,
                iconSize: [0, 0]
            });
        }

        function createTargetIcon(label) {
            return L.divIcon({
                className: 'drone-marker-icon',
                html: `<div class="flex flex-col items-center -translate-x-1/2 -translate-y-1/2">
                    <div class="relative w-8 h-8 rounded-full bg-[#DC2626] text-white flex items-center justify-center ring-2 ring-white">
                        <span class="material-symbols-outlined text-[18px]">local_hospital</span>
                    </div>
                    <span class="mt-1 px-2 py-0.5 rounded-[6px] bg-[#0F172A]/90 text-white font-medium text-[11px] whitespace-nowrap border-l-2 border-[#DC2626]">${escapeHtml(label)}</span>
                </div>`,
                iconSize: [0, 0]
            });
        }

        function setMapLayerButtons(layer) {
            const btnSat = document.getElementById('toggle-sat');
            const btnStd = document.getElementById('toggle-std');
            if (!btnSat || !btnStd) return;
            if (layer === 'satellite') {
                btnSat.className = 'h-7 px-2.5 rounded-[6px] bg-white text-[#1E293B] font-semibold border border-[#E2E8F0] transition-colors';
                btnStd.className = 'h-7 px-2.5 rounded-[6px] text-[#64748B] hover:text-[#1E293B] transition-colors';
            } else {
                btnStd.className = 'h-7 px-2.5 rounded-[6px] bg-white text-[#1E293B] font-semibold border border-[#E2E8F0] transition-colors';
                btnSat.className = 'h-7 px-2.5 rounded-[6px] text-[#64748B] hover:text-[#1E293B] transition-colors';
            }
        }

        function syncMissionSelectOptions(snap) {
            const sel = document.getElementById('map-mission-select');
            if (!sel) return;
            const activeId = snap.activeMissionId || '';
            const validMissions = snap.missions.filter((m) => m.status !== 'Cancelled');
            const opts = ['<option value="">No Target Selected</option>'];
            validMissions.forEach((m) => {
                opts.push(`<option value="${escapeHtml(m.id)}">${escapeHtml(m.id)}: ${escapeHtml(m.destinationName)}</option>`);
            });
            if (snap.target && !snap.activeMission) {
                const lbl = snap.target.isTemporary ? `Temp Pin (Not Saved): ${snap.target.name}` : snap.target.name;
                opts.push(`<option value="__custom__">${escapeHtml(lbl)}</option>`);
            }
            const nextHtml = opts.join('');
            if (sel.innerHTML !== nextHtml) {
                sel.innerHTML = nextHtml;
            }
            sel.value = activeId || (snap.target ? '__custom__' : '');
        }

        function syncMapOverlaysGeometry() {
            if (!map) return;
            const cfg = telemetry.getRouteConfig();

            // Operator-configured Home Base (only shown if genuinely configured)
            if (cfg.home) {
                if (!homeMarker) {
                    homeMarker = L.marker([cfg.home.lat, cfg.home.lng], { icon: createHomeIcon(cfg.home.name) });
                } else {
                    homeMarker.setLatLng([cfg.home.lat, cfg.home.lng]);
                    homeMarker.setIcon(createHomeIcon(cfg.home.name));
                }
                if (!map.hasLayer(homeMarker)) homeMarker.addTo(map);
            } else if (homeMarker && map.hasLayer(homeMarker)) {
                map.removeLayer(homeMarker);
            }

            // Operator-configured Geofence Boundary (only shown if Home + Geofence Radius configured)
            if (cfg.home && typeof cfg.geofenceRadiusM === 'number' && mapOverlays.geofence) {
                if (!geofenceCircle) {
                    geofenceCircle = L.circle([cfg.home.lat, cfg.home.lng], {
                        radius: cfg.geofenceRadiusM,
                        color: '#2563EB',
                        weight: 1.5,
                        dashArray: '6, 4',
                        fillColor: '#2563EB',
                        fillOpacity: 0.08
                    });
                } else {
                    geofenceCircle.setLatLng([cfg.home.lat, cfg.home.lng]);
                    geofenceCircle.setRadius(cfg.geofenceRadiusM);
                }
                if (!map.hasLayer(geofenceCircle)) geofenceCircle.addTo(map);
            } else if (geofenceCircle && map.hasLayer(geofenceCircle)) {
                map.removeLayer(geofenceCircle);
            }

            // Operator-created Mission / Target pin (only shown if genuinely configured)
            if (cfg.target) {
                if (!targetMarker) {
                    targetMarker = L.marker([cfg.target.lat, cfg.target.lng], { icon: createTargetIcon(cfg.target.name) });
                } else {
                    targetMarker.setLatLng([cfg.target.lat, cfg.target.lng]);
                    targetMarker.setIcon(createTargetIcon(cfg.target.name));
                }
                if (!map.hasLayer(targetMarker)) targetMarker.addTo(map);
            } else if (targetMarker && map.hasLayer(targetMarker)) {
                map.removeLayer(targetMarker);
            }

            // Planned Route Line (only when genuine waypoints >= 2 exist: e.g. Home -> Target)
            if (cfg.waypoints.length >= 2 && mapOverlays.route) {
                plannedLine.setLatLngs(cfg.waypoints.map((w) => [w.lat, w.lng]));
                if (!map.hasLayer(plannedLine)) plannedLine.addTo(map);
            } else if (plannedLine && map.hasLayer(plannedLine)) {
                map.removeLayer(plannedLine);
            }
        }

        function toggleSetTargetMode(force) {
            setTargetMode = force !== undefined ? force : !setTargetMode;
            const banner = document.getElementById('set-target-banner');
            const btn = document.getElementById('btn-set-target');
            if (banner) banner.classList.toggle('hidden', !setTargetMode);
            if (btn) {
                btn.className = setTargetMode
                    ? 'h-9 px-3 rounded-[8px] border border-[#DC2626] bg-[#FEF2F2] text-[#DC2626] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors'
                    : 'h-9 px-3 rounded-[8px] border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#1E293B] text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors';
            }
        }

        function initMapOnce() {
            if (map || typeof L === 'undefined') return;
            const home = telemetry.getHomeCoords();
            map = L.map('leaflet-map', {
                center: home ? [home.lat, home.lng] : [20, 0],
                zoom: home ? 14 : 2,
                zoomControl: false,
                attributionControl: false
            });

            esriLayer = L.tileLayer(
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                { maxZoom: 19 }
            );
            stdLayer = L.tileLayer(
                'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',
                { maxZoom: 19 }
            );

            const tileLoadEl = document.getElementById('map-tile-loading');
            const tileErrEl = document.getElementById('map-tile-error');
            const onTileLoading = () => { if (tileLoadEl) tileLoadEl.classList.remove('hidden'); };
            const onTileLoad = () => {
                if (tileLoadEl) tileLoadEl.classList.add('hidden');
                if (tileErrEl) tileErrEl.classList.add('hidden');
            };
            const onTileError = () => {
                if (tileLoadEl) tileLoadEl.classList.add('hidden');
                if (tileErrEl) tileErrEl.classList.remove('hidden');
            };
            esriLayer.on('loading', onTileLoading).on('load', onTileLoad).on('tileerror', onTileError);
            stdLayer.on('loading', onTileLoading).on('load', onTileLoad).on('tileerror', onTileError);

            if (telemetry.getSettings().mapDefaultLayer === 'standard') {
                stdLayer.addTo(map);
                setMapLayerButtons('standard');
            } else {
                esriLayer.addTo(map);
                setMapLayerButtons('satellite');
            }

            plannedLine = L.polyline([], {
                color: '#2563EB',
                weight: 3,
                dashArray: '6, 6',
                opacity: 0.9
            });

            trailLine = L.polyline([], {
                color: '#16A34A',
                weight: 3,
                opacity: 0.95
            }).addTo(map);

            // NOTE: droneMarker is NOT created here. It is created ONLY after genuine valid GPS coordinates + fix arrive.
            syncMapOverlaysGeometry();

            map.on('click', (e) => {
                if (!setTargetMode) return;
                telemetry.setTarget(e.latlng.lat, e.latlng.lng, `Operator Pin (${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)})`);
                syncMapOverlaysGeometry();
                toggleSetTargetMode(false);
            });
        }

        function updateMapStatusOverlay(snap) {
            const banner = document.getElementById('map-status-banner');
            if (!banner) return;

            let msg = null;
            let cls = 'bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A]';

            if (!snap.settings.socketUrl && !snap.settings.apiBaseUrl) {
                msg = 'Backend disconnected · Configure Render Backend URL in Settings';
                cls = 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
            } else if (snap.connectionState === 'connecting' || snap.connectionState === 'reconnecting') {
                msg = `Connecting to backend (${snap.backendHost})...`;
            } else if (snap.connectionState === 'disconnected') {
                msg = snap.lastKnownCoord
                    ? `Device ${snap.settings.droneId} offline · LAST KNOWN POSITION (${snap.lastKnownCoordAt || 'N/A'})`
                    : `Device ${snap.settings.droneId} offline · No GPS position received`;
                cls = 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
            } else if (snap.connectionState === 'stale') {
                msg = snap.lastKnownCoord
                    ? `GPS telemetry stale (>3.5s) · LAST KNOWN POSITION (${snap.lastKnownCoordAt || snap.lastPacketTimeStr})`
                    : 'GPS telemetry stale (>3.5s) · No valid GPS received';
            } else if (snap.connectionState === 'ws_connected_no_telemetry') {
                msg = `ESP32 (${snap.settings.droneId}) connected to cloud · Waiting for GPS data...`;
            } else if (!snap.isLiveGps) {
                msg = snap.lastKnownCoord
                    ? `GPS has no fix (${snap.satellites ?? 0} sats) · LAST KNOWN POSITION shown`
                    : `GPS has no fix (${snap.satellites ?? 0} sats · ${snap.gpsFix || 'No Fix'})`;
            } else if (snap.gpsQuality && (snap.gpsQuality.qualityLevel === 'poor' || snap.gpsQuality.qualityLevel === 'moderate')) {
                msg = `${snap.gpsFix} · ${snap.gpsQuality.qualityLabel} (${snap.satellites ?? 'N/A'} sats, HDOP ${typeof snap.hdop === 'number' ? snap.hdop.toFixed(2) : 'N/A'}) — Autonomous Readiness Blocked`;
            }

            if (msg) {
                banner.className = `absolute top-3 left-3 z-[450] px-3 py-1.5 rounded-[8px] text-[12px] font-semibold flex items-center gap-2 ${cls}`;
                banner.textContent = msg;
            } else {
                banner.className = 'hidden';
                banner.textContent = '';
            }
        }

        function upsertDroneMarker(coords, snap, isLastKnownOrStale) {
            const droneId = (snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01';
            const modeKey = droneImageFailed
                ? `fallback:${Math.round(typeof snap.heading === 'number' && Number.isFinite(snap.heading) ? snap.heading : 0)}`
                : 'image';
            const nextIconKey = `${droneId}|${isLastKnownOrStale ? 'stale' : 'live'}|${modeKey}`;
            const popupHtml = buildDronePopupHtml(snap, isLastKnownOrStale);
            const tooltipText = buildDroneTooltipText(snap, isLastKnownOrStale);

            if (!droneMarker) {
                droneMarker = L.marker(coords, {
                    icon: createDroneIcon(snap.heading, isLastKnownOrStale, { droneId }),
                    zIndexOffset: 500,
                    alt: droneId
                }).addTo(map);
                if (typeof droneMarker.on === 'function') {
                    droneMarker.on('remove', cleanupDroneMarkerHandlers);
                }
                if (typeof droneMarker.bindPopup === 'function') {
                    droneMarker.bindPopup(popupHtml);
                }
                if (typeof droneMarker.bindTooltip === 'function') {
                    droneMarker.bindTooltip(tooltipText, {
                        direction: 'top',
                        offset: [0, -30],
                        opacity: 0.96
                    });
                }
                lastDroneIconKey = nextIconKey;
                attachDroneMarkerImageListeners(droneMarker);
                return;
            }

            if (!map.hasLayer(droneMarker)) {
                droneMarker.addTo(map);
                lastDroneIconKey = '';
            }
            droneMarker.setLatLng(coords);
            if (nextIconKey !== lastDroneIconKey) {
                cleanupDroneMarkerHandlers();
                droneMarker.setIcon(createDroneIcon(snap.heading, isLastKnownOrStale, { droneId }));
                lastDroneIconKey = nextIconKey;
                attachDroneMarkerImageListeners(droneMarker);
            }
            if (typeof droneMarker.setPopupContent === 'function') {
                droneMarker.setPopupContent(popupHtml);
            }
            if (typeof droneMarker.setTooltipContent === 'function') {
                droneMarker.setTooltipContent(tooltipText);
            }
        }

        function renderMapUpdates(snap) {
            updateMapStatusOverlay(snap);
            syncMissionSelectOptions(snap);

            if (map) {
                syncMapOverlaysGeometry();
                if (snap.isLiveGps) {
                    const coords = [snap.lat, snap.lng];
                    upsertDroneMarker(coords, snap, !isFreshLiveHardwareTelemetry(snap));
                    if (mapOverlays.trail) trailLine.setLatLngs(snap.trail);

                    if (!hasCenteredOnHardwareGps) {
                        hasCenteredOnHardwareGps = true;
                        map.setView(coords, 17);
                    } else if (followDrone && (currentRoute === 'dashboard' || currentRoute === 'gps')) {
                        map.panTo(coords, { animate: true, duration: 0.35 });
                    }
                } else if (snap.lastKnownCoord) {
                    // Retain last known position ONLY with unmistakable LAST KNOWN POSITION label
                    upsertDroneMarker(snap.lastKnownCoord, snap, true);
                } else if (droneMarker && map.hasLayer(droneMarker)) {
                    cleanupDroneMarkerHandlers();
                    lastDroneIconKey = '';
                    map.removeLayer(droneMarker);
                }
            }
            Pages.renderGpsStrip(snap);
        }

        function parseRouteFromHash() {
            const raw = (global.location.hash || '').replace(/^#\/?/, '').split('?')[0].toLowerCase();
            return ROUTES.includes(raw) ? raw : 'dashboard';
        }

        function navigateTo(route) {
            if (!ROUTES.includes(route)) route = 'dashboard';
            if (global.location.hash !== `#/${route}`) {
                global.location.hash = `#/${route}`;
            } else {
                activateRoute(route);
            }
        }

        function activateRoute(route) {
            currentRoute = route;
            ROUTES.forEach((r) => {
                const pageEl = document.getElementById(`page-${r}`);
                if (pageEl) pageEl.classList.toggle('hidden', r !== route);
            });

            document.querySelectorAll('.nav-item').forEach((btn) => {
                const active = btn.dataset.route === route;
                btn.className = active
                    ? 'nav-item flex items-center justify-between px-3 h-10 rounded-[8px] bg-[#EFF6FF] text-[#2563EB] font-semibold transition-colors text-left w-full'
                    : 'nav-item flex items-center justify-between px-3 h-10 rounded-[8px] text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#1E293B] font-medium transition-colors text-left w-full';
                const icon = btn.querySelector('.material-symbols-outlined');
                if (icon) {
                    icon.className = active
                        ? 'material-symbols-outlined text-[20px] text-[#2563EB]'
                        : 'material-symbols-outlined text-[20px] text-[#64748B]';
                }
            });

            const viewport = document.getElementById('map-viewport');
            if (route === 'dashboard' && dashboardMapSlot && mapCardEl) {
                dashboardMapSlot.appendChild(mapCardEl);
                if (viewport) viewport.style.height = '420px';
                if (map) setTimeout(() => map.invalidateSize(), 60);
            } else if (route === 'gps' && gpsMapSlot && mapCardEl) {
                gpsMapSlot.appendChild(mapCardEl);
                if (viewport) viewport.style.height = '540px';
                if (map) setTimeout(() => map.invalidateSize(), 60);
            }

            if (global.innerWidth < 768) toggleSidebar(false);
            renderCurrentPage(latestSnap);
        }

        function renderCurrentPage(snap) {
            if (!snap) return;
            renderHeaderAndChrome(snap);
            if (currentRoute === 'dashboard') {
                Pages.renderDashboardPage(snap);
                renderMapUpdates(snap);
            } else if (currentRoute === 'gps') {
                renderMapUpdates(snap);
            } else if (currentRoute === 'telemetry') {
                Pages.renderTelemetryPage(snap);
            } else if (currentRoute === 'missions') {
                Pages.renderMissionsPage(snap, telemetry.getStages());
            } else if (currentRoute === 'hardware') {
                Pages.renderHardwarePage(snap);
            } else if (currentRoute === 'history') {
                Pages.renderHistoryPage(snap, historyState);
            } else if (currentRoute === 'alerts') {
                Pages.renderAlertsPage(snap, alertState);
            } else if (currentRoute === 'settings') {
                Pages.renderSettingsDiagnostics(snap);
            }
        }

        function bindAllHandlers() {
            document.querySelectorAll('.nav-item').forEach((btn) => {
                btn.addEventListener('click', () => navigateTo(btn.dataset.route));
            });
            document.getElementById('open-sidebar-btn').addEventListener('click', () => toggleSidebar(true));
            document.getElementById('close-sidebar-btn').addEventListener('click', () => toggleSidebar(false));
            document.getElementById('sidebar-backdrop').addEventListener('click', () => toggleSidebar(false));

            document.querySelectorAll('[data-goto]').forEach((el) => {
                el.addEventListener('click', () => navigateTo(el.dataset.goto));
            });

            document.getElementById('btn-alerts-shortcut').addEventListener('click', () => navigateTo('alerts'));

            const rtlModal = document.getElementById('rtl-modal');
            document.querySelectorAll('#open-rtl-modal-btn, .open-rtl-modal-btn').forEach((b) => {
                b.addEventListener('click', () => rtlModal.classList.remove('hidden'));
            });
            document.getElementById('close-modal-btn').addEventListener('click', () => rtlModal.classList.add('hidden'));
            document.getElementById('confirm-rtl-btn').addEventListener('click', () => {
                rtlModal.classList.add('hidden');
            });

            // Map toolbar controls
            document.getElementById('toggle-sat').addEventListener('click', () => {
                if (!map) return;
                if (!map.hasLayer(esriLayer)) map.addLayer(esriLayer);
                if (map.hasLayer(stdLayer)) map.removeLayer(stdLayer);
                setMapLayerButtons('satellite');
            });
            document.getElementById('toggle-std').addEventListener('click', () => {
                if (!map) return;
                if (!map.hasLayer(stdLayer)) map.addLayer(stdLayer);
                if (map.hasLayer(esriLayer)) map.removeLayer(esriLayer);
                setMapLayerButtons('standard');
            });
            document.getElementById('btn-center-drone').addEventListener('click', () => {
                const home = telemetry.getHomeCoords();
                const focusCoord =
                    latestSnap.isLiveGps
                        ? [latestSnap.lat, latestSnap.lng]
                        : latestSnap.lastKnownCoord
                        ? latestSnap.lastKnownCoord
                        : home
                        ? [home.lat, home.lng]
                        : null;
                if (map && focusCoord) {
                    map.flyTo(focusCoord, 16, { duration: 0.5 });
                }
            });
            const followBtn = document.getElementById('btn-follow-drone');
            const updateFollowBtnClass = () => {
                followBtn.className = followDrone
                    ? 'h-9 px-3 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors'
                    : 'h-9 px-3 rounded-[8px] border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#1E293B] text-[12px] font-medium inline-flex items-center gap-1.5 transition-colors';
            };
            updateFollowBtnClass();
            followBtn.addEventListener('click', () => {
                followDrone = !followDrone;
                updateFollowBtnClass();
            });
            document.getElementById('btn-zoom-in').addEventListener('click', () => map && map.zoomIn());
            document.getElementById('btn-zoom-out').addEventListener('click', () => map && map.zoomOut());
            document.getElementById('btn-set-target').addEventListener('click', () => toggleSetTargetMode());
            document.getElementById('btn-clear-target').addEventListener('click', () => {
                telemetry.clearTarget();
                syncMapOverlaysGeometry();
            });
            document.getElementById('map-mission-select').addEventListener('change', (e) => {
                const val = e.target.value;
                if (!val) {
                    telemetry.clearTarget();
                } else if (val !== '__custom__') {
                    telemetry.selectMission(val);
                    const m = telemetry.getLatestTelemetry().activeMission;
                    if (map && m) {
                        map.flyTo([m.lat, m.lng], 15, { duration: 0.5 });
                    }
                }
                syncMapOverlaysGeometry();
            });
            document.getElementById('toggle-layer-route').addEventListener('click', (e) => {
                mapOverlays.route = !mapOverlays.route;
                syncMapOverlaysGeometry();
                e.currentTarget.className = mapOverlays.route
                    ? 'h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] text-[12px] font-medium transition-colors'
                    : 'h-8 px-2.5 rounded-[6px] bg-white text-[#64748B] border border-[#E2E8F0] text-[12px] font-medium transition-colors';
            });
            document.getElementById('toggle-layer-trail').addEventListener('click', (e) => {
                mapOverlays.trail = !mapOverlays.trail;
                if (mapOverlays.trail && latestSnap && Array.isArray(latestSnap.trail)) {
                    trailLine.setLatLngs(latestSnap.trail);
                }
                if (map) mapOverlays.trail ? map.addLayer(trailLine) : map.removeLayer(trailLine);
                e.currentTarget.className = mapOverlays.trail
                    ? 'h-8 px-2.5 rounded-[6px] bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0] text-[12px] font-medium transition-colors'
                    : 'h-8 px-2.5 rounded-[6px] bg-white text-[#64748B] border border-[#E2E8F0] text-[12px] font-medium transition-colors';
            });
            document.getElementById('toggle-layer-corridor').addEventListener('click', (e) => {
                mapOverlays.geofence = !mapOverlays.geofence;
                syncMapOverlaysGeometry();
                e.currentTarget.className = mapOverlays.geofence
                    ? 'h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] text-[12px] font-medium transition-colors'
                    : 'h-8 px-2.5 rounded-[6px] bg-white text-[#64748B] border border-[#E2E8F0] text-[12px] font-medium transition-colors';
            });

            // Safety-locked flight command buttons (dispatch rejection in telemetry-only mode)
            document.getElementById('btn-start-mission').addEventListener('click', () => telemetry.sendCommand('START_MISSION'));
            document.getElementById('btn-pause-hold').addEventListener('click', () => telemetry.sendCommand('PAUSE_HOLD'));
            document.getElementById('btn-rth').addEventListener('click', () => telemetry.sendCommand('RTH'));
            document.getElementById('btn-estop').addEventListener('click', () => telemetry.sendCommand('EMERGENCY_STOP'));
            document.getElementById('btn-reset-mission').addEventListener('click', () => telemetry.sendCommand('RESET'));
            document.getElementById('btn-toggle-payload').addEventListener('click', () => telemetry.sendCommand('TOGGLE_PAYLOAD'));

            // Operator Mission Configuration CRUD (persisted to MongoDB via REST API when backend configured)
            const missionForm = document.getElementById('mission-form');
            const misFeedback = document.getElementById('mis-form-feedback');
            missionForm.addEventListener('submit', async (e) => {
                e.preventDefault();
                const title = document.getElementById('mis-input-title').value.trim();
                const destinationName = document.getElementById('mis-input-dest-name').value.trim();
                const lat = Number(document.getElementById('mis-input-lat').value);
                const lng = Number(document.getElementById('mis-input-lng').value);
                const payloadName = document.getElementById('mis-input-payload').value.trim();
                const priority = document.getElementById('mis-input-priority').value;

                if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
                    if (misFeedback) {
                        misFeedback.textContent = 'Enter valid latitude (-90 to 90) and longitude (-180 to 180).';
                        misFeedback.className = 'text-[12px] font-semibold text-[#DC2626] sm:col-span-2';
                    }
                    return;
                }
                if (misFeedback) misFeedback.textContent = '';

                if (editingMissionId) {
                    const updatedOk = await telemetry.editMission(editingMissionId, { title, destinationName, lat, lng, payloadName, priority });
                    if (!updatedOk && misFeedback) {
                        misFeedback.textContent = 'Failed to update mission (check backend & MongoDB status).';
                        misFeedback.className = 'text-[12px] font-semibold text-[#DC2626] sm:col-span-2';
                        return;
                    }
                    editingMissionId = null;
                    document.getElementById('mis-form-submit-btn').textContent = 'Save Mission Config';
                    document.getElementById('mis-form-cancel-edit').classList.add('hidden');
                } else {
                    const res = await telemetry.createMission({ title, destinationName, lat, lng, payloadName, priority });
                    if (res && !res.ok && misFeedback) {
                        misFeedback.textContent = res.error || 'Failed to save mission.';
                        misFeedback.className = 'text-[12px] font-semibold text-[#DC2626] sm:col-span-2';
                        return;
                    }
                }
                syncMapOverlaysGeometry();
                missionForm.reset();
            });

            const usePinBtn = document.getElementById('btn-use-map-pin');
            if (usePinBtn) {
                usePinBtn.addEventListener('click', () => {
                    const tgt = latestSnap && latestSnap.target;
                    if (!tgt) return;
                    document.getElementById('mis-input-dest-name').value = tgt.name || '';
                    document.getElementById('mis-input-lat').value = typeof tgt.lat === 'number' ? tgt.lat.toFixed(6) : '';
                    document.getElementById('mis-input-lng').value = typeof tgt.lng === 'number' ? tgt.lng.toFixed(6) : '';
                    const titleEl = document.getElementById('mis-input-title');
                    if (titleEl && !titleEl.value.trim()) titleEl.focus();
                });
            }

            document.getElementById('mis-form-cancel-edit').addEventListener('click', () => {
                editingMissionId = null;
                missionForm.reset();
                document.getElementById('mis-form-submit-btn').textContent = 'Save Mission Config';
                document.getElementById('mis-form-cancel-edit').classList.add('hidden');
                if (misFeedback) misFeedback.textContent = '';
            });

            document.getElementById('mis-list-container').addEventListener('click', async (e) => {
                const selId = e.target.getAttribute('data-select-mis');
                const editId = e.target.getAttribute('data-edit-mis');
                const cancelId = e.target.getAttribute('data-cancel-mis');
                if (selId) {
                    telemetry.selectMission(selId);
                    syncMapOverlaysGeometry();
                } else if (editId) {
                    const m = latestSnap.missions.find((x) => x.id === editId);
                    if (m && (m.status === 'Saved Config' || m.status === 'Pending')) {
                        editingMissionId = m.id;
                        document.getElementById('mis-input-title').value = m.title;
                        document.getElementById('mis-input-dest-name').value = m.destinationName;
                        document.getElementById('mis-input-lat').value = m.lat;
                        document.getElementById('mis-input-lng').value = m.lng;
                        document.getElementById('mis-input-payload').value = m.payloadName;
                        document.getElementById('mis-input-priority').value = m.priority;
                        document.getElementById('mis-form-submit-btn').textContent = `Save ${m.id}`;
                        document.getElementById('mis-form-cancel-edit').classList.remove('hidden');
                    }
                } else if (cancelId) {
                    if (global.confirm(`Delete/cancel mission configuration ${cancelId}?`)) {
                        const deletedOk = await telemetry.cancelMission(cancelId);
                        if (deletedOk && editingMissionId === cancelId) {
                            editingMissionId = null;
                            missionForm.reset();
                            document.getElementById('mis-form-submit-btn').textContent = 'Save Mission Config';
                            document.getElementById('mis-form-cancel-edit').classList.add('hidden');
                            if (misFeedback) misFeedback.textContent = '';
                        }
                        syncMapOverlaysGeometry();
                    }
                }
            });

            document.getElementById('btn-clear-log').addEventListener('click', () => telemetry.clearLogs());
            document.getElementById('btn-export-json').addEventListener('click', () => {
                downloadFile(`medicopter-telemetry-${Date.now()}.json`, JSON.stringify(latestSnap, null, 2), 'application/json');
            });
            document.getElementById('btn-export-csv').addEventListener('click', () => {
                const rows = [['Time', 'Stage', 'Message'], ...latestSnap.logs.map((l) => [l.time, l.stage, `"${l.message.replace(/"/g, '""')}"`])];
                downloadFile(`medicopter-mission-log-${Date.now()}.csv`, rows.map((r) => r.join(',')).join('\n'), 'text/csv');
            });

            // Flight history controls
            document.getElementById('history-search').addEventListener('input', (e) => {
                historyState.historySearch = e.target.value;
                Pages.renderHistoryPage(latestSnap, historyState);
            });
            document.getElementById('history-filter').addEventListener('change', (e) => {
                historyState.historyFilter = e.target.value;
                Pages.renderHistoryPage(latestSnap, historyState);
            });
            document.getElementById('history-table-body').addEventListener('click', (e) => {
                const fid = e.target.getAttribute('data-flight-id');
                if (fid) {
                    historyState.selectedFlightId = fid;
                    Pages.renderHistoryPage(latestSnap, historyState);
                }
            });
            document.getElementById('btn-export-history-csv').addEventListener('click', () => {
                const { formatLocalTime } = global.MedicopterUIHelpers;
                const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
                const filtered = typeof Pages.getFilteredFlights === 'function'
                    ? Pages.getFilteredFlights(latestSnap.flightHistory, historyState)
                    : latestSnap.flightHistory;
                const rows = [
                    ['Flight ID', 'Mission', 'Start Time', 'End Time', 'Duration(s)', 'MaxAlt(m)', 'MaxSpeed(m/s)', 'Outcome', 'Storage'],
                    ...filtered.map((f) => [
                        csvCell(f.flightId),
                        csvCell(f.missionCode),
                        csvCell(formatLocalTime(f.startedAt, f.startTime || f.dateTime)),
                        csvCell(formatLocalTime(f.endedAt, f.endTime || '')),
                        f.durationSec,
                        f.maxAltitude,
                        f.maxSpeed,
                        csvCell(f.outcome),
                        csvCell(f.storageType || 'Local Browser Storage')
                    ])
                ];
                downloadFile(`medicopter-flight-history-${Date.now()}.csv`, rows.map((r) => r.join(',')).join('\n'), 'text/csv');
            });

            // Alerts page controls
            document.querySelectorAll('.alert-filter-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    alertState.alertFilter = btn.dataset.filter;
                    Pages.renderAlertsPage(latestSnap, alertState);
                });
            });
            document.getElementById('btn-alerts-mark-all').addEventListener('click', () => telemetry.markAllAlertsRead());
            document.getElementById('alerts-page-list').addEventListener('click', (e) => {
                const readBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-read-alert]') : e.target;
                const detBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-detail-alert]') : e.target;
                const readId = readBtn && readBtn.getAttribute ? readBtn.getAttribute('data-read-alert') : null;
                const detId = detBtn && detBtn.getAttribute ? detBtn.getAttribute('data-detail-alert') : null;
                if (readId) telemetry.markAlertRead(readId);
                if (detId) {
                    alertState.selectedAlertId = detId;
                    telemetry.markAlertRead(alertState.selectedAlertId);
                    Pages.renderAlertsPage(latestSnap, alertState);
                }
            });

            const bannerSettingsBtn = document.getElementById('btn-banner-goto-settings');
            if (bannerSettingsBtn) {
                bannerSettingsBtn.addEventListener('click', () => {
                    navigateTo('settings');
                    setTimeout(() => {
                        const tokEl = document.getElementById('set-operator-token');
                        if (tokEl && typeof tokEl.focus === 'function') tokEl.focus();
                    }, 50);
                });
            }

            // Settings page controls
            Pages.syncSettingsForm(telemetry.getSettings());
            document.getElementById('settings-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const apiUrl = document.getElementById('set-api-url').value.trim().replace(/\/+$/, '');
                const socketUrl = document.getElementById('set-ws-url').value.trim().replace(/\/+$/, '');
                const fb = document.getElementById('settings-feedback');

                if (apiUrl && !/^https?:\/\//i.test(apiUrl)) {
                    fb.textContent = 'Invalid Backend API URL (must start with https:// or http://).';
                    fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    return;
                }
                if (socketUrl && !/^https?:\/\/|^wss?:\/\//i.test(socketUrl)) {
                    fb.textContent = 'Invalid Socket.IO URL (must start with https:// or http://).';
                    fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    return;
                }

                const hLatRaw = document.getElementById('set-home-lat').value.trim();
                const hLngRaw = document.getElementById('set-home-lng').value.trim();
                const geoRaw = document.getElementById('set-geofence-m').value.trim();
                const homeLat = hLatRaw === '' ? null : Number(hLatRaw);
                const homeLng = hLngRaw === '' ? null : Number(hLngRaw);
                const geofenceRadiusM = geoRaw === '' ? null : Number(geoRaw);

                if ((hLatRaw !== '' || hLngRaw !== '') && (!Number.isFinite(homeLat) || homeLat < -90 || homeLat > 90 || !Number.isFinite(homeLng) || homeLng < -180 || homeLng > 180)) {
                    fb.textContent = 'Invalid Home coordinates (Latitude -90..90, Longitude -180..180).';
                    fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    return;
                }

                const battCellsRaw = document.getElementById('set-battery-cells')?.value || '';
                const batteryCellCount = battCellsRaw ? Number(battCellsRaw) : null;
                const opTokenEl = document.getElementById('set-operator-token');
                const pendingOpToken = opTokenEl ? opTokenEl.value.trim() : '';

                hasCenteredOnHardwareGps = false;
                telemetry.saveSettings({
                    droneName: document.getElementById('set-drone-name').value.trim() || 'MEDICOPTER',
                    droneId: document.getElementById('set-drone-id').value.trim() || 'MEDICOPTER-01',
                    batteryCellCount,
                    apiBaseUrl: apiUrl,
                    socketUrl: socketUrl || apiUrl,
                    wsEndpoint: socketUrl || apiUrl,
                    homeName: document.getElementById('set-home-name').value.trim(),
                    homeLat,
                    homeLng,
                    geofenceRadiusM: Number.isFinite(geofenceRadiusM) ? geofenceRadiusM : null,
                    units: document.getElementById('set-units').value,
                    mapDefaultLayer: document.getElementById('set-map-layer').value,
                    followDroneDefault: document.getElementById('set-follow-default').checked,
                    notifyLowBattery: document.getElementById('set-notify-batt').checked,
                    notifyStale: document.getElementById('set-notify-stale').checked,
                    refreshMs: Number(document.getElementById('set-refresh-ms').value) || 500
                });
                Pages.syncSettingsForm(telemetry.getSettings());
                followDrone = telemetry.getSettings().followDroneDefault;
                updateFollowBtnClass();
                syncMapOverlaysGeometry();
                if (pendingOpToken) {
                    const authRes = await telemetry.loginOperator(pendingOpToken, apiUrl || socketUrl);
                    const authFb = document.getElementById('operator-auth-feedback');
                    if (authRes.ok) {
                        if (opTokenEl) opTokenEl.value = '';
                        if (authFb) {
                            authFb.textContent = `Session active${authRes.expiresAt ? ' (expires ' + new Date(authRes.expiresAt).toLocaleTimeString() + ')' : ''}.`;
                            authFb.className = 'text-[12px] font-semibold text-[#16A34A] mt-1.5';
                        }
                        fb.textContent = 'Settings saved and operator session authenticated.';
                        fb.className = 'text-[13px] font-semibold text-[#16A34A]';
                    } else {
                        if (authFb) {
                            authFb.textContent = authRes.error || 'Operator authentication failed.';
                            authFb.className = 'text-[12px] font-semibold text-[#DC2626] mt-1.5';
                        }
                        fb.textContent = `Settings saved, but sign-in failed: ${authRes.error || 'Unauthorized'}`;
                        fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    }
                } else {
                    fb.textContent = 'Settings saved and applied.';
                    fb.className = 'text-[13px] font-semibold text-[#16A34A]';
                }
                setTimeout(() => { fb.textContent = ''; }, 4000);
            });

            document.getElementById('btn-reset-settings').addEventListener('click', () => {
                if (!global.confirm('Reset all operator settings to production defaults?')) return;
                hasCenteredOnHardwareGps = false;
                telemetry.resetSettings();
                followDrone = telemetry.getSettings().followDroneDefault;
                updateFollowBtnClass();
                Pages.syncSettingsForm(telemetry.getSettings());
                syncMapOverlaysGeometry();
                const fb = document.getElementById('settings-feedback');
                fb.textContent = 'Settings reset to defaults.';
                fb.className = 'text-[13px] font-semibold text-[#2563EB]';
            });

            const testBtn = document.getElementById('btn-test-ws');
            testBtn.addEventListener('click', async () => {
                const fb = document.getElementById('settings-test-result');
                testBtn.disabled = true;
                testBtn.textContent = 'Testing...';
                fb.textContent = 'Testing backend REST & Socket.IO connectivity...';
                fb.className = 'text-[12px] font-medium text-[#2563EB] mt-1.5';
                const res = await telemetry.testConnection(
                    document.getElementById('set-ws-url').value,
                    document.getElementById('set-api-url').value
                );
                testBtn.disabled = false;
                testBtn.textContent = 'Test';
                fb.textContent = res.ok ? `Connected: ${res.message}` : `Failed: ${res.message}`;
                fb.className = res.ok
                    ? 'text-[12px] font-semibold text-[#16A34A] mt-1.5'
                    : 'text-[12px] font-semibold text-[#DC2626] mt-1.5';
            });

            const loginBtn = document.getElementById('btn-operator-login');
            const logoutBtn = document.getElementById('btn-operator-logout');
            if (loginBtn) {
                loginBtn.addEventListener('click', async () => {
                    const tokenInput = document.getElementById('set-operator-token');
                    const authFb = document.getElementById('operator-auth-feedback');
                    const apiInput = document.getElementById('set-api-url').value.trim() || document.getElementById('set-ws-url').value.trim();
                    loginBtn.disabled = true;
                    loginBtn.textContent = 'Signing in...';
                    if (authFb) {
                        authFb.textContent = 'Verifying operator credentials...';
                        authFb.className = 'text-[12px] font-medium text-[#2563EB] mt-1.5';
                    }
                    const res = await telemetry.loginOperator(tokenInput ? tokenInput.value : '', apiInput);
                    loginBtn.disabled = false;
                    loginBtn.textContent = 'Sign In';
                    if (res.ok) {
                        if (tokenInput) tokenInput.value = '';
                        if (authFb) {
                            authFb.textContent = `Session active${res.expiresAt ? ' (expires ' + new Date(res.expiresAt).toLocaleTimeString() + ')' : ''}.`;
                            authFb.className = 'text-[12px] font-semibold text-[#16A34A] mt-1.5';
                        }
                    } else if (authFb) {
                        authFb.textContent = res.error || 'Operator authentication failed.';
                        authFb.className = 'text-[12px] font-semibold text-[#DC2626] mt-1.5';
                    }
                });
            }
            if (logoutBtn) {
                logoutBtn.addEventListener('click', () => {
                    telemetry.logoutOperator();
                    const tokenInput = document.getElementById('set-operator-token');
                    const authFb = document.getElementById('operator-auth-feedback');
                    if (tokenInput) tokenInput.value = '';
                    if (authFb) {
                        authFb.textContent = 'Signed out. Operator session cleared.';
                        authFb.className = 'text-[12px] font-medium text-[#64748B] mt-1.5';
                    }
                });
            }

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    rtlModal.classList.add('hidden');
                    if (setTargetMode) toggleSetTargetMode(false);
                }
            });
        }

        global.addEventListener('hashchange', () => activateRoute(parseRouteFromHash()));
        global.addEventListener('beforeunload', cleanupDroneMarkerHandlers);
        initMapOnce();
        bindAllHandlers();
        telemetry.subscribe((snap) => {
            latestSnap = snap;
            renderCurrentPage(snap);
        });
        activateRoute(parseRouteFromHash());
        telemetry.start();
    }

    global.MedicopterApp = { init: initApp };
})(window);
