/**
 * MEDICOPTER Main Application Controller, Hash Router, Profile/Theme/Language Coordinator & Shared Map
 * Consumes solely validated live telemetry & operator configuration from TelemetryService.
 */
(function (global) {
    'use strict';

    const ROUTES = ['dashboard', 'gps', 'telemetry', 'missions', 'hardware', 'history', 'alerts', 'settings'];

    function initApp() {
        const telemetry = new global.MedicopterTelemetryService();
        const helpers = global.MedicopterUIHelpers || {};
        const escapeHtml = helpers.escapeHtml || ((v) => String(v ?? ''));
        const downloadFile = helpers.downloadFile || (() => { });
        const fmtDistance = helpers.fmtDistance || ((m) => (typeof m === 'number' && Number.isFinite(m) ? (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`) : 'N/A'));
        const t = helpers.t || ((k, _v, fb) => fb || k);
        const translateStatus = helpers.translateStatus || ((s) => String(s || ''));
        const { toggleSidebar, renderHeaderAndChrome } = global.MedicopterChrome;
        const Pages = global.MedicopterPages;
        const i18n = global.MedicopterI18n;

        if (i18n && typeof i18n.applyProfilePreferences === 'function') {
            i18n.applyProfilePreferences();
        }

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
        let stdFallbackLayer = null;
        let activeBaseLayer = 'satellite';
        let stdUsingOsmFallback = false;
        let stdTileErrorCount = 0;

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

        let resizeTimer = null;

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

        function onWindowUnload() {
            cleanupDroneMarkerHandlers();
            if (resizeTimer) clearTimeout(resizeTimer);
        }

        function getDroneTransformStyle(headingDeg) {
            const deg = typeof headingDeg === 'number' && Number.isFinite(headingDeg) ? Math.round(headingDeg) : 0;
            return `translate(-50%, -50%) rotate(${deg}deg)`;
        }

        function createDroneIcon(headingDeg, isLastKnownOrStale, options = {}) {
            const droneIdRaw = options.droneId || telemetry.getSettings().droneId || 'MEDICOPTER-01';
            const idTxt = escapeHtml(droneIdRaw);
            const useFallback = Boolean(options.forceFallback || droneImageFailed);
            const statusVal = isLastKnownOrStale ? 'stale' : 'live';
            const transformCss = getDroneTransformStyle(headingDeg);

            let html;
            if (useFallback) {
                const arrowCls = isLastKnownOrStale ? 'medicopter-drone-fallback-arrow--stale' : 'medicopter-drone-fallback-arrow--live';
                html = `<div class="medicopter-drone-fallback-arrow ${arrowCls}" data-marker-mode="fallback-arrow" data-telemetry-status="${statusVal}" style="transform: ${transformCss}" title="${idTxt}"><span class="material-symbols-outlined text-[24px]">navigation</span></div>`;
            } else {
                html = `<img src="${DRONE_MARKER_IMAGE_PATH}" alt="${idTxt}" class="medicopter-drone-img" data-marker-mode="image" data-telemetry-status="${statusVal}" style="transform: ${transformCss}" draggable="false" />`;
            }

            return L.divIcon({
                className: 'drone-marker-icon',
                html,
                iconSize: [0, 0],
                iconAnchor: [0, 0]
            });
        }

        function buildDronePopupHtml(snap, isLastKnownOrStale) {
            const idTxt = escapeHtml((snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01');
            const statusText = !isLastKnownOrStale
                ? translateStatus('Live Hardware')
                : snap && snap.connectionState === 'disconnected'
                    ? `${translateStatus('Offline')} · Last Known`
                    : snap && snap.isStale
                        ? `${translateStatus('Stale')} · Last Known`
                        : 'Last Known Position';
            const statusColor = isLastKnownOrStale ? '#D97706' : '#16A34A';
            const hdgTxt = escapeHtml(formatHeadingDisplay(snap));
            const fixLabel = escapeHtml(`${(snap && snap.gpsFix) || 'No Fix'}${snap && typeof snap.satellites === 'number' ? ` · ${snap.satellites} sats` : ''}`);
            const coordArr = snap && snap.isLiveGps ? [snap.lat, snap.lng] : snap && snap.lastKnownCoord;
            const coordTxt = Array.isArray(coordArr) && coordArr.length === 2
                ? `${Number(coordArr[0]).toFixed(6)}, ${Number(coordArr[1]).toFixed(6)}`
                : 'N/A';

            return `<div class="text-[12px] space-y-1 min-w-[180px]" style="color: var(--text-primary)">
                <div class="flex items-center justify-between gap-2 pb-1 mc-border-b">
                    <span class="font-semibold">${idTxt}</span>
                    <span class="inline-flex items-center gap-1 font-medium text-[11px]" style="color:${statusColor}">
                        <span class="inline-block w-2 h-2 rounded-full" style="background:${statusColor}"></span>${escapeHtml(statusText)}
                    </span>
                </div>
                <div class="flex justify-between gap-3"><span style="color: var(--text-muted)">${escapeHtml(t('map.heading', {}, 'Heading'))}</span><strong class="mc-mono-num">${hdgTxt}</strong></div>
                <div class="flex justify-between gap-3"><span style="color: var(--text-muted)">GNSS</span><strong class="mc-mono-num">${fixLabel}</strong></div>
                <div class="flex justify-between gap-3"><span style="color: var(--text-muted)">${escapeHtml(t('common.coordinates', {}, 'Position'))}</span><span class="mc-mono-num">${escapeHtml(coordTxt)}</span></div>
            </div>`;
        }

        function buildDroneTooltipText(snap, isLastKnownOrStale) {
            const idTxt = (snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01';
            const hdgTxt = formatHeadingDisplay(snap);
            const stateTxt = isLastKnownOrStale ? 'LAST KNOWN POSITION' : 'LIVE';
            return `${idTxt} · ${hdgTxt} · ${stateTxt}`;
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
                    <div class="w-8 h-8 rounded-full bg-[#16A34A] text-white flex items-center justify-center font-bold text-xs ring-2 ring-white shadow-sm">H</div>
                    <span class="mt-1 px-2 py-0.5 rounded-[6px] bg-[#0F172A]/90 text-white font-medium text-[11px] whitespace-nowrap">${escapeHtml(label)}</span>
                </div>`,
                iconSize: [0, 0]
            });
        }

        function createTargetIcon(label) {
            return L.divIcon({
                className: 'drone-marker-icon',
                html: `<div class="flex flex-col items-center -translate-x-1/2 -translate-y-1/2">
                    <div class="relative w-8 h-8 rounded-full bg-[#DC2626] text-white flex items-center justify-center ring-2 ring-white shadow-sm">
                        <span class="material-symbols-outlined text-[18px]">local_hospital</span>
                    </div>
                    <span class="mt-1 px-2 py-0.5 rounded-[6px] bg-[#0F172A]/90 text-white font-medium text-[11px] whitespace-nowrap border-l-2 border-[#DC2626]">${escapeHtml(label)}</span>
                </div>`,
                iconSize: [0, 0]
            });
        }

        function setMapLayerButtons(layer) {
            activeBaseLayer = layer === 'standard' ? 'standard' : 'satellite';
            const btnSat = document.getElementById('toggle-sat');
            const btnStd = document.getElementById('toggle-std');
            const titleEl = document.getElementById('map-card-title');
            if (titleEl) {
                titleEl.textContent = activeBaseLayer === 'satellite'
                    ? t('map.satelliteTitle', {}, 'Satellite Map')
                    : t('map.standardTitle', {}, 'Standard Map');
            }
            if (!btnSat || !btnStd) return;
            if (activeBaseLayer === 'satellite') {
                btnSat.className = 'h-8 px-2.5 rounded-[6px] bg-white text-[#1E293B] font-semibold border border-[#E2E8F0] whitespace-nowrap transition-colors';
                btnStd.className = 'h-8 px-2.5 rounded-[6px] text-[#64748B] font-medium whitespace-nowrap transition-colors';
            } else {
                btnStd.className = 'h-8 px-2.5 rounded-[6px] bg-white text-[#1E293B] font-semibold border border-[#E2E8F0] whitespace-nowrap transition-colors';
                btnSat.className = 'h-8 px-2.5 rounded-[6px] text-[#64748B] font-medium whitespace-nowrap transition-colors';
            }
        }

        function switchBaseLayer(layer) {
            if (!map) {
                setMapLayerButtons(layer);
                return;
            }
            const next = layer === 'standard' ? 'standard' : 'satellite';
            if (next === 'satellite') {
                if (map.hasLayer(stdLayer)) map.removeLayer(stdLayer);
                if (stdFallbackLayer && map.hasLayer(stdFallbackLayer)) map.removeLayer(stdFallbackLayer);
                if (!map.hasLayer(esriLayer)) map.addLayer(esriLayer);
            } else {
                if (map.hasLayer(esriLayer)) map.removeLayer(esriLayer);
                const stdActive = stdUsingOsmFallback && stdFallbackLayer ? stdFallbackLayer : stdLayer;
                if (!map.hasLayer(stdActive)) map.addLayer(stdActive);
            }
            setMapLayerButtons(next);
            const tileErrEl = document.getElementById('map-tile-error');
            if (tileErrEl && next === 'satellite') tileErrEl.classList.add('hidden');
        }

        function syncMissionSelectOptions(snap) {
            const sel = document.getElementById('map-mission-select');
            if (!sel) return;
            const activeId = snap.activeMissionId || '';
            const validMissions = snap.missions.filter((m) => m.status !== 'Cancelled');
            const opts = [`<option value="">${escapeHtml(t('map.noTarget', {}, 'No Target Selected'))}</option>`];
            validMissions.forEach((m) => {
                opts.push(`<option value="${escapeHtml(m.id)}">${escapeHtml(m.id)}: ${escapeHtml(m.destinationName)}</option>`);
            });
            if (snap.target && !snap.activeMission) {
                const lbl = snap.target.isTemporary ? `Temp Pin: ${snap.target.name}` : snap.target.name;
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

            const isOutsideFence = Boolean(latestSnap && latestSnap.geofence && latestSnap.geofence.status === 'outside');
            const fenceColor = isOutsideFence ? '#DC2626' : '#2563EB';
            if (cfg.home && typeof cfg.geofenceRadiusM === 'number' && cfg.geofenceRadiusM >= 10 && mapOverlays.geofence) {
                if (!geofenceCircle) {
                    geofenceCircle = L.circle([cfg.home.lat, cfg.home.lng], {
                        radius: cfg.geofenceRadiusM,
                        color: fenceColor,
                        weight: isOutsideFence ? 2.5 : 1.75,
                        dashArray: '6, 4',
                        fillColor: fenceColor,
                        fillOpacity: isOutsideFence ? 0.14 : 0.08
                    });
                } else {
                    geofenceCircle.setLatLng([cfg.home.lat, cfg.home.lng]);
                    geofenceCircle.setRadius(cfg.geofenceRadiusM);
                    if (typeof geofenceCircle.setStyle === 'function') {
                        geofenceCircle.setStyle({
                            color: fenceColor,
                            weight: isOutsideFence ? 2.5 : 1.75,
                            fillColor: fenceColor,
                            fillOpacity: isOutsideFence ? 0.14 : 0.08
                        });
                    }
                }
                if (!map.hasLayer(geofenceCircle)) geofenceCircle.addTo(map);
            } else if (geofenceCircle && map.hasLayer(geofenceCircle)) {
                map.removeLayer(geofenceCircle);
            }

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

            if (cfg.waypoints.length >= 2 && mapOverlays.route) {
                plannedLine.setLatLngs(cfg.waypoints.map((w) => [w.lat, w.lng]));
                if (!map.hasLayer(plannedLine)) plannedLine.addTo(map);
            } else if (plannedLine && map.hasLayer(plannedLine)) {
                map.removeLayer(plannedLine);
            }
        }

        function focusMapOnHomeOrGeofence() {
            if (!map) return;
            const cfg = telemetry.getRouteConfig();
            if (!cfg.home) return;
            if (geofenceCircle && map.hasLayer(geofenceCircle) && typeof geofenceCircle.getBounds === 'function') {
                try {
                    const bounds = geofenceCircle.getBounds();
                    if (bounds && typeof bounds.isValid === 'function' && bounds.isValid()) {
                        map.fitBounds(bounds.pad(0.25), { maxZoom: 17 });
                        return;
                    }
                } catch (_) { }
            }
            map.setView([cfg.home.lat, cfg.home.lng], 15);
        }

        function toggleSetTargetMode(force) {
            setTargetMode = force !== undefined ? force : !setTargetMode;
            const banner = document.getElementById('set-target-banner');
            const btn = document.getElementById('btn-set-target');
            if (banner) banner.classList.toggle('hidden', !setTargetMode);
            if (btn) {
                btn.className = setTargetMode
                    ? 'h-9 px-3 rounded-[8px] border border-[#DC2626] bg-[#FEF2F2] text-[#DC2626] text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors'
                    : 'h-9 px-3 rounded-[8px] mc-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap';
            }
        }

        function initMapOnce() {
            if (map || typeof L === 'undefined') return;
            const cfg = telemetry.getRouteConfig();
            const home = cfg.home;
            map = L.map('leaflet-map', {
                center: home ? [home.lat, home.lng] : [20.5937, 78.9629],
                zoom: home ? 15 : 4,
                zoomControl: false,
                attributionControl: true
            });
            if (map.attributionControl && typeof map.attributionControl.setPrefix === 'function') {
                map.attributionControl.setPrefix(false);
            }

            esriLayer = L.tileLayer(
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                {
                    maxZoom: 19,
                    attribution: '&copy; Esri, Maxar, Earthstar Geographics'
                }
            );
            stdLayer = L.tileLayer(
                'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png',
                {
                    subdomains: 'abcd',
                    maxZoom: 19,
                    attribution: '&copy; OpenStreetMap contributors &copy; CARTO'
                }
            );
            stdFallbackLayer = L.tileLayer(
                'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                {
                    maxZoom: 19,
                    attribution: '&copy; OpenStreetMap contributors'
                }
            );

            const tileLoadEl = document.getElementById('map-tile-loading');
            const tileErrEl = document.getElementById('map-tile-error');
            const onTileLoading = () => { if (tileLoadEl) tileLoadEl.classList.remove('hidden'); };
            const onTileLoad = (layerId) => () => {
                if (tileLoadEl) tileLoadEl.classList.add('hidden');
                if (layerId === 'std') stdTileErrorCount = 0;
                if (tileErrEl && !(layerId === 'fallback' && stdUsingOsmFallback)) {
                    tileErrEl.classList.add('hidden');
                }
            };
            const onStdTileError = () => {
                if (tileLoadEl) tileLoadEl.classList.add('hidden');
                stdTileErrorCount += 1;
                if (activeBaseLayer === 'standard' && !stdUsingOsmFallback && stdTileErrorCount >= 3) {
                    stdUsingOsmFallback = true;
                    if (map.hasLayer(stdLayer)) map.removeLayer(stdLayer);
                    if (!map.hasLayer(stdFallbackLayer)) map.addLayer(stdFallbackLayer);
                    if (tileErrEl) {
                        tileErrEl.textContent = t('map.stdFallbackOsm', {}, 'Standard map fallback active');
                        tileErrEl.classList.remove('hidden');
                    }
                }
            };
            const onOtherTileError = () => {
                if (tileLoadEl) tileLoadEl.classList.add('hidden');
                if (tileErrEl) tileErrEl.classList.remove('hidden');
            };

            esriLayer.on('loading', onTileLoading).on('load', onTileLoad('esri')).on('tileerror', onOtherTileError);
            stdLayer.on('loading', onTileLoading).on('load', onTileLoad('std')).on('tileerror', onStdTileError);
            stdFallbackLayer.on('loading', onTileLoading).on('load', onTileLoad('fallback')).on('tileerror', onOtherTileError);

            switchBaseLayer(telemetry.getSettings().mapDefaultLayer === 'standard' ? 'standard' : 'satellite');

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

            syncMapOverlaysGeometry();
            if (home && typeof cfg.geofenceRadiusM === 'number') {
                focusMapOnHomeOrGeofence();
            }

            map.on('click', (e) => {
                if (!setTargetMode) return;
                telemetry.setTarget(e.latlng.lat, e.latlng.lng, `Target (${e.latlng.lat.toFixed(4)}, ${e.latlng.lng.toFixed(4)})`);
                syncMapOverlaysGeometry();
                toggleSetTargetMode(false);
            });
        }

        function updateMapStatusOverlay(snap) {
            const banner = document.getElementById('map-status-banner');
            const gfBanner = document.getElementById('geofence-advisory-banner');
            const u = snap.settings.units;

            if (banner) {
                let msg = null;
                let cls = 'bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A]';

                if (snap.connectionState === 'disconnected') {
                    msg = snap.lastKnownCoord
                        ? t('map.showingLastKnown', { status: translateStatus('Offline') })
                        : t('map.waitingGps');
                    cls = 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
                } else if (snap.connectionState === 'stale') {
                    msg = snap.lastKnownCoord
                        ? t('map.showingLastKnown', { status: translateStatus('Stale') })
                        : t('gps.bannerStale', { sats: snap.satellites ?? 0, fix: snap.gpsFix || 'No Fix' });
                } else if (snap.connectionState === 'connecting' || snap.connectionState === 'reconnecting' || snap.connectionState === 'ws_connected_no_telemetry') {
                    msg = snap.geofence && snap.geofence.configured
                        ? t('map.waitingHomeConfigured', { radius: fmtDistance(snap.geofence.radiusM, u) })
                        : t('map.waitingGps');
                } else if (!snap.isLiveGps) {
                    msg = snap.lastKnownCoord
                        ? t('map.showingLastKnown', { status: translateStatus('No Fix') })
                        : t('gps.bannerNoFix', { sats: snap.satellites ?? 0 });
                } else if (snap.gpsQuality && (snap.gpsQuality.qualityLevel === 'poor' || snap.gpsQuality.qualityLevel === 'moderate')) {
                    msg = `${snap.gpsFix} · ${translateStatus(snap.gpsQuality.qualityLabel)} (${snap.satellites ?? 0} sats)`;
                }

                if (msg) {
                    banner.className = `absolute top-3 left-3 z-[450] px-3 py-1.5 rounded-[8px] text-[12px] font-medium flex items-center gap-2 max-w-[calc(100%-24px)] ${cls}`;
                    banner.textContent = msg;
                } else {
                    banner.className = 'hidden';
                    banner.textContent = '';
                }
            }

            if (gfBanner) {
                const gf = snap.geofence;
                if (!gf || !gf.configured) {
                    gfBanner.className = 'hidden';
                    gfBanner.innerHTML = '';
                } else if (gf.status === 'outside') {
                    const txt = t('geofence.outsideBanner', { dist: fmtDistance(gf.distanceM, u), limit: fmtDistance(gf.radiusM, u) });
                    gfBanner.className = 'px-4 py-2 mc-border-b text-[12px] font-semibold flex flex-wrap items-center justify-between gap-2 bg-[#FEF2F2] text-[#DC2626]';
                    gfBanner.innerHTML = `<span class="inline-flex items-center gap-1.5"><span class="material-symbols-outlined text-[16px]">warning</span><span>${escapeHtml(txt)}</span></span><span class="mc-mono-num">${escapeHtml(fmtDistance(gf.distanceM, u))}</span>`;
                } else if (gf.status === 'inside') {
                    const txt = t('geofence.insideBanner', { dist: fmtDistance(gf.distanceM, u), limit: fmtDistance(gf.radiusM, u) });
                    gfBanner.className = 'px-4 py-2 mc-border-b text-[12px] font-medium flex flex-wrap items-center justify-between gap-2 bg-[#F0FDF4] text-[#16A34A]';
                    gfBanner.innerHTML = `<span class="inline-flex items-center gap-1.5"><span class="material-symbols-outlined text-[16px]">verified_user</span><span>${escapeHtml(txt)}</span></span><span class="mc-mono-num">${escapeHtml(fmtDistance(gf.distanceM, u))}</span>`;
                } else {
                    const txt = t('geofence.gpsNotSetBanner', { home: `${gf.home.lat.toFixed(4)}, ${gf.home.lng.toFixed(4)}`, limit: fmtDistance(gf.radiusM, u) });
                    gfBanner.className = 'px-4 py-2 mc-border-b text-[12px] font-medium flex flex-wrap items-center justify-between gap-2 bg-[#EFF6FF] text-[#2563EB]';
                    gfBanner.textContent = txt;
                }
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
                        opacity: 0.96,
                        className: 'mc-drone-tooltip'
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
            } else if (!droneImageFailed && typeof droneMarker.getElement === 'function') {
                const el = droneMarker.getElement();
                const imgEl = el && typeof el.querySelector === 'function' ? el.querySelector('.medicopter-drone-img') : null;
                if (imgEl && imgEl.style) {
                    imgEl.style.transform = getDroneTransformStyle(snap.heading);
                }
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
                btn.classList.toggle('is-active', active);
                btn.classList.toggle('font-semibold', active);
                btn.classList.toggle('font-medium', !active);
            });

            const viewport = document.getElementById('map-viewport');
            if (route === 'dashboard' && dashboardMapSlot && mapCardEl) {
                mapCardEl.classList.remove('hidden');
                dashboardMapSlot.appendChild(mapCardEl);
                if (viewport) viewport.style.height = global.innerWidth < 640 ? '340px' : '420px';
                if (map) setTimeout(() => map.invalidateSize(), 60);
            } else if (route === 'gps' && gpsMapSlot && mapCardEl) {
                mapCardEl.classList.remove('hidden');
                gpsMapSlot.appendChild(mapCardEl);
                if (viewport) viewport.style.height = global.innerWidth < 640 ? '380px' : '540px';
                if (map) setTimeout(() => map.invalidateSize(), 60);
            } else if (mapCardEl) {
                mapCardEl.classList.add('hidden');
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

        function bindProfileModal() {
            const modal = document.getElementById('profile-modal');
            const openBtn = document.getElementById('profile-trigger-btn');
            const closeBtn = document.getElementById('profile-modal-close-btn');
            const cancelBtn = document.getElementById('prof-cancel-btn');
            const form = document.getElementById('profile-form');
            const nameInput = document.getElementById('prof-name-input');
            const initialsInput = document.getElementById('prof-initials-input');
            const roleInput = document.getElementById('prof-role-input');
            const prevAvatar = document.getElementById('prof-preview-avatar');
            const prevName = document.getElementById('prof-preview-name');
            const prevRole = document.getElementById('prof-preview-role');
            const mapLayerSelect = document.getElementById('prof-map-layer-select');
            const saveMsgEl = document.getElementById('profile-save-msg');
            if (!modal || !form || !i18n) return;

            let draft = i18n.getProfilePrefs();

            function updateChoiceButtonGroup(selector, attr, activeValue) {
                document.querySelectorAll(selector).forEach((btn) => {
                    const isMatch = btn.getAttribute(attr) === activeValue;
                    btn.classList.toggle('border-[#2563EB]', isMatch);
                    btn.classList.toggle('bg-[#EFF6FF]', isMatch);
                    btn.classList.toggle('text-[#2563EB]', isMatch);
                    btn.classList.toggle('font-semibold', isMatch);
                });
            }

            function syncModalPreview() {
                const name = String(nameInput.value || '').trim() || 'Operator';
                const role = String(roleInput.value || '').trim() || 'Ground Control';
                const init = i18n.deriveInitials(name, initialsInput.value);
                if (prevAvatar) prevAvatar.textContent = init;
                if (prevName) prevName.textContent = name;
                if (prevRole) prevRole.textContent = role;
            }

            function openProfileModal() {
                draft = i18n.getProfilePrefs();
                nameInput.value = draft.displayName;
                initialsInput.value = draft.initials;
                roleInput.value = draft.roleTitle;
                if (mapLayerSelect) mapLayerSelect.value = telemetry.getSettings().mapDefaultLayer || 'satellite';
                if (saveMsgEl) saveMsgEl.textContent = '';
                updateChoiceButtonGroup('[data-theme-choice]', 'data-theme-choice', draft.theme);
                updateChoiceButtonGroup('[data-lang-choice]', 'data-lang-choice', draft.language);
                updateChoiceButtonGroup('[data-density-choice]', 'data-density-choice', draft.density);
                syncModalPreview();
                modal.classList.remove('hidden');
            }

            function closeProfileModal() {
                modal.classList.add('hidden');
            }

            if (openBtn) openBtn.addEventListener('click', openProfileModal);
            if (closeBtn) closeBtn.addEventListener('click', closeProfileModal);
            if (cancelBtn) cancelBtn.addEventListener('click', closeProfileModal);
            modal.addEventListener('click', (e) => {
                if (e.target === modal) closeProfileModal();
            });

            [nameInput, initialsInput, roleInput].forEach((el) => {
                if (el) el.addEventListener('input', syncModalPreview);
            });

            document.querySelectorAll('[data-theme-choice]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    draft.theme = btn.getAttribute('data-theme-choice') || 'light';
                    updateChoiceButtonGroup('[data-theme-choice]', 'data-theme-choice', draft.theme);
                    i18n.saveProfilePrefs({ theme: draft.theme });
                });
            });

            document.querySelectorAll('[data-lang-choice]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    draft.language = btn.getAttribute('data-lang-choice') || 'en';
                    updateChoiceButtonGroup('[data-lang-choice]', 'data-lang-choice', draft.language);
                    i18n.saveProfilePrefs({ language: draft.language });
                    setMapLayerButtons(activeBaseLayer);
                    renderCurrentPage(latestSnap);
                });
            });

            document.querySelectorAll('[data-density-choice]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    draft.density = btn.getAttribute('data-density-choice') || 'comfortable';
                    updateChoiceButtonGroup('[data-density-choice]', 'data-density-choice', draft.density);
                    i18n.saveProfilePrefs({ density: draft.density });
                    if (map) setTimeout(() => map.invalidateSize(), 60);
                });
            });

            form.addEventListener('submit', (e) => {
                e.preventDefault();
                const saved = i18n.saveProfilePrefs({
                    displayName: nameInput.value,
                    initials: initialsInput.value,
                    roleTitle: roleInput.value,
                    theme: draft.theme,
                    language: draft.language,
                    density: draft.density
                });
                const chosenLayer = mapLayerSelect && mapLayerSelect.value === 'standard' ? 'standard' : 'satellite';
                if (telemetry.getSettings().mapDefaultLayer !== chosenLayer) {
                    telemetry.saveSettings({ mapDefaultLayer: chosenLayer });
                    Pages.syncSettingsForm(telemetry.getSettings());
                }
                switchBaseLayer(chosenLayer);
                syncModalPreview();
                renderCurrentPage(latestSnap);
                if (saveMsgEl) {
                    saveMsgEl.textContent = t('profile.saved', {}, 'Profile saved on this device.');
                    setTimeout(() => { saveMsgEl.textContent = ''; }, 3000);
                }
                draft = saved;
            });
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
                navigateTo('missions');
            });
            rtlModal.addEventListener('click', (e) => {
                if (e.target === rtlModal) rtlModal.classList.add('hidden');
            });

            bindProfileModal();

            // Telemetry quick metric/imperial switcher
            const btnMetric = document.getElementById('btn-tel-metric');
            const btnImp = document.getElementById('btn-tel-imperial');
            if (btnMetric) {
                btnMetric.addEventListener('click', () => {
                    telemetry.saveSettings({ units: 'metric' });
                    Pages.syncSettingsForm(telemetry.getSettings());
                    renderCurrentPage(telemetry.getLatestTelemetry());
                });
            }
            if (btnImp) {
                btnImp.addEventListener('click', () => {
                    telemetry.saveSettings({ units: 'imperial' });
                    Pages.syncSettingsForm(telemetry.getSettings());
                    renderCurrentPage(telemetry.getLatestTelemetry());
                });
            }

            // Map toolbar controls
            document.getElementById('toggle-sat').addEventListener('click', () => switchBaseLayer('satellite'));
            document.getElementById('toggle-std').addEventListener('click', () => switchBaseLayer('standard'));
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
                    ? 'h-9 px-3 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] text-[12px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors'
                    : 'h-9 px-3 rounded-[8px] mc-btn-secondary text-[12px] font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors';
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
                    ? 'h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] text-[12px] font-medium whitespace-nowrap transition-colors'
                    : 'h-8 px-2.5 rounded-[6px] mc-btn-secondary text-[12px] font-medium whitespace-nowrap transition-colors';
            });
            document.getElementById('toggle-layer-trail').addEventListener('click', (e) => {
                mapOverlays.trail = !mapOverlays.trail;
                if (mapOverlays.trail && latestSnap && Array.isArray(latestSnap.trail)) {
                    trailLine.setLatLngs(latestSnap.trail);
                }
                if (map) mapOverlays.trail ? map.addLayer(trailLine) : map.removeLayer(trailLine);
                e.currentTarget.className = mapOverlays.trail
                    ? 'h-8 px-2.5 rounded-[6px] bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0] text-[12px] font-medium whitespace-nowrap transition-colors'
                    : 'h-8 px-2.5 rounded-[6px] mc-btn-secondary text-[12px] font-medium whitespace-nowrap transition-colors';
            });
            document.getElementById('toggle-layer-corridor').addEventListener('click', (e) => {
                mapOverlays.geofence = !mapOverlays.geofence;
                syncMapOverlaysGeometry();
                e.currentTarget.className = mapOverlays.geofence
                    ? 'h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] text-[12px] font-medium whitespace-nowrap transition-colors'
                    : 'h-8 px-2.5 rounded-[6px] mc-btn-secondary text-[12px] font-medium whitespace-nowrap transition-colors';
            });

            // Safety-locked flight command buttons
            ['btn-start-mission', 'btn-pause-hold', 'btn-rth', 'btn-estop', 'btn-reset-mission', 'btn-toggle-payload'].forEach((id) => {
                const el = document.getElementById(id);
                if (!el) return;
                const cmdMap = {
                    'btn-start-mission': 'START_MISSION',
                    'btn-pause-hold': 'PAUSE_HOLD',
                    'btn-rth': 'RTH',
                    'btn-estop': 'EMERGENCY_STOP',
                    'btn-reset-mission': 'RESET',
                    'btn-toggle-payload': 'TOGGLE_PAYLOAD'
                };
                el.addEventListener('click', () => telemetry.sendCommand(cmdMap[id]));
            });

            // Mission CRUD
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
                        misFeedback.className = 'text-[12px] font-semibold text-[#DC2626]';
                    }
                    return;
                }
                if (misFeedback) misFeedback.textContent = '';

                if (editingMissionId) {
                    const updatedOk = await telemetry.editMission(editingMissionId, { title, destinationName, lat, lng, payloadName, priority });
                    if (!updatedOk && misFeedback) {
                        misFeedback.textContent = 'Failed to update mission.';
                        misFeedback.className = 'text-[12px] font-semibold text-[#DC2626]';
                        return;
                    }
                    editingMissionId = null;
                    document.getElementById('mis-form-submit-btn').textContent = t('missions.savePlan', {}, 'Save Mission Plan');
                    document.getElementById('mis-form-cancel-edit').classList.add('hidden');
                } else {
                    const res = await telemetry.createMission({ title, destinationName, lat, lng, payloadName, priority });
                    if (res && !res.ok && misFeedback) {
                        misFeedback.textContent = res.error || 'Failed to save mission.';
                        misFeedback.className = 'text-[12px] font-semibold text-[#DC2626]';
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
                document.getElementById('mis-form-submit-btn').textContent = t('missions.savePlan', {}, 'Save Mission Plan');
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
                        document.getElementById('mis-form-submit-btn').textContent = t('missions.updatePlan', {}, 'Update Mission Plan');
                        document.getElementById('mis-form-cancel-edit').classList.remove('hidden');
                    }
                } else if (cancelId) {
                    if (global.confirm(`Delete mission plan ${cancelId}?`)) {
                        const deletedOk = await telemetry.cancelMission(cancelId);
                        if (deletedOk && editingMissionId === cancelId) {
                            editingMissionId = null;
                            missionForm.reset();
                            document.getElementById('mis-form-submit-btn').textContent = t('missions.savePlan', {}, 'Save Mission Plan');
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
            const closeHistBtn = document.getElementById('btn-hist-det-close');
            if (closeHistBtn) {
                closeHistBtn.addEventListener('click', () => {
                    historyState.selectedFlightId = null;
                    Pages.renderHistoryPage(latestSnap, historyState);
                });
            }
            document.getElementById('btn-export-history-csv').addEventListener('click', () => {
                const { formatLocalTime } = global.MedicopterUIHelpers;
                const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
                const filtered = typeof Pages.getFilteredFlights === 'function'
                    ? Pages.getFilteredFlights(latestSnap.flightHistory, historyState)
                    : latestSnap.flightHistory;
                const rows = [
                    ['Flight ID', 'Mission', 'Start Time', 'End Time', 'Duration(s)', 'MaxAlt(m)', 'MaxSpeed(m/s)', 'Outcome'],
                    ...filtered.map((f) => [
                        csvCell(f.flightId),
                        csvCell(f.missionCode),
                        csvCell(formatLocalTime(f.startedAt, f.startTime || f.dateTime)),
                        csvCell(formatLocalTime(f.endedAt, f.endTime || '')),
                        f.durationSec,
                        f.maxAltitude,
                        f.maxSpeed,
                        csvCell(f.outcome)
                    ])
                ];
                downloadFile(`medicopter-flight-history-${Date.now()}.csv`, rows.map((r) => r.join(',')).join('\n'), 'text/csv');
            });

            // Alerts controls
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
            const closeAlertBtn = document.getElementById('btn-alert-det-close');
            if (closeAlertBtn) {
                closeAlertBtn.addEventListener('click', () => {
                    alertState.selectedAlertId = null;
                    Pages.renderAlertsPage(latestSnap, alertState);
                });
            }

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

            // Home & Geofence helper buttons
            const gfValidationEl = document.getElementById('geofence-validation-msg');
            const showGeofenceError = (msg) => {
                if (!gfValidationEl) return;
                if (msg) {
                    gfValidationEl.textContent = msg;
                    gfValidationEl.className = 'text-[12px] font-medium text-[#DC2626]';
                } else {
                    gfValidationEl.textContent = '';
                    gfValidationEl.className = 'hidden';
                }
            };

            const useDroneHomeBtn = document.getElementById('btn-use-drone-home');
            if (useDroneHomeBtn) {
                useDroneHomeBtn.addEventListener('click', () => {
                    const coord = latestSnap.isLiveGps
                        ? [latestSnap.lat, latestSnap.lng]
                        : latestSnap.lastKnownCoord;
                    if (!coord) return;
                    document.getElementById('set-home-lat').value = Number(coord[0]).toFixed(6);
                    document.getElementById('set-home-lng').value = Number(coord[1]).toFixed(6);
                    if (!document.getElementById('set-home-name').value.trim()) {
                        document.getElementById('set-home-name').value = 'Operator Base';
                    }
                    if (!document.getElementById('set-geofence-m').value.trim()) {
                        document.getElementById('set-geofence-m').value = '500';
                    }
                    showGeofenceError('');
                });
            }

            const clearGeofenceBtn = document.getElementById('btn-clear-geofence');
            if (clearGeofenceBtn) {
                clearGeofenceBtn.addEventListener('click', () => {
                    document.getElementById('set-home-name').value = '';
                    document.getElementById('set-home-lat').value = '';
                    document.getElementById('set-home-lng').value = '';
                    document.getElementById('set-geofence-m').value = '';
                    telemetry.saveSettings({
                        homeName: '',
                        homeLat: null,
                        homeLng: null,
                        geofenceRadiusM: null
                    });
                    Pages.syncSettingsForm(telemetry.getSettings());
                    syncMapOverlaysGeometry();
                    renderMapUpdates(telemetry.getLatestTelemetry());
                    renderCurrentPage(telemetry.getLatestTelemetry());
                    showGeofenceError('');
                    const fb = document.getElementById('settings-feedback');
                    if (fb) {
                        fb.textContent = t('geofence.clearedMsg', {}, 'Home geofence cleared.');
                        fb.className = 'text-[13px] font-medium text-[#2563EB]';
                        setTimeout(() => { fb.textContent = ''; }, 3000);
                    }
                });
            }

            // Settings page form & diagnostics
            Pages.syncSettingsForm(telemetry.getSettings());
            document.getElementById('settings-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                showGeofenceError('');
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

                if ((hLatRaw === '') !== (hLngRaw === '')) {
                    const err = t('geofence.validNeedBothCoords');
                    showGeofenceError(err);
                    fb.textContent = err;
                    fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    return;
                }
                if (hLatRaw !== '' && (!Number.isFinite(homeLat) || homeLat < -90 || homeLat > 90)) {
                    const err = t('geofence.validInvalidLat');
                    showGeofenceError(err);
                    fb.textContent = err;
                    fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    return;
                }
                if (hLngRaw !== '' && (!Number.isFinite(homeLng) || homeLng < -180 || homeLng > 180)) {
                    const err = t('geofence.validInvalidLng');
                    showGeofenceError(err);
                    fb.textContent = err;
                    fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    return;
                }
                if (geoRaw !== '') {
                    if (!Number.isFinite(geofenceRadiusM) || geofenceRadiusM < 10 || geofenceRadiusM > 50000) {
                        const err = t('geofence.validInvalidRadius');
                        showGeofenceError(err);
                        fb.textContent = err;
                        fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                        return;
                    }
                    if (homeLat === null || homeLng === null) {
                        const err = t('geofence.validNeedHomeForFence');
                        showGeofenceError(err);
                        fb.textContent = err;
                        fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                        return;
                    }
                }

                const battCellsRaw = document.getElementById('set-battery-cells')?.value || '';
                const batteryCellCount = battCellsRaw ? Number(battCellsRaw) : null;
                const opTokenEl = document.getElementById('set-operator-token');
                const pendingOpToken = opTokenEl ? opTokenEl.value.trim() : '';
                const selectedLayer = document.getElementById('set-map-layer').value === 'standard' ? 'standard' : 'satellite';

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
                    geofenceRadiusM,
                    units: document.getElementById('set-units').value,
                    mapDefaultLayer: selectedLayer,
                    followDroneDefault: document.getElementById('set-follow-default').checked,
                    notifyLowBattery: document.getElementById('set-notify-batt').checked,
                    notifyStale: document.getElementById('set-notify-stale').checked,
                    refreshMs: Number(document.getElementById('set-refresh-ms').value) || 500
                });

                Pages.syncSettingsForm(telemetry.getSettings());
                followDrone = telemetry.getSettings().followDroneDefault;
                updateFollowBtnClass();
                switchBaseLayer(selectedLayer);
                syncMapOverlaysGeometry();
                renderMapUpdates(telemetry.getLatestTelemetry());
                if (!latestSnap.isLiveGps && homeLat !== null && homeLng !== null) {
                    focusMapOnHomeOrGeofence();
                }

                if (pendingOpToken) {
                    const authRes = await telemetry.loginOperator(pendingOpToken, apiUrl || socketUrl);
                    const authFb = document.getElementById('operator-auth-feedback');
                    if (authRes.ok) {
                        if (opTokenEl) opTokenEl.value = '';
                        if (authFb) {
                            authFb.textContent = t('settings.signedInBadge', {}, 'Session Active');
                            authFb.className = 'block text-[12px] font-semibold text-[#16A34A]';
                        }
                        fb.textContent = t('settings.savedMsg', {}, 'Settings saved.');
                        fb.className = 'text-[13px] font-semibold text-[#16A34A]';
                    } else {
                        if (authFb) {
                            authFb.textContent = authRes.error || 'Operator authentication failed.';
                            authFb.className = 'block text-[12px] font-semibold text-[#DC2626]';
                        }
                        fb.textContent = `Settings saved, sign-in failed: ${authRes.error || 'Unauthorized'}`;
                        fb.className = 'text-[13px] font-semibold text-[#DC2626]';
                    }
                } else {
                    fb.textContent = t('settings.savedMsg', {}, 'Settings saved.');
                    fb.className = 'text-[13px] font-semibold text-[#16A34A]';
                }
                setTimeout(() => { fb.textContent = ''; }, 4000);
            });

            document.getElementById('btn-reset-settings').addEventListener('click', () => {
                if (!global.confirm('Reset all operator settings to defaults?')) return;
                hasCenteredOnHardwareGps = false;
                showGeofenceError('');
                telemetry.resetSettings();
                followDrone = telemetry.getSettings().followDroneDefault;
                updateFollowBtnClass();
                Pages.syncSettingsForm(telemetry.getSettings());
                switchBaseLayer(telemetry.getSettings().mapDefaultLayer);
                syncMapOverlaysGeometry();
                const fb = document.getElementById('settings-feedback');
                fb.textContent = t('settings.resetMsg', {}, 'Default configuration restored.');
                fb.className = 'text-[13px] font-semibold text-[#2563EB]';
            });

            const testBtn = document.getElementById('btn-test-ws');
            testBtn.addEventListener('click', async () => {
                const fb = document.getElementById('settings-test-result');
                testBtn.disabled = true;
                fb.textContent = 'Testing connectivity...';
                fb.className = 'text-[12px] font-medium text-[#2563EB]';
                const res = await telemetry.testConnection(
                    document.getElementById('set-ws-url').value,
                    document.getElementById('set-api-url').value
                );
                testBtn.disabled = false;
                fb.textContent = res.ok ? `Connected: ${res.message}` : `Failed: ${res.message}`;
                fb.className = res.ok
                    ? 'text-[12px] font-semibold text-[#16A34A]'
                    : 'text-[12px] font-semibold text-[#DC2626]';
            });

            const loginBtn = document.getElementById('btn-operator-login');
            const logoutBtn = document.getElementById('btn-operator-logout');
            if (loginBtn) {
                loginBtn.addEventListener('click', async () => {
                    const tokenInput = document.getElementById('set-operator-token');
                    const authFb = document.getElementById('operator-auth-feedback');
                    const apiInput = document.getElementById('set-api-url').value.trim() || document.getElementById('set-ws-url').value.trim();
                    loginBtn.disabled = true;
                    if (authFb) {
                        authFb.textContent = 'Verifying...';
                        authFb.className = 'block text-[12px] font-medium text-[#2563EB]';
                    }
                    const res = await telemetry.loginOperator(tokenInput ? tokenInput.value : '', apiInput);
                    loginBtn.disabled = false;
                    if (res.ok) {
                        if (tokenInput) tokenInput.value = '';
                        if (authFb) {
                            authFb.textContent = t('settings.signedInBadge', {}, 'Session Active');
                            authFb.className = 'block text-[12px] font-semibold text-[#16A34A]';
                        }
                    } else if (authFb) {
                        authFb.textContent = res.error || 'Authentication failed.';
                        authFb.className = 'block text-[12px] font-semibold text-[#DC2626]';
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
                        authFb.textContent = t('settings.signedOutBadge', {}, 'Signed out.');
                        authFb.className = 'block text-[12px] font-medium text-[#64748B]';
                    }
                });
            }

            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    rtlModal.classList.add('hidden');
                    const profModal = document.getElementById('profile-modal');
                    if (profModal) profModal.classList.add('hidden');
                    if (setTargetMode) toggleSetTargetMode(false);
                }
            });
        }

        global.addEventListener('resize', () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (map) map.invalidateSize();
            }, 120);
        });
        global.addEventListener('hashchange', () => activateRoute(parseRouteFromHash()));
        global.addEventListener('beforeunload', onWindowUnload);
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
