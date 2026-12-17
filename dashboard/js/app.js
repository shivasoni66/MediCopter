/**
 * MEDICOPTER Main Application Controller, Hash Router & Shared Map Coordinator
 * Consumes solely validated live telemetry & operator configuration from TelemetryService.
 */
(function (global) {
    'use strict';

    const ROUTES = ['dashboard', 'gps', 'telemetry', 'missions', 'live-video', 'hardware', 'history', 'alerts', 'settings'];

    function initApp() {
        const telemetry = new global.MedicopterTelemetryService();
        const { escapeHtml, downloadFile } = global.MedicopterUIHelpers;
        const { toggleSidebar, renderHeaderAndChrome } = global.MedicopterChrome;
        const Pages = global.MedicopterPages;
        const i18n = global.MedicopterI18n || null;
        const tr = (key, fallback, vars) => {
            if (i18n && typeof i18n.t === 'function') return i18n.t(key, fallback, vars);
            let s = typeof fallback === 'string' ? fallback : key;
            if (vars && typeof s === 'string') {
                s = s.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
            }
            return s;
        };

        let currentRoute = 'dashboard';
        let activeMissionSection = 'operations';
        let latestSnap = telemetry.getLatestTelemetry();

        const historyState = {
            historySearch: '',
            historyFilter: 'all',
            selectedFlightId: null,
            loadedRouteFlight: null,
            loadingRoute: false,
            routeError: null
        };
        const alertState = { alertFilter: 'all', selectedAlertId: null, loading: false, actionFeedback: null };
        const appEventsAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const globalListenerOpts = appEventsAbort ? { signal: appEventsAbort.signal } : undefined;
        let lastHistoryOpener = null;
        let lastAlertOpener = null;
        const medReqState = {
            items: [],
            summary: null,
            total: 0,
            page: 1,
            limit: 20,
            statusFilter: 'all',
            searchQuery: '',
            dateFrom: '',
            dateTo: '',
            sortOrder: 'newest',
            loading: false,
            error: null,
            authError: false,
            lastFetchedAt: null,
            selectedRequestId: null,
            selectedDetail: null,
            pendingAction: null,
            updating: false,
            actionFeedback: null,
            seenVersion: 0
        };
        let medReqLoadSeq = 0;
        let medReqReloadQueued = false;
        let medReqSearchTimer = null;
        let editingMissionId = null;

        const delOpsState = {
            deliveries: [],
            approvedRequests: [],
            missions: [],
            devices: [],
            statusFilter: 'all',
            loading: false,
            error: null,
            authError: false,
            lastFetchedAt: null,
            seenDeliveryVersion: 0,
            seenMedReqVersion: 0,
            selectedDeliveryId: null,
            selectedDetail: null,
            pendingStatusTransition: null,
            updatingStatus: false,
            statusFeedback: null,
            selectedRequestId: '',
            selectedDeviceId: '',
            selectedMissionId: '',
            verifiedAddressMatch: false,
            creatingAssignment: false,
            assignFeedback: null
        };
        let delOpsLoadPromise = null;

        function isDeliveryOpsVisible() {
            return currentRoute === 'missions' && activeMissionSection === 'delivery-operations';
        }

        function resetDelOpsForAuthLoss() {
            delOpsState.deliveries = [];
            delOpsState.approvedRequests = [];
            delOpsState.missions = [];
            delOpsState.lastFetchedAt = null;
            delOpsState.selectedDeliveryId = null;
            delOpsState.selectedDetail = null;
            delOpsState.pendingStatusTransition = null;
            delOpsState.selectedRequestId = '';
            delOpsState.selectedMissionId = '';
            delOpsState.verifiedAddressMatch = false;
            delOpsState.authError = true;
        }

        async function loadDeliveryOperations({ selectDeliveryId = null } = {}) {
            if (delOpsLoadPromise) {
                if (selectDeliveryId) delOpsState.selectedDeliveryId = selectDeliveryId;
                return delOpsLoadPromise;
            }
            delOpsState.loading = true;
            delOpsState.error = null;
            delOpsState.authError = false;
            if (selectDeliveryId) delOpsState.selectedDeliveryId = selectDeliveryId;
            if (isDeliveryOpsVisible() && typeof Pages.renderDeliveryOperationsPage === 'function') {
                Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
            }

            delOpsLoadPromise = (async () => {
                try {
                    const [delRes, reqRes, misRes, devRes] = await Promise.all([
                        telemetry.fetchDeliveries({ limit: 200 }),
                        telemetry.fetchMedicineRequests({ status: 'approved', page: 1, limit: 100 }),
                        telemetry.fetchMissions(),
                        telemetry.fetchDevices()
                    ]);

                    delOpsState.loading = false;
                    delOpsState.seenDeliveryVersion = latestSnap ? (latestSnap.deliveryVersion || 0) : delOpsState.seenDeliveryVersion;
                    delOpsState.seenMedReqVersion = latestSnap ? (latestSnap.medicineRequestVersion || 0) : delOpsState.seenMedReqVersion;

                    if (
                        (delRes && (delRes.status === 401 || delRes.status === 403)) ||
                        (reqRes && (reqRes.status === 401 || reqRes.status === 403))
                    ) {
                        resetDelOpsForAuthLoss();
                    } else if (!delRes.ok) {
                        delOpsState.error = Pages.formatOperatorDeliveryError
                            ? Pages.formatOperatorDeliveryError(delRes, tr)
                            : (delRes.error || tr('delops.err.loadFailed', 'Failed to load deliveries.'));
                    } else {
                        delOpsState.deliveries = Array.isArray(delRes.data && delRes.data.deliveries)
                            ? delRes.data.deliveries
                            : [];
                        delOpsState.lastFetchedAt = new Date().toISOString();
                        if (delOpsState.selectedDeliveryId) {
                            const updated = delOpsState.deliveries.find((d) => d.deliveryId === delOpsState.selectedDeliveryId) || null;
                            delOpsState.selectedDetail = updated;
                        }
                        if (reqRes && reqRes.ok && reqRes.data) {
                            delOpsState.approvedRequests = Array.isArray(reqRes.data.requests) ? reqRes.data.requests : [];
                        }
                        if (misRes && misRes.ok && misRes.data && Array.isArray(misRes.data.missions)) {
                            delOpsState.missions = misRes.data.missions;
                        }
                        if (devRes && devRes.ok && devRes.data) {
                            const list = Array.isArray(devRes.data.allowedDeviceIds) && devRes.data.allowedDeviceIds.length
                                ? devRes.data.allowedDeviceIds
                                : Array.isArray(devRes.data.devices)
                                    ? devRes.data.devices.map((d) => d && d.deviceId).filter(Boolean)
                                    : [];
                            delOpsState.devices = list;
                        }
                    }
                } finally {
                    delOpsLoadPromise = null;
                    if (isDeliveryOpsVisible() && typeof Pages.renderDeliveryOperationsPage === 'function') {
                        Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                    }
                }
            })();

            return delOpsLoadPromise;
        }

        async function openDeliveryDetail(deliveryId) {
            delOpsState.selectedDeliveryId = deliveryId;
            delOpsState.pendingStatusTransition = null;
            delOpsState.statusFeedback = null;
            delOpsState.selectedDetail = delOpsState.deliveries.find((d) => d.deliveryId === deliveryId) || null;
            if (typeof Pages.renderDeliveryOperationsPage === 'function') {
                Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
            }
            const res = await telemetry.fetchDeliveryById(deliveryId);
            if (res && res.ok && res.data && res.data.delivery && delOpsState.selectedDeliveryId === deliveryId) {
                delOpsState.selectedDetail = res.data.delivery;
                if (typeof Pages.renderDeliveryOperationsPage === 'function') {
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                }
            }
        }

        async function executeCreateDeliveryAssignment() {
            if (delOpsState.creatingAssignment) return;
            if (!delOpsState.selectedRequestId || !delOpsState.selectedDeviceId || !delOpsState.selectedMissionId || !delOpsState.verifiedAddressMatch) {
                return;
            }
            delOpsState.creatingAssignment = true;
            delOpsState.assignFeedback = null;
            Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);

            const res = await telemetry.createDeliveryAssignment({
                medicineRequestId: delOpsState.selectedRequestId,
                missionId: delOpsState.selectedMissionId,
                deviceId: delOpsState.selectedDeviceId
            });

            delOpsState.creatingAssignment = false;
            if (!res || !res.ok) {
                delOpsState.assignFeedback = {
                    ok: false,
                    kind: 'error',
                    message: Pages.formatOperatorDeliveryError
                        ? Pages.formatOperatorDeliveryError(res, tr)
                        : ((res && res.error) || tr('delops.err.assignFailed', 'Failed to assign delivery. Check selection and retry.'))
                };
                Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                return;
            }

            const createdDel = res.data && res.data.delivery ? res.data.delivery : null;
            delOpsState.selectedRequestId = '';
            delOpsState.verifiedAddressMatch = false;
            delOpsState.assignFeedback = {
                ok: true,
                kind: 'success',
                message: tr('delops.assign.success', 'Delivery {{id}} assigned.', {
                    id: createdDel ? createdDel.deliveryId : ''
                })
            };
            await loadDeliveryOperations({ selectDeliveryId: createdDel ? createdDel.deliveryId : null });
            if (medReqState.lastFetchedAt) {
                await loadMedicineRequests();
            }
        }

        async function executeDeliveryStatusUpdate(deliveryId, nextStatus, noteText) {
            if (delOpsState.updatingStatus) return;
            delOpsState.updatingStatus = true;
            delOpsState.statusFeedback = null;
            Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);

            const payload = { status: nextStatus };
            if (nextStatus === 'cancelled' && noteText) {
                payload.reason = noteText;
            } else if (noteText) {
                payload.note = noteText;
            }
            const res = await telemetry.updateDeliveryStatus(deliveryId, payload);

            delOpsState.updatingStatus = false;
            delOpsState.pendingStatusTransition = null;

            if (!res || !res.ok) {
                delOpsState.statusFeedback = {
                    ok: false,
                    kind: 'error',
                    message: Pages.formatOperatorDeliveryError
                        ? Pages.formatOperatorDeliveryError(res, tr)
                        : ((res && res.error) || tr('delops.err.statusFailed', 'Could not update delivery status. Refresh and try again.'))
                };
                Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                return;
            }

            const updatedDel = res.data && res.data.delivery ? res.data.delivery : null;
            if (updatedDel) {
                delOpsState.selectedDetail = updatedDel;
                const noteInput = document.getElementById('delops-status-note');
                if (noteInput) noteInput.value = '';
            }
            delOpsState.statusFeedback = {
                ok: true,
                kind: 'success',
                message: tr('delops.status.updateSuccess', 'Delivery {{id}} updated to {{status}}.', {
                    id: deliveryId,
                    status: Pages.getDeliveryStatusMeta ? Pages.getDeliveryStatusMeta(nextStatus, tr).label : nextStatus
                })
            };
            await loadDeliveryOperations({ selectDeliveryId: deliveryId });
            if ((nextStatus === 'completed' || nextStatus === 'cancelled') && medReqState.lastFetchedAt) {
                await loadMedicineRequests();
            }
        }

        async function loadMedicineRequests() {
            if (medReqState.loading) {
                medReqReloadQueued = true;
                return;
            }
            medReqState.loading = true;
            medReqReloadQueued = false;
            medReqState.error = null;
            medReqState.authError = false;
            const loadSeq = ++medReqLoadSeq;
            const versionAtStart = latestSnap ? (latestSnap.medicineRequestVersion || 0) : 0;
            if (currentRoute === 'missions' && activeMissionSection === 'medicine-requests') {
                Pages.renderMedicineRequestsPage(latestSnap, medReqState);
            }

            const res = await telemetry.fetchMedicineRequests({
                status: medReqState.statusFilter,
                search: medReqState.searchQuery,
                dateFrom: medReqState.dateFrom,
                dateTo: medReqState.dateTo,
                sort: medReqState.sortOrder,
                page: medReqState.page,
                limit: medReqState.limit
            });

            medReqState.loading = false;
            if (loadSeq !== medReqLoadSeq) return;
            medReqState.seenVersion = versionAtStart;

            if (!res.ok) {
                if (res.status === 401 || res.status === 403) {
                    medReqState.authError = true;
                    medReqState.items = [];
                    medReqState.summary = null;
                    medReqState.total = 0;
                    medReqState.lastFetchedAt = null;
                    medReqState.selectedRequestId = null;
                    medReqState.selectedDetail = null;
                    medReqState.pendingAction = null;
                } else {
                    medReqState.error = res.error || 'Failed to load medicine requests.';
                }
            } else if (res.data) {
                medReqState.items = Array.isArray(res.data.requests) ? res.data.requests : [];
                medReqState.total = Number(res.data.total || 0);
                medReqState.summary = res.data.summary || medReqState.summary;
                medReqState.lastFetchedAt = new Date().toISOString();
                if (medReqState.selectedRequestId) {
                    const updatedMatch = medReqState.items.find((r) => r.requestId === medReqState.selectedRequestId);
                    if (updatedMatch) medReqState.selectedDetail = updatedMatch;
                }
            }
            const shouldReloadAfter = medReqReloadQueued || (
                currentRoute === 'missions' &&
                activeMissionSection === 'medicine-requests' &&
                latestSnap &&
                (latestSnap.medicineRequestVersion || 0) !== medReqState.seenVersion
            );
            medReqReloadQueued = false;
            if (currentRoute === 'missions' && activeMissionSection === 'medicine-requests') {
                Pages.renderMedicineRequestsPage(latestSnap, medReqState);
                if (shouldReloadAfter) {
                    loadMedicineRequests();
                }
            }
        }

        async function openMedicineRequestDetail(requestId) {
            medReqState.selectedRequestId = requestId;
            medReqState.pendingAction = null;
            medReqState.actionFeedback = null;
            medReqState.selectedDetail = medReqState.items.find((r) => r.requestId === requestId) || null;
            Pages.renderMedicineRequestsPage(latestSnap, medReqState);

            const res = await telemetry.fetchMedicineRequestById(requestId);
            if (res.ok && res.data && res.data.request && medReqState.selectedRequestId === requestId) {
                medReqState.selectedDetail = res.data.request;
                Pages.renderMedicineRequestsPage(latestSnap, medReqState);
            }
        }

        async function executeMedicineRequestStatusUpdate(requestId, targetStatus, noteText) {
            if (medReqState.updating) return;
            medReqState.updating = true;
            medReqState.actionFeedback = null;
            Pages.renderMedicineRequestsPage(latestSnap, medReqState);

            const res = await telemetry.updateMedicineRequestStatus(requestId, {
                status: targetStatus,
                note: noteText
            });

            medReqState.updating = false;
            medReqState.pendingAction = null;

            if (!res.ok) {
                medReqState.actionFeedback = {
                    ok: false,
                    kind: 'error',
                    message: res.error || tr('medreq.action.error', 'Could not update request. Refresh and try again.')
                };
                Pages.renderMedicineRequestsPage(latestSnap, medReqState);
                return;
            }

            const updated = res.data && res.data.request ? res.data.request : null;
            if (updated) {
                medReqState.selectedDetail = updated;
                const noteEl = document.getElementById('medreq-action-note');
                if (noteEl) noteEl.value = '';
            }
            medReqState.actionFeedback = {
                ok: true,
                kind: 'success',
                message: tr('medreq.action.success', 'Request {{id}} updated.', { id: requestId })
            };
            await loadMedicineRequests();
        }

        // Shared Single Leaflet Map Instance (reparented between Dashboard & GPS page)
        const mapCardEl = document.getElementById('shared-map-card');
        const dashboardMapSlot = document.getElementById('dashboard-map-slot');
        const gpsMapSlot = document.getElementById('gps-map-slot');

        let map = null;
        let esriLayer = null;
        let stdLayer = null;
        let stdFallbackLayer = null;
        let stdUsingFallback = false;
        let updateStdLayerTitleFn = null;
        let lastTileErrorKey = '';
        let activeBaseLayer = 'satellite';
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
        let pendingHomeFocus = Boolean(telemetry.getHomeCoords());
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
                ? tr('map.popup.live', 'Live Telemetry')
                : snap && snap.connectionState === 'disconnected'
                    ? tr('map.popup.disconnected', 'Disconnected · Last Known')
                    : snap && snap.isStale
                        ? tr('map.popup.stale', 'Stale · Last Known')
                        : tr('map.popup.lastKnown', 'Last Known Position');
            const statusColor = isLastKnownOrStale ? '#D97706' : '#16A34A';
            const hdgTxt = escapeHtml(formatHeadingDisplay(snap));
            const rawFix = (snap && snap.gpsFix) || 'No Fix';
            const dispFix = i18n ? i18n.translateStatus(rawFix) : rawFix;
            const satsPart = snap && typeof snap.satellites === 'number'
                ? ` · ${tr('map.popup.satsSuffix', '{{sats}} sats', { sats: snap.satellites })}`
                : '';
            const fixLabel = escapeHtml(`${dispFix}${satsPart}`);
            const coordArr = snap && snap.isLiveGps ? [snap.lat, snap.lng] : snap && snap.lastKnownCoord;
            const coordTxt = Array.isArray(coordArr) && coordArr.length === 2
                ? `${Number(coordArr[0]).toFixed(6)}, ${Number(coordArr[1]).toFixed(6)}`
                : 'N/A';

            return `<div class="mc-supporting-text text-[#1E293B] space-y-1 min-w-[180px]">
                <div class="flex items-center justify-between gap-2 pb-1 border-b border-[#E2E8F0]">
                    <span class="mc-tech-value font-semibold">${idTxt}</span>
                    <span class="mc-caption-label inline-flex items-center gap-1" style="color:${statusColor}">
                        <span class="inline-block w-2 h-2 rounded-full" style="background:${statusColor}"></span>${escapeHtml(statusText)}
                    </span>
                </div>
                <div class="flex justify-between gap-3"><span class="text-[#64748B]">${escapeHtml(tr('map.popup.heading', 'Heading'))}</span><strong class="mc-tech-value font-semibold">${hdgTxt}</strong></div>
                <div class="flex justify-between gap-3"><span class="text-[#64748B]">${escapeHtml(tr('map.popup.gnss', 'GNSS'))}</span><strong class="font-semibold tabular-nums">${fixLabel}</strong></div>
                <div class="flex justify-between gap-3"><span class="text-[#64748B]">${escapeHtml(tr('map.popup.position', 'Position'))}</span><span class="mc-tech-value">${escapeHtml(coordTxt)}</span></div>
            </div>`;
        }

        function buildDroneTooltipText(snap, isLastKnownOrStale) {
            const idTxt = (snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01';
            const hdgTxt = formatHeadingDisplay(snap);
            const stateTxt = isLastKnownOrStale
                ? tr('map.tooltip.lastKnown', 'LAST KNOWN POSITION')
                : tr('map.tooltip.live', 'LIVE');
            return tr('map.tooltip.line', '{{id}} · Heading {{hdg}} · {{state}}', {
                id: idTxt,
                hdg: hdgTxt,
                state: stateTxt
            });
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
                    <div class="mc-badge w-8 h-8 rounded-full bg-[#16A34A] text-white flex items-center justify-center ring-2 ring-white">H</div>
                    <span class="mc-caption-label mt-1 px-2 py-0.5 rounded-[6px] bg-[#0F172A]/90 text-white whitespace-nowrap">${escapeHtml(label)}</span>
                </div>`,
                iconSize: [0, 0]
            });
        }

        function createTargetIcon(label) {
            return L.divIcon({
                className: 'drone-marker-icon',
                html: `<div class="flex flex-col items-center -translate-x-1/2 -translate-y-1/2">
                    <div class="relative w-8 h-8 rounded-full bg-[#DC2626] text-white flex items-center justify-center ring-2 ring-white">
                        <span class="material-symbols-outlined text-[16px]">local_hospital</span>
                    </div>
                    <span class="mc-caption-label mt-1 px-2 py-0.5 rounded-[6px] bg-[#0F172A]/90 text-white whitespace-nowrap border-l-2 border-[#DC2626]">${escapeHtml(label)}</span>
                </div>`,
                iconSize: [0, 0]
            });
        }

        function showMapTileLoading(show) {
            const tileLoadEl = document.getElementById('map-tile-loading');
            if (tileLoadEl) tileLoadEl.classList.toggle('hidden', !show);
        }

        function setMapTileError(messageOrKey) {
            const tileErrEl = document.getElementById('map-tile-error');
            const tileErrTextEl = document.getElementById('map-tile-error-text');
            if (!tileErrEl) return;
            if (!messageOrKey) {
                lastTileErrorKey = '';
                tileErrEl.classList.add('hidden');
                return;
            }
            let text = messageOrKey;
            if (messageOrKey === 'map.tilesErrorSatellite' || messageOrKey === 'map.tilesErrorStandard') {
                lastTileErrorKey = messageOrKey;
                text = tr(
                    messageOrKey,
                    messageOrKey === 'map.tilesErrorSatellite'
                        ? 'Satellite map tiles unavailable (check internet)'
                        : 'Standard map tiles unavailable (check internet)'
                );
            } else {
                lastTileErrorKey = '';
            }
            if (tileErrTextEl) {
                tileErrTextEl.textContent = text;
            } else {
                tileErrEl.textContent = text;
            }
            tileErrEl.classList.remove('hidden');
        }

        function getConfiguredCartoApiKey() {
            try {
                if (typeof window !== 'undefined' && window.MEDICOPTER_CONFIG && typeof window.MEDICOPTER_CONFIG.cartoApiKey === 'string') {
                    const key = window.MEDICOPTER_CONFIG.cartoApiKey.trim();
                    if (key) return key;
                }
                if (typeof localStorage !== 'undefined') {
                    const stored = localStorage.getItem('medicopter_carto_api_key');
                    if (stored && stored.trim()) return stored.trim();
                }
            } catch {
                // Ignore storage access errors in restricted contexts
            }
            return '';
        }

        function setMapLayerButtons(layer) {
            const btnSat = document.getElementById('toggle-sat');
            const btnStd = document.getElementById('toggle-std');
            const titleEl = document.getElementById('map-layer-title');
            const viewportEl = document.getElementById('map-viewport');
            if (viewportEl && viewportEl.classList) {
                viewportEl.classList.toggle('map-standard', layer === 'standard');
            }
            if (titleEl) {
                titleEl.textContent = layer === 'standard'
                    ? tr('map.title.standard', 'Standard Map')
                    : tr('map.title.satellite', 'Satellite Map');
            }
            if (!btnSat || !btnStd) return;
            if (layer === 'satellite') {
                btnSat.className = 'mc-btn-compact h-7 px-2.5 rounded-[6px] bg-white text-[#1E293B] border border-[#E2E8F0] transition-colors';
                btnStd.className = 'mc-btn-compact h-7 px-2.5 rounded-[6px] text-[#64748B] hover:text-[#1E293B] font-medium transition-colors';
                btnSat.setAttribute('aria-pressed', 'true');
                btnStd.setAttribute('aria-pressed', 'false');
            } else {
                btnStd.className = 'mc-btn-compact h-7 px-2.5 rounded-[6px] bg-white text-[#1E293B] border border-[#E2E8F0] transition-colors';
                btnSat.className = 'mc-btn-compact h-7 px-2.5 rounded-[6px] text-[#64748B] hover:text-[#1E293B] font-medium transition-colors';
                btnStd.setAttribute('aria-pressed', 'true');
                btnSat.setAttribute('aria-pressed', 'false');
            }
        }

        function syncMissionSelectOptions(snap) {
            const sel = document.getElementById('map-mission-select');
            if (!sel) return;
            const activeId = snap.activeMissionId || '';
            const validMissions = snap.missions.filter((m) => m.status !== 'Cancelled');
            const opts = [`<option value="">${escapeHtml(tr('map.noTargetSelected', 'No Target Selected'))}</option>`];
            validMissions.forEach((m) => {
                opts.push(`<option value="${escapeHtml(m.id)}">${escapeHtml(m.id)}: ${escapeHtml(m.destinationName)}</option>`);
            });
            if (snap.target && !snap.activeMission) {
                const lbl = snap.target.isTemporary
                    ? tr('map.tempPinLabel', 'Temp Pin (Not Saved): {{name}}', { name: snap.target.name })
                    : snap.target.name;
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
            const isOutsideGeofence = Boolean(latestSnap && latestSnap.geofence && latestSnap.geofence.status === 'outside');

            // Operator-configured Home Base (only shown if genuinely configured)
            if (cfg.home) {
                if (!homeMarker) {
                    homeMarker = L.marker([cfg.home.lat, cfg.home.lng], { icon: createHomeIcon(cfg.home.name) });
                } else {
                    homeMarker.setLatLng([cfg.home.lat, cfg.home.lng]);
                    homeMarker.setIcon(createHomeIcon(cfg.home.name));
                }
                if (!map.hasLayer(homeMarker)) homeMarker.addTo(map);
            } else if (homeMarker) {
                if (map.hasLayer(homeMarker)) map.removeLayer(homeMarker);
                homeMarker = null;
            }

            // Operator-configured Geofence Boundary (only shown if valid Home + Radius + visible toggle)
            if (cfg.home && typeof cfg.geofenceRadiusM === 'number' && mapOverlays.geofence) {
                const circleStyle = isOutsideGeofence
                    ? {
                        color: '#DC2626',
                        weight: 2,
                        dashArray: '6, 4',
                        fillColor: '#DC2626',
                        fillOpacity: 0.12
                    }
                    : {
                        color: '#2563EB',
                        weight: 1.75,
                        dashArray: '6, 4',
                        fillColor: '#2563EB',
                        fillOpacity: 0.08
                    };
                if (!geofenceCircle) {
                    geofenceCircle = L.circle([cfg.home.lat, cfg.home.lng], {
                        radius: cfg.geofenceRadiusM,
                        ...circleStyle
                    });
                } else {
                    geofenceCircle.setLatLng([cfg.home.lat, cfg.home.lng]);
                    geofenceCircle.setRadius(cfg.geofenceRadiusM);
                    if (typeof geofenceCircle.setStyle === 'function') {
                        geofenceCircle.setStyle(circleStyle);
                    }
                }
                if (!map.hasLayer(geofenceCircle)) geofenceCircle.addTo(map);
                if (typeof geofenceCircle.redraw === 'function') {
                    geofenceCircle.redraw();
                }
                const fenceTip = tr('map.geofenceTooltip', '{{home}} · Geofence {{radius}} m (Advisory)', {
                    home: cfg.home.name,
                    radius: cfg.geofenceRadiusM
                });
                if (typeof geofenceCircle.getTooltip === 'function' && geofenceCircle.getTooltip() && typeof geofenceCircle.setTooltipContent === 'function') {
                    geofenceCircle.setTooltipContent(fenceTip);
                } else if (typeof geofenceCircle.bindTooltip === 'function') {
                    geofenceCircle.bindTooltip(fenceTip, { sticky: true, opacity: 0.92 });
                }
            } else {
                if (geofenceCircle && map.hasLayer(geofenceCircle)) {
                    map.removeLayer(geofenceCircle);
                }
                if (!cfg.home || typeof cfg.geofenceRadiusM !== 'number') {
                    geofenceCircle = null;
                }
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

        function focusMapOnConfiguredHome() {
            if (!map) return;
            const cfg = telemetry.getRouteConfig();
            if (!cfg.home) return;
            if (geofenceCircle && map.hasLayer(geofenceCircle) && typeof geofenceCircle.getBounds === 'function' && typeof map.fitBounds === 'function') {
                try {
                    const bounds = geofenceCircle.getBounds();
                    if (bounds && typeof bounds.isValid === 'function' ? bounds.isValid() : Boolean(bounds)) {
                        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 17 });
                        return;
                    }
                } catch (_) {
                    // Fall through to setView if container bounds are unavailable
                }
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
                    ? 'mc-btn-compact h-9 px-3 rounded-[8px] border border-[#DC2626] bg-[#FEF2F2] text-[#DC2626] inline-flex items-center gap-1.5 transition-colors'
                    : 'mc-btn-compact h-9 px-3 rounded-[8px] border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#1E293B] font-medium inline-flex items-center gap-1.5 transition-colors';
            }
        }

        function initMapOnce() {
            if (map || typeof L === 'undefined') return;
            const home = telemetry.getHomeCoords();
            map = L.map('leaflet-map', {
                center: home ? [home.lat, home.lng] : [20, 0],
                zoom: home ? 14 : 2,
                zoomControl: false,
                attributionControl: true
            });

            esriLayer = L.tileLayer(
                'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
                {
                    maxZoom: 19,
                    attribution: '&copy; Esri, Maxar, Earthstar Geographics'
                }
            );
            const cartoApiKey = getConfiguredCartoApiKey();
            const stdPrimaryKind = cartoApiKey ? 'carto' : 'osm';
            stdLayer = cartoApiKey
                ? L.tileLayer(
                    `https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cartoApiKey)}`,
                    {
                        subdomains: 'abcd',
                        maxZoom: 19,
                        attribution: '&copy; OpenStreetMap contributors &copy; CARTO'
                    }
                )
                : L.tileLayer(
                    'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                    {
                        maxZoom: 19,
                        attribution: '&copy; OpenStreetMap contributors'
                    }
                );
            stdFallbackLayer = cartoApiKey
                ? L.tileLayer(
                    'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                    {
                        maxZoom: 19,
                        attribution: '&copy; OpenStreetMap contributors'
                    }
                )
                : L.tileLayer(
                    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
                    {
                        maxZoom: 19,
                        attribution: '&copy; Esri, TomTom, Garmin, FAO, NOAA, USGS'
                    }
                );

            const stdBtnEl = document.getElementById('toggle-std');
            const updateStdTitle = () => {
                if (!stdBtnEl) return;
                if (stdUsingFallback) {
                    stdBtnEl.title = cartoApiKey
                        ? tr('map.standardTitleOsmFallback', 'Standard Street Map (OpenStreetMap Fallback)')
                        : tr('map.standardTitleEsriFallback', 'Standard Street Map (Esri Street Fallback)');
                } else {
                    stdBtnEl.title = cartoApiKey
                        ? tr('map.standardTitleCarto', 'Standard Street Map (CARTO Positron)')
                        : tr('map.standardTitleOsm', 'Standard Street Map (OpenStreetMap)');
                }
            };
            updateStdLayerTitleFn = updateStdTitle;
            updateStdTitle();

            const layerStats = new WeakMap();
            const isLayerActive = (layer) => typeof map.hasLayer !== 'function' || map.hasLayer(layer);
            const activateStandardFallback = () => {
                if (!map || stdUsingFallback || !stdFallbackLayer) return;
                stdUsingFallback = true;
                updateStdTitle();
                if (typeof map.hasLayer === 'function' && map.hasLayer(stdLayer)) {
                    map.removeLayer(stdLayer);
                }
                if (typeof map.hasLayer !== 'function' || !map.hasLayer(stdFallbackLayer)) {
                    map.addLayer(stdFallbackLayer);
                }
                if (activeBaseLayer === 'standard') {
                    setMapTileError('');
                    showMapTileLoading(true);
                }
            };
            const bindTileEvents = (layer, kind, isPrimaryStandard) => {
                layerStats.set(layer, { ok: 0, err: 0 });
                layer
                    .on('loading', () => {
                        if (!isLayerActive(layer)) return;
                        layerStats.set(layer, { ok: 0, err: 0 });
                        setMapTileError('');
                        showMapTileLoading(true);
                    })
                    .on('tileload', () => {
                        if (!isLayerActive(layer)) return;
                        const s = layerStats.get(layer) || { ok: 0, err: 0 };
                        s.ok += 1;
                        layerStats.set(layer, s);
                        setMapTileError('');
                    })
                    .on('tileerror', () => {
                        if (!isLayerActive(layer)) return;
                        const s = layerStats.get(layer) || { ok: 0, err: 0 };
                        s.err += 1;
                        layerStats.set(layer, s);
                        if (isPrimaryStandard && !stdUsingFallback && s.ok === 0 && s.err >= 2) {
                            activateStandardFallback();
                            return;
                        }
                        if (s.ok === 0 && s.err >= 2) {
                            showMapTileLoading(false);
                            setMapTileError(
                                kind === 'satellite'
                                    ? 'map.tilesErrorSatellite'
                                    : 'map.tilesErrorStandard'
                            );
                        }
                    })
                    .on('load', () => {
                        if (!isLayerActive(layer)) return;
                        const s = layerStats.get(layer) || { ok: 0, err: 0 };
                        showMapTileLoading(false);
                        if (s.ok === 0 && s.err > 0) {
                            if (isPrimaryStandard && !stdUsingFallback) {
                                activateStandardFallback();
                                return;
                            }
                            setMapTileError(
                                kind === 'satellite'
                                    ? 'map.tilesErrorSatellite'
                                    : 'map.tilesErrorStandard'
                            );
                        } else {
                            setMapTileError('');
                        }
                    });
            };
            bindTileEvents(esriLayer, 'satellite', false);
            bindTileEvents(stdLayer, stdPrimaryKind, true);
            bindTileEvents(stdFallbackLayer, cartoApiKey ? 'osm-fallback' : 'esri-street-fallback', false);

            if (telemetry.getSettings().mapDefaultLayer === 'standard') {
                activeBaseLayer = 'standard';
                (stdUsingFallback ? stdFallbackLayer : stdLayer).addTo(map);
                setMapLayerButtons('standard');
            } else {
                activeBaseLayer = 'satellite';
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
                telemetry.setTarget(
                    e.latlng.lat,
                    e.latlng.lng,
                    tr('map.operatorPin', 'Operator Pin ({{lat}}, {{lng}})', {
                        lat: e.latlng.lat.toFixed(4),
                        lng: e.latlng.lng.toFixed(4)
                    })
                );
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
                msg = tr('map.banner.needSetup', 'Waiting for connection setup in Settings');
                cls = 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
            } else if (snap.connectionState === 'connecting' || snap.connectionState === 'reconnecting') {
                msg = tr('map.banner.waitingHw', 'Waiting for hardware data.');
            } else if (snap.connectionState === 'disconnected') {
                msg = snap.lastKnownCoord
                    ? tr('map.banner.disconnectedLastKnown', 'Device disconnected · Last known position ({{time}})', { time: snap.lastKnownCoordAt || 'N/A' })
                    : tr('map.banner.disconnected', 'Device disconnected.');
                cls = 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
            } else if (snap.connectionState === 'stale') {
                msg = snap.lastKnownCoord
                    ? tr('map.banner.staleLastKnown', 'Waiting for hardware data · Last known position ({{time}})', { time: snap.lastKnownCoordAt || snap.lastPacketTimeStr })
                    : tr('map.banner.waitingHw', 'Waiting for hardware data.');
            } else if (snap.connectionState === 'ws_connected_no_telemetry') {
                msg = tr('map.banner.waitingHw', 'Waiting for hardware data.');
            } else if (!snap.isLiveGps) {
                msg = snap.lastKnownCoord
                    ? tr('map.banner.gpsUnavailableLastKnown', 'GPS signal unavailable · Showing last known position')
                    : tr('map.banner.gpsUnavailable', 'GPS signal unavailable.');
            } else if (snap.geofence && snap.geofence.configured && snap.geofence.status === 'outside') {
                msg = tr('map.banner.geofenceOutside', 'Outside geofence: {{dist}} m from {{home}} (limit {{radius}} m · Advisory only)', {
                    dist: snap.geofence.distanceM,
                    home: snap.geofence.homeName,
                    radius: snap.geofence.radiusM
                });
                cls = 'bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
            } else if (snap.gpsQuality && (snap.gpsQuality.qualityLevel === 'poor' || snap.gpsQuality.qualityLevel === 'moderate')) {
                const trQual = i18n ? i18n.translateGpsQuality(snap.gpsQuality, snap) : { label: snap.gpsQuality.qualityLabel };
                msg = tr('map.banner.gpsQualityWarn', '{{fix}} · {{quality}} GPS quality ({{sats}} sats)', {
                    fix: snap.gpsFix,
                    quality: trQual.label,
                    sats: snap.satellites ?? 'N/A'
                });
            }

            if (msg) {
                banner.className = `mc-badge absolute top-3 left-3 z-[450] px-3 py-1.5 rounded-[8px] flex items-center gap-2 ${cls}`;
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

        function normalizeMissionSection(section) {
            const clean = String(section || '').toLowerCase();
            if (clean === 'medicine-requests') return 'medicine-requests';
            if (clean === 'delivery-operations') return 'delivery-operations';
            return 'operations';
        }

        function getMissionHashForSection(section) {
            const norm = normalizeMissionSection(section);
            if (norm === 'medicine-requests') return '#/missions?section=medicine-requests';
            if (norm === 'delivery-operations') return '#/missions?section=delivery-operations';
            return '#/missions';
        }

        function parseRouteFromHash() {
            const cleaned = (global.location.hash || '').replace(/^#\/?/, '');
            const [rawPath, rawQuery = ''] = cleaned.split('?');
            const pathKey = rawPath.toLowerCase();
            if (pathKey === 'medicine-requests') {
                return { route: 'missions', section: 'medicine-requests' };
            }
            if (pathKey === 'delivery-operations') {
                return { route: 'missions', section: 'delivery-operations' };
            }
            if (pathKey === 'missions') {
                const params = new URLSearchParams(rawQuery);
                return {
                    route: 'missions',
                    section: normalizeMissionSection(params.get('section'))
                };
            }
            return {
                route: ROUTES.includes(pathKey) ? pathKey : 'dashboard',
                section: null
            };
        }

        function syncMissionSectionDom() {
            const opsPanel = document.getElementById('mc-section-operations');
            const medPanel = document.getElementById('page-medicine-requests');
            const delPanel = document.getElementById('page-delivery-operations');
            if (opsPanel) opsPanel.classList.toggle('hidden', activeMissionSection !== 'operations');
            if (medPanel) medPanel.classList.toggle('hidden', activeMissionSection !== 'medicine-requests');
            if (delPanel) delPanel.classList.toggle('hidden', activeMissionSection !== 'delivery-operations');

            const tabs = [
                { id: 'mc-tab-operations', section: 'operations' },
                { id: 'mc-tab-medicine-requests', section: 'medicine-requests' },
                { id: 'mc-tab-delivery-operations', section: 'delivery-operations' }
            ];
            tabs.forEach(({ id, section }) => {
                const el = document.getElementById(id);
                if (!el) return;
                const isActive = activeMissionSection === section;
                el.setAttribute('aria-selected', isActive ? 'true' : 'false');
                el.className = isActive
                    ? 'mc-btn h-9 px-3.5 rounded-[8px] bg-white text-[#2563EB] shadow-sm inline-flex items-center gap-2 transition-colors'
                    : 'mc-btn h-9 px-3.5 rounded-[8px] text-[#64748B] hover:text-[#1E293B] font-medium inline-flex items-center gap-2 transition-colors';
            });
        }

        function setMissionSection(section, { updateHash = true } = {}) {
            const normalized = normalizeMissionSection(section);
            activeMissionSection = normalized;
            syncMissionSectionDom();
            if (updateHash && currentRoute === 'missions') {
                const targetHash = getMissionHashForSection(normalized);
                if (global.location.hash !== targetHash) {
                    global.location.hash = targetHash;
                    return;
                }
            }
            if (normalized === 'medicine-requests' && currentRoute === 'missions') {
                loadMedicineRequests();
            } else if (normalized === 'delivery-operations' && currentRoute === 'missions') {
                loadDeliveryOperations();
            }
            renderCurrentPage(latestSnap);
        }

        function navigateTo(route, { section = null, restoreMissionSection = false } = {}) {
            if (route === 'medicine-requests') {
                route = 'missions';
                section = 'medicine-requests';
            } else if (route === 'delivery-operations') {
                route = 'missions';
                section = 'delivery-operations';
            }
            if (!ROUTES.includes(route)) route = 'dashboard';
            let targetHash = `#/${route}`;
            if (route === 'missions') {
                const chosen = section || (restoreMissionSection ? activeMissionSection : 'operations');
                activeMissionSection = normalizeMissionSection(chosen);
                targetHash = getMissionHashForSection(activeMissionSection);
            }
            if (global.location.hash !== targetHash) {
                global.location.hash = targetHash;
            } else {
                activateRoute({ route, section: route === 'missions' ? activeMissionSection : null });
            }
        }

        function activateRoute(targetState) {
            const parsed = typeof targetState === 'string'
                ? { route: targetState, section: null }
                : (targetState || { route: 'dashboard', section: null });
            let route = parsed.route;
            if (!ROUTES.includes(route)) route = 'dashboard';
            const prevRoute = currentRoute;
            currentRoute = route;

            if (prevRoute === 'alerts' && route !== 'alerts') {
                alertState.actionFeedback = null;
            }
            if (prevRoute === 'live-video' && route !== 'live-video') {
                if (typeof Pages.cleanupLiveVideoViewer === 'function') {
                    Pages.cleanupLiveVideoViewer();
                }
            }
            if (prevRoute === 'history' && route !== 'history') {
                if (typeof Pages.pauseHistoryPlayback === 'function') {
                    Pages.pauseHistoryPlayback();
                }
            }
            if (route === 'history' && historyState.selectedFlightId && typeof Pages.invalidateHistoryMapSize === 'function') {
                setTimeout(() => Pages.invalidateHistoryMapSize(true), 60);
            }

            if (route === 'missions' && parsed.section) {
                activeMissionSection = normalizeMissionSection(parsed.section);
            }
            syncMissionSectionDom();

            ROUTES.forEach((r) => {
                const pageEl = document.getElementById(`page-${r}`);
                if (pageEl) pageEl.classList.toggle('hidden', r !== route);
            });

            document.querySelectorAll('.nav-item').forEach((btn) => {
                const active = btn.dataset.route === route;
                btn.className = active
                    ? 'nav-item flex items-center justify-between px-3 min-h-10 py-1.5 rounded-[8px] bg-[#EFF6FF] text-[#2563EB] font-semibold transition-colors text-left w-full gap-2'
                    : 'nav-item flex items-center justify-between px-3 min-h-10 py-1.5 rounded-[8px] text-[#64748B] hover:bg-[#F8FAFC] hover:text-[#1E293B] font-medium transition-colors text-left w-full gap-2';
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
                if (map) {
                    setTimeout(() => {
                        map.invalidateSize();
                        syncMapOverlaysGeometry();
                        if (pendingHomeFocus && !(latestSnap && latestSnap.isLiveGps)) {
                            pendingHomeFocus = false;
                            focusMapOnConfiguredHome();
                        }
                    }, 60);
                }
            } else if (route === 'gps' && gpsMapSlot && mapCardEl) {
                gpsMapSlot.appendChild(mapCardEl);
                if (viewport) viewport.style.height = '540px';
                if (map) {
                    setTimeout(() => {
                        map.invalidateSize();
                        syncMapOverlaysGeometry();
                        if (pendingHomeFocus && !(latestSnap && latestSnap.isLiveGps)) {
                            pendingHomeFocus = false;
                            focusMapOnConfiguredHome();
                        }
                    }, 60);
                }
            }

            if (global.innerWidth < 768) toggleSidebar(false);
            if (route === 'missions' && activeMissionSection === 'medicine-requests') {
                loadMedicineRequests();
            } else if (route === 'missions' && activeMissionSection === 'delivery-operations') {
                loadDeliveryOperations();
            } else if (route === 'alerts' && telemetry.getSettings().apiBaseUrl && latestSnap && latestSnap.operatorAuthenticated) {
                alertState.loading = true;
                Pages.renderAlertsPage(latestSnap, alertState);
                telemetry.fetchAlerts()
                    .catch(() => { })
                    .finally(() => {
                        alertState.loading = false;
                        if (currentRoute === 'alerts') Pages.renderAlertsPage(latestSnap, alertState);
                    });
            }
            renderCurrentPage(latestSnap);
        }

        let updateFollowBtnFn = null;
        let applyBaseLayerFn = null;
        let profileCtrl = null;

        function renderCurrentPage(snap) {
            if (!snap) return;
            renderHeaderAndChrome(snap, { route: currentRoute });
            if (snap.operatorAuthRequired && !snap.operatorAuthenticated && medReqState.lastFetchedAt) {
                medReqState.items = [];
                medReqState.summary = null;
                medReqState.total = 0;
                medReqState.lastFetchedAt = null;
                medReqState.selectedRequestId = null;
                medReqState.selectedDetail = null;
                medReqState.pendingAction = null;
                medReqState.authError = true;
            }
            if (snap.operatorAuthRequired && !snap.operatorAuthenticated && delOpsState.lastFetchedAt) {
                resetDelOpsForAuthLoss();
            }
            if (profileCtrl) profileCtrl.updateConnectionStatus(snap);
            if (currentRoute === 'dashboard') {
                Pages.renderDashboardPage(snap);
                renderMapUpdates(snap);
            } else if (currentRoute === 'gps') {
                renderMapUpdates(snap);
            } else if (currentRoute === 'telemetry') {
                Pages.renderTelemetryPage(snap);
            } else if (currentRoute === 'missions') {
                if (activeMissionSection === 'medicine-requests') {
                    const authCleared = medReqState.authError && (!snap.operatorAuthRequired || snap.operatorAuthenticated);
                    if ((authCleared || (snap.medicineRequestVersion || 0) !== medReqState.seenVersion) && !medReqState.loading) {
                        medReqState.seenVersion = snap.medicineRequestVersion || 0;
                        loadMedicineRequests();
                    }
                    Pages.renderMedicineRequestsPage(snap, medReqState);
                } else if (activeMissionSection === 'delivery-operations') {
                    const dvChanged = (snap.deliveryVersion || 0) !== delOpsState.seenDeliveryVersion;
                    const mvChanged = (snap.medicineRequestVersion || 0) !== delOpsState.seenMedReqVersion;
                    if ((dvChanged || mvChanged) && !delOpsState.loading) {
                        delOpsState.seenDeliveryVersion = snap.deliveryVersion || 0;
                        delOpsState.seenMedReqVersion = snap.medicineRequestVersion || 0;
                        loadDeliveryOperations();
                    }
                    if (typeof Pages.renderDeliveryOperationsPage === 'function') {
                        Pages.renderDeliveryOperationsPage(snap, delOpsState);
                    }
                } else {
                    Pages.renderMissionsPage(snap, telemetry.getStages());
                }
            } else if (currentRoute === 'live-video') {
                if (typeof Pages.renderLiveVideoPage === 'function') {
                    Pages.renderLiveVideoPage(snap);
                }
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
                btn.addEventListener('click', () => {
                    const targetRoute = btn.dataset.route;
                    navigateTo(targetRoute, { restoreMissionSection: targetRoute === 'missions' });
                });
            });
            document.querySelectorAll('[data-mc-section]').forEach((tabBtn) => {
                tabBtn.addEventListener('click', () => {
                    setMissionSection(tabBtn.dataset.mcSection, { updateHash: true });
                });
            });
            document.getElementById('open-sidebar-btn').addEventListener('click', () => toggleSidebar(true));
            document.getElementById('close-sidebar-btn').addEventListener('click', () => toggleSidebar(false));
            document.getElementById('sidebar-backdrop').addEventListener('click', () => toggleSidebar(false));

            document.querySelectorAll('[data-goto]').forEach((el) => {
                el.addEventListener('click', () => navigateTo(el.dataset.goto));
            });

            document.getElementById('btn-alerts-shortcut').addEventListener('click', () => navigateTo('alerts'));

            const rtlModal = document.getElementById('rtl-modal');
            document.querySelectorAll('.open-rtl-modal-btn').forEach((b) => {
                b.addEventListener('click', () => rtlModal.classList.remove('hidden'));
            });
            document.getElementById('close-modal-btn').addEventListener('click', () => rtlModal.classList.add('hidden'));
            document.getElementById('confirm-rtl-btn').addEventListener('click', () => {
                rtlModal.classList.add('hidden');
            });

            // Shared operator profile controller & language coordinator
            const applyLanguagePreference = (lang, { persist = true } = {}) => {
                const resolvedLang = i18n ? i18n.setLanguage(lang, { persist }) : (lang === 'hi' ? 'hi' : 'en');
                setMapLayerButtons(activeBaseLayer);
                if (typeof updateStdLayerTitleFn === 'function') updateStdLayerTitleFn();
                if (lastTileErrorKey) setMapTileError(lastTileErrorKey);
                const misSubmitBtn = document.getElementById('mis-form-submit-btn');
                if (misSubmitBtn) {
                    misSubmitBtn.textContent = editingMissionId
                        ? tr('mis.saveEditBtn', 'Save {{id}}', { id: editingMissionId })
                        : tr('mis.saveBtn', 'Save Mission Config');
                }
                syncMapOverlaysGeometry();
                renderCurrentPage(latestSnap);
                if (currentRoute !== 'dashboard' && currentRoute !== 'gps') {
                    Pages.renderGpsStrip(latestSnap);
                }
                if (currentRoute !== 'settings') {
                    Pages.renderSettingsDiagnostics(latestSnap);
                }
                if (currentRoute !== 'hardware') {
                    Pages.renderHardwarePage(latestSnap);
                }
                if (currentRoute !== 'alerts') {
                    Pages.renderAlertsPage(latestSnap, alertState);
                }
                if (currentRoute !== 'missions') {
                    Pages.renderMissionsPage(latestSnap, telemetry.getStages());
                }
                if (currentRoute !== 'history') {
                    Pages.renderHistoryPage(latestSnap, historyState);
                }
                if (currentRoute !== 'telemetry') {
                    Pages.renderTelemetryPage(latestSnap);
                }
                if (currentRoute !== 'dashboard') {
                    Pages.renderDashboardPage(latestSnap);
                }
                if (droneMarker && map && map.hasLayer(droneMarker) && latestSnap) {
                    const staleFlag = !isFreshLiveHardwareTelemetry(latestSnap);
                    if (typeof droneMarker.setPopupContent === 'function') {
                        droneMarker.setPopupContent(buildDronePopupHtml(latestSnap, staleFlag));
                    }
                    if (typeof droneMarker.setTooltipContent === 'function') {
                        droneMarker.setTooltipContent(buildDroneTooltipText(latestSnap, staleFlag));
                    }
                }
                if (profileCtrl) profileCtrl.syncTranslations();
                return resolvedLang;
            };

            if (global.MedicopterProfile) {
                profileCtrl = global.MedicopterProfile.createProfileController({
                    telemetry,
                    i18n,
                    onLanguageChange: (lang, opts) => applyLanguagePreference(lang, opts),
                    onSettingsChange: (prevSettings, nextSettings) => {
                        Pages.syncSettingsForm(nextSettings);
                        followDrone = nextSettings.followDroneDefault;
                        if (typeof updateFollowBtnFn === 'function') updateFollowBtnFn();
                        if (prevSettings && prevSettings.mapDefaultLayer !== nextSettings.mapDefaultLayer && typeof applyBaseLayerFn === 'function') {
                            applyBaseLayerFn(nextSettings.mapDefaultLayer);
                        }
                    }
                });
                profileCtrl.init();
            }

            if (i18n) {
                i18n.applyDomTranslations(document);
                if (profileCtrl) profileCtrl.syncTranslations();
            }

            // Map toolbar controls
            const getActiveStdLayer = () => (stdUsingFallback && stdFallbackLayer ? stdFallbackLayer : stdLayer);
            const switchBaseLayer = (layerName) => {
                if (!map) return;
                const clean = layerName === 'standard' ? 'standard' : 'satellite';
                activeBaseLayer = clean;
                showMapTileLoading(false);
                setMapTileError('');
                if (clean === 'satellite') {
                    if (!map.hasLayer(esriLayer)) map.addLayer(esriLayer);
                    if (map.hasLayer(stdLayer)) map.removeLayer(stdLayer);
                    if (stdFallbackLayer && map.hasLayer(stdFallbackLayer)) map.removeLayer(stdFallbackLayer);
                } else {
                    const targetStd = getActiveStdLayer();
                    if (!map.hasLayer(targetStd)) map.addLayer(targetStd);
                    if (map.hasLayer(esriLayer)) map.removeLayer(esriLayer);
                }
                setMapLayerButtons(clean);
            };
            applyBaseLayerFn = switchBaseLayer;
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
                    ? 'mc-btn-compact h-9 px-3 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] inline-flex items-center gap-1.5 transition-colors'
                    : 'mc-btn-compact h-9 px-3 rounded-[8px] border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#1E293B] font-medium inline-flex items-center gap-1.5 transition-colors';
            };
            updateFollowBtnFn = updateFollowBtnClass;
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
                    ? 'mc-btn-compact h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] font-medium transition-colors'
                    : 'mc-btn-compact h-8 px-2.5 rounded-[6px] bg-white text-[#64748B] border border-[#E2E8F0] font-medium transition-colors';
            });
            document.getElementById('toggle-layer-trail').addEventListener('click', (e) => {
                mapOverlays.trail = !mapOverlays.trail;
                if (mapOverlays.trail && latestSnap && Array.isArray(latestSnap.trail)) {
                    trailLine.setLatLngs(latestSnap.trail);
                }
                if (map) mapOverlays.trail ? map.addLayer(trailLine) : map.removeLayer(trailLine);
                e.currentTarget.className = mapOverlays.trail
                    ? 'mc-btn-compact h-8 px-2.5 rounded-[6px] bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0] font-medium transition-colors'
                    : 'mc-btn-compact h-8 px-2.5 rounded-[6px] bg-white text-[#64748B] border border-[#E2E8F0] font-medium transition-colors';
            });
            const geofenceToggleBtn = document.getElementById('toggle-layer-corridor');
            if (geofenceToggleBtn) {
                geofenceToggleBtn.setAttribute('aria-pressed', mapOverlays.geofence ? 'true' : 'false');
                geofenceToggleBtn.addEventListener('click', (e) => {
                    mapOverlays.geofence = !mapOverlays.geofence;
                    syncMapOverlaysGeometry();
                    e.currentTarget.className = mapOverlays.geofence
                        ? 'mc-btn-compact h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE] font-medium transition-colors'
                        : 'mc-btn-compact h-8 px-2.5 rounded-[6px] bg-white text-[#64748B] border border-[#E2E8F0] font-medium transition-colors';
                    e.currentTarget.setAttribute('aria-pressed', mapOverlays.geofence ? 'true' : 'false');
                });
            }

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
                        misFeedback.textContent = tr('mis.formErrCoords', 'Enter valid latitude (-90 to 90) and longitude (-180 to 180).');
                        misFeedback.className = 'mc-supporting-text mc-status-text text-[#DC2626] sm:col-span-2';
                    }
                    return;
                }
                if (misFeedback) misFeedback.textContent = '';

                if (editingMissionId) {
                    const updatedOk = await telemetry.editMission(editingMissionId, { title, destinationName, lat, lng, payloadName, priority });
                    if (!updatedOk && misFeedback) {
                        misFeedback.textContent = tr('mis.formErrUpdate', 'Failed to update mission (check backend & MongoDB status).');
                        misFeedback.className = 'mc-supporting-text mc-status-text text-[#DC2626] sm:col-span-2';
                        return;
                    }
                    editingMissionId = null;
                    document.getElementById('mis-form-submit-btn').textContent = tr('mis.saveBtn', 'Save Mission Config');
                    document.getElementById('mis-form-cancel-edit').classList.add('hidden');
                } else {
                    const res = await telemetry.createMission({ title, destinationName, lat, lng, payloadName, priority });
                    if (res && !res.ok && misFeedback) {
                        misFeedback.textContent = res.error || tr('mis.formErrSave', 'Failed to save mission.');
                        misFeedback.className = 'mc-supporting-text mc-status-text text-[#DC2626] sm:col-span-2';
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
                document.getElementById('mis-form-submit-btn').textContent = tr('mis.saveBtn', 'Save Mission Config');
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
                        document.getElementById('mis-form-submit-btn').textContent = tr('mis.saveEditBtn', 'Save {{id}}', { id: m.id });
                        document.getElementById('mis-form-cancel-edit').classList.remove('hidden');
                    }
                } else if (cancelId) {
                    if (global.confirm(tr('mis.confirmDelete', 'Delete/cancel mission configuration {{id}}?', { id: cancelId }))) {
                        const deletedOk = await telemetry.cancelMission(cancelId);
                        if (deletedOk && editingMissionId === cancelId) {
                            editingMissionId = null;
                            missionForm.reset();
                            document.getElementById('mis-form-submit-btn').textContent = tr('mis.saveBtn', 'Save Mission Config');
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

            const closeHistoryDetail = ({ restoreFocus = false } = {}) => {
                if (!historyState.selectedFlightId) return;
                historyState.selectedFlightId = null;
                historyState.loadedRouteFlight = null;
                historyState.loadingRoute = false;
                historyState.routeError = null;
                if (typeof Pages.cleanupHistoryRouteViewer === 'function') {
                    Pages.cleanupHistoryRouteViewer();
                }
                Pages.renderHistoryPage(latestSnap, historyState);
                if (restoreFocus && lastHistoryOpener && lastHistoryOpener.isConnected && typeof lastHistoryOpener.focus === 'function') {
                    lastHistoryOpener.focus();
                }
                lastHistoryOpener = null;
            };

            const closeAlertDetail = ({ restoreFocus = false } = {}) => {
                if (!alertState.selectedAlertId) return;
                alertState.selectedAlertId = null;
                Pages.renderAlertsPage(latestSnap, alertState);
                if (restoreFocus && lastAlertOpener && lastAlertOpener.isConnected && typeof lastAlertOpener.focus === 'function') {
                    lastAlertOpener.focus();
                }
                lastAlertOpener = null;
            };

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
                const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-flight-id]') : e.target;
                const fid = btn && btn.getAttribute ? btn.getAttribute('data-flight-id') : null;
                if (fid) {
                    lastHistoryOpener = btn;
                    historyState.selectedFlightId = fid;
                    historyState.loadedRouteFlight = null;
                    historyState.routeError = null;
                    const needsRemoteFetch = Boolean(
                        telemetry.getSettings().apiBaseUrl &&
                        latestSnap &&
                        latestSnap.operatorAuthenticated
                    );
                    historyState.loadingRoute = needsRemoteFetch;
                    Pages.renderHistoryPage(latestSnap, historyState);
                    const detailBox = document.getElementById('history-detail-panel');
                    if (detailBox && typeof detailBox.scrollIntoView === 'function') {
                        detailBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    }
                    if (needsRemoteFetch && typeof telemetry.fetchFlightById === 'function') {
                        telemetry.fetchFlightById(fid)
                            .then((res) => {
                                if (historyState.selectedFlightId !== fid) return;
                                historyState.loadingRoute = false;
                                if (res && res.ok && res.data && res.data.flight) {
                                    historyState.loadedRouteFlight = res.data.flight;
                                    historyState.routeError = null;
                                } else {
                                    const localFlight = Array.isArray(latestSnap && latestSnap.flightHistory)
                                        ? latestSnap.flightHistory.find((f) => String(f.flightId) === String(fid))
                                        : null;
                                    if (!localFlight || !(Array.isArray(localFlight.routePoints) && localFlight.routePoints.length > 0)) {
                                        historyState.routeError = (res && res.error) || null;
                                    }
                                }
                                Pages.renderHistoryPage(latestSnap, historyState);
                            })
                            .catch(() => {
                                if (historyState.selectedFlightId !== fid) return;
                                historyState.loadingRoute = false;
                                Pages.renderHistoryPage(latestSnap, historyState);
                            });
                    }
                }
            });
            const histLayerSatBtn = document.getElementById('btn-hist-layer-sat');
            const histLayerStdBtn = document.getElementById('btn-hist-layer-std');
            const histFitRouteBtn = document.getElementById('btn-hist-fit-route');
            const histPlaybackToggleBtn = document.getElementById('btn-hist-playback-toggle');
            const histPlaybackRestartBtn = document.getElementById('btn-hist-playback-restart');
            const histPlaybackSlider = document.getElementById('hist-playback-slider');
            if (histLayerSatBtn && typeof Pages.switchHistoryMapLayer === 'function') {
                histLayerSatBtn.addEventListener('click', () => Pages.switchHistoryMapLayer('satellite'));
            }
            if (histLayerStdBtn && typeof Pages.switchHistoryMapLayer === 'function') {
                histLayerStdBtn.addEventListener('click', () => Pages.switchHistoryMapLayer('standard'));
            }
            if (histFitRouteBtn && typeof Pages.fitHistoryRouteMap === 'function') {
                histFitRouteBtn.addEventListener('click', () => Pages.fitHistoryRouteMap());
            }
            if (histPlaybackToggleBtn && typeof Pages.toggleHistoryPlayback === 'function') {
                histPlaybackToggleBtn.addEventListener('click', () => Pages.toggleHistoryPlayback());
            }
            if (histPlaybackRestartBtn && typeof Pages.restartHistoryPlayback === 'function') {
                histPlaybackRestartBtn.addEventListener('click', () => Pages.restartHistoryPlayback());
            }
            if (histPlaybackSlider && typeof Pages.scrubHistoryPlayback === 'function') {
                histPlaybackSlider.addEventListener('input', (e) => Pages.scrubHistoryPlayback(e.target.value));
            }
            const histCloseBtn = document.getElementById('btn-hist-detail-close');
            if (histCloseBtn) {
                histCloseBtn.addEventListener('click', () => closeHistoryDetail({ restoreFocus: true }));
            }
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
            document.getElementById('btn-alerts-mark-all').addEventListener('click', async () => {
                alertState.actionFeedback = null;
                const res = await telemetry.markAllAlertsRead();
                if (res && res.inFlight) return;
                if (res && res.ok) {
                    alertState.actionFeedback = {
                        kind: 'success',
                        message: res.updatedCount > 0
                            ? tr('alerts.markAllSuccess', 'Marked {{count}} alert(s) as read.', { count: res.updatedCount })
                            : tr('alerts.markAllNone', 'All alerts are already read.')
                    };
                } else if (res && res.partialFailure) {
                    alertState.actionFeedback = {
                        kind: 'warning',
                        message: tr('alerts.markAllPartial', 'Marked {{updated}} of {{total}} alert(s) as read; {{failed}} failed ({{err}}).', {
                            updated: res.updatedCount,
                            total: res.total,
                            failed: res.failedCount,
                            err: res.error || tr('common.unavailable', 'Unavailable')
                        })
                    };
                } else {
                    alertState.actionFeedback = {
                        kind: 'error',
                        message: tr('alerts.markAllFailed', 'Failed to mark alerts as read: {{err}}', {
                            err: (res && res.error) || tr('common.unavailable', 'Unavailable')
                        })
                    };
                }
                Pages.renderAlertsPage(latestSnap, alertState);
            });
            const alertCloseBtn = document.getElementById('btn-alert-detail-close');
            if (alertCloseBtn) {
                alertCloseBtn.addEventListener('click', () => closeAlertDetail({ restoreFocus: true }));
            }

            // Medicine Requests page controls
            const medReqRefreshBtn = document.getElementById('btn-medreq-refresh');
            if (medReqRefreshBtn) medReqRefreshBtn.addEventListener('click', () => loadMedicineRequests());
            const medReqRetryBtn = document.getElementById('btn-medreq-retry');
            if (medReqRetryBtn) medReqRetryBtn.addEventListener('click', () => loadMedicineRequests());
            const medReqStatusFilter = document.getElementById('medreq-filter-status');
            if (medReqStatusFilter) {
                medReqStatusFilter.addEventListener('change', () => {
                    medReqState.statusFilter = medReqStatusFilter.value || 'all';
                    medReqState.page = 1;
                    loadMedicineRequests();
                });
            }
            const medReqSearchInput = document.getElementById('medreq-filter-search');
            if (medReqSearchInput) {
                medReqSearchInput.addEventListener('input', () => {
                    medReqState.searchQuery = medReqSearchInput.value.trim();
                    medReqState.page = 1;
                    clearTimeout(medReqSearchTimer);
                    medReqSearchTimer = setTimeout(() => loadMedicineRequests(), 250);
                });
            }
            const medReqDateFrom = document.getElementById('medreq-filter-date-from');
            if (medReqDateFrom) {
                medReqDateFrom.addEventListener('change', () => {
                    medReqState.dateFrom = medReqDateFrom.value || '';
                    medReqState.page = 1;
                    loadMedicineRequests();
                });
            }
            const medReqDateTo = document.getElementById('medreq-filter-date-to');
            if (medReqDateTo) {
                medReqDateTo.addEventListener('change', () => {
                    medReqState.dateTo = medReqDateTo.value || '';
                    medReqState.page = 1;
                    loadMedicineRequests();
                });
            }
            const medReqClearFiltersBtn = document.getElementById('btn-medreq-clear-filters');
            const medReqSortSelect = document.getElementById('medreq-filter-sort');
            if (medReqSortSelect) {
                medReqSortSelect.addEventListener('change', () => {
                    medReqState.sortOrder = medReqSortSelect.value || 'newest';
                    medReqState.page = 1;
                    loadMedicineRequests();
                });
            }
            if (medReqClearFiltersBtn) {
                medReqClearFiltersBtn.addEventListener('click', () => {
                    medReqState.statusFilter = 'all';
                    medReqState.searchQuery = '';
                    medReqState.dateFrom = '';
                    medReqState.dateTo = '';
                    medReqState.sortOrder = 'newest';
                    medReqState.page = 1;
                    if (medReqStatusFilter) medReqStatusFilter.value = 'all';
                    if (medReqSearchInput) medReqSearchInput.value = '';
                    if (medReqDateFrom) medReqDateFrom.value = '';
                    if (medReqDateTo) medReqDateTo.value = '';
                    if (medReqSortSelect) medReqSortSelect.value = 'newest';
                    loadMedicineRequests();
                });
            }
            const medReqPrevBtn = document.getElementById('btn-medreq-prev');
            if (medReqPrevBtn) {
                medReqPrevBtn.addEventListener('click', () => {
                    if (medReqState.page > 1) {
                        medReqState.page -= 1;
                        loadMedicineRequests();
                    }
                });
            }
            const medReqNextBtn = document.getElementById('btn-medreq-next');
            if (medReqNextBtn) {
                medReqNextBtn.addEventListener('click', () => {
                    const totalPages = Math.max(1, Math.ceil((medReqState.total || 0) / medReqState.limit));
                    if (medReqState.page < totalPages) {
                        medReqState.page += 1;
                        loadMedicineRequests();
                    }
                });
            }
            const medReqTableBody = document.getElementById('medreq-table-body');
            if (medReqTableBody) {
                medReqTableBody.addEventListener('click', (e) => {
                    const gotoBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-goto]') : null;
                    const gotoTarget = gotoBtn && gotoBtn.getAttribute ? gotoBtn.getAttribute('data-goto') : null;
                    if (gotoTarget) {
                        navigateTo(gotoTarget);
                        return;
                    }
                    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-medreq-view]') : e.target;
                    const reqId = btn && btn.getAttribute ? btn.getAttribute('data-medreq-view') : null;
                    if (reqId) openMedicineRequestDetail(reqId);
                });
            }
            const medReqCloseDetailBtn = document.getElementById('btn-medreq-close-detail');
            if (medReqCloseDetailBtn) {
                medReqCloseDetailBtn.addEventListener('click', () => {
                    medReqState.selectedRequestId = null;
                    medReqState.selectedDetail = null;
                    medReqState.pendingAction = null;
                    medReqState.actionFeedback = null;
                    Pages.renderMedicineRequestsPage(latestSnap, medReqState);
                });
            }
            const medReqActionsBtns = document.getElementById('medreq-actions-buttons');
            if (medReqActionsBtns) {
                medReqActionsBtns.addEventListener('click', (e) => {
                    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-medreq-action]') : e.target;
                    const targetStatus = btn && btn.getAttribute ? btn.getAttribute('data-medreq-action') : null;
                    if (!targetStatus || !medReqState.selectedRequestId) return;
                    const noteEl = document.getElementById('medreq-action-note');
                    const noteVal = noteEl ? noteEl.value.trim() : '';

                    if (targetStatus === 'rejected' && !noteVal) {
                        medReqState.actionFeedback = {
                            ok: false,
                            kind: 'warning',
                            message: tr('medreq.action.rejectReasonRequired', 'Enter a rejection reason before rejecting.')
                        };
                        medReqState.pendingAction = null;
                        Pages.renderMedicineRequestsPage(latestSnap, medReqState);
                        return;
                    }

                    if (targetStatus === 'under_review' || targetStatus === 'approved') {
                        executeMedicineRequestStatusUpdate(medReqState.selectedRequestId, targetStatus, noteVal);
                    } else {
                        medReqState.actionFeedback = null;
                        medReqState.pendingAction = {
                            requestId: medReqState.selectedRequestId,
                            status: targetStatus
                        };
                        Pages.renderMedicineRequestsPage(latestSnap, medReqState);
                    }
                });
            }
            const medReqConfirmCancel = document.getElementById('btn-medreq-confirm-cancel');
            if (medReqConfirmCancel) {
                medReqConfirmCancel.addEventListener('click', () => {
                    medReqState.pendingAction = null;
                    Pages.renderMedicineRequestsPage(latestSnap, medReqState);
                });
            }
            const medReqConfirmSubmit = document.getElementById('btn-medreq-confirm-submit');
            if (medReqConfirmSubmit) {
                medReqConfirmSubmit.addEventListener('click', () => {
                    if (!medReqState.pendingAction) return;
                    const noteEl = document.getElementById('medreq-action-note');
                    const noteVal = noteEl ? noteEl.value.trim() : '';
                    executeMedicineRequestStatusUpdate(medReqState.pendingAction.requestId, medReqState.pendingAction.status, noteVal);
                });
            }
            const medReqOpenDelOpsBtn = document.getElementById('btn-medreq-open-delops');
            if (medReqOpenDelOpsBtn) {
                medReqOpenDelOpsBtn.addEventListener('click', () => {
                    const selectedReq = medReqState.selectedDetail || medReqState.items.find((r) => r.requestId === medReqState.selectedRequestId) || null;
                    if (selectedReq && selectedReq.deliveryId) {
                        delOpsState.selectedDeliveryId = selectedReq.deliveryId;
                    }
                    setMissionSection('delivery-operations', { updateHash: true });
                });
            }

            // Delivery Operations controls
            const delOpsRefreshBtn = document.getElementById('btn-delops-refresh');
            if (delOpsRefreshBtn) delOpsRefreshBtn.addEventListener('click', () => loadDeliveryOperations());
            const delOpsRetryBtn = document.getElementById('btn-delops-retry');
            if (delOpsRetryBtn) delOpsRetryBtn.addEventListener('click', () => loadDeliveryOperations());
            const delOpsFilterWrap = document.getElementById('delops-filter-tabs');
            if (delOpsFilterWrap) {
                delOpsFilterWrap.addEventListener('click', (e) => {
                    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-delops-filter]') : e.target;
                    const filterVal = btn && btn.getAttribute ? btn.getAttribute('data-delops-filter') : null;
                    if (!filterVal) return;
                    delOpsState.statusFilter = filterVal;
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsTableBody = document.getElementById('delops-table-body');
            if (delOpsTableBody) {
                delOpsTableBody.addEventListener('click', (e) => {
                    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-delops-select]') : e.target;
                    const delId = btn && btn.getAttribute ? btn.getAttribute('data-delops-select') : null;
                    if (delId) openDeliveryDetail(delId);
                });
            }
            const delOpsCloseDetBtn = document.getElementById('btn-delops-close-detail');
            if (delOpsCloseDetBtn) {
                delOpsCloseDetBtn.addEventListener('click', () => {
                    delOpsState.selectedDeliveryId = null;
                    delOpsState.selectedDetail = null;
                    delOpsState.pendingStatusTransition = null;
                    delOpsState.statusFeedback = null;
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsStatusBtns = document.getElementById('delops-status-buttons');
            if (delOpsStatusBtns) {
                delOpsStatusBtns.addEventListener('click', (e) => {
                    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-delops-transition]') : e.target;
                    const targetStatus = btn && btn.getAttribute ? btn.getAttribute('data-delops-transition') : null;
                    if (!targetStatus || !delOpsState.selectedDeliveryId || delOpsState.updatingStatus) return;
                    const noteEl = document.getElementById('delops-status-note');
                    const noteVal = noteEl ? noteEl.value.trim() : '';
                    if (targetStatus === 'cancelled' || targetStatus === 'completed') {
                        delOpsState.statusFeedback = null;
                        delOpsState.pendingStatusTransition = {
                            deliveryId: delOpsState.selectedDeliveryId,
                            status: targetStatus
                        };
                        Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                    } else {
                        executeDeliveryStatusUpdate(delOpsState.selectedDeliveryId, targetStatus, noteVal);
                    }
                });
            }
            const delOpsConfirmCancelBtn = document.getElementById('btn-delops-status-confirm-cancel');
            if (delOpsConfirmCancelBtn) {
                delOpsConfirmCancelBtn.addEventListener('click', () => {
                    delOpsState.pendingStatusTransition = null;
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsConfirmSubmitBtn = document.getElementById('btn-delops-status-confirm');
            if (delOpsConfirmSubmitBtn) {
                delOpsConfirmSubmitBtn.addEventListener('click', () => {
                    if (!delOpsState.pendingStatusTransition || delOpsState.updatingStatus) return;
                    const noteEl = document.getElementById('delops-status-note');
                    const noteVal = noteEl ? noteEl.value.trim() : '';
                    executeDeliveryStatusUpdate(
                        delOpsState.pendingStatusTransition.deliveryId,
                        delOpsState.pendingStatusTransition.status,
                        noteVal
                    );
                });
            }
            const delOpsReqSelect = document.getElementById('delops-req-select');
            if (delOpsReqSelect) {
                delOpsReqSelect.addEventListener('change', () => {
                    delOpsState.selectedRequestId = delOpsReqSelect.value || '';
                    delOpsState.verifiedAddressMatch = false;
                    delOpsState.assignFeedback = null;
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsDeviceSelect = document.getElementById('delops-device-select');
            if (delOpsDeviceSelect) {
                delOpsDeviceSelect.addEventListener('change', () => {
                    delOpsState.selectedDeviceId = delOpsDeviceSelect.value || '';
                    delOpsState.selectedMissionId = '';
                    delOpsState.verifiedAddressMatch = false;
                    delOpsState.assignFeedback = null;
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsMissionSelect = document.getElementById('delops-mission-select');
            if (delOpsMissionSelect) {
                delOpsMissionSelect.addEventListener('change', () => {
                    delOpsState.selectedMissionId = delOpsMissionSelect.value || '';
                    delOpsState.verifiedAddressMatch = false;
                    delOpsState.assignFeedback = null;
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsVerifyCheckbox = document.getElementById('delops-verify-checkbox');
            if (delOpsVerifyCheckbox) {
                delOpsVerifyCheckbox.addEventListener('change', () => {
                    delOpsState.verifiedAddressMatch = Boolean(delOpsVerifyCheckbox.checked);
                    Pages.renderDeliveryOperationsPage(latestSnap, delOpsState);
                });
            }
            const delOpsCreateBtn = document.getElementById('btn-delops-create-assignment');
            if (delOpsCreateBtn) {
                delOpsCreateBtn.addEventListener('click', () => executeCreateDeliveryAssignment());
            }
            document.getElementById('alerts-page-list').addEventListener('click', async (e) => {
                const readBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-read-alert]') : e.target;
                const detBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-detail-alert]') : e.target;
                const readId = readBtn && readBtn.getAttribute ? readBtn.getAttribute('data-read-alert') : null;
                const detId = detBtn && detBtn.getAttribute ? detBtn.getAttribute('data-detail-alert') : null;
                if (readId) {
                    alertState.actionFeedback = null;
                    const res = await telemetry.markAlertRead(readId);
                    if (res && !res.ok && !res.inFlight) {
                        alertState.actionFeedback = {
                            kind: 'error',
                            message: tr('alerts.markOneFailed', 'Failed to mark alert {{id}} as read: {{err}}', {
                                id: readId,
                                err: res.error || tr('common.unavailable', 'Unavailable')
                            })
                        };
                        Pages.renderAlertsPage(latestSnap, alertState);
                    }
                }
                if (detId) {
                    lastAlertOpener = detBtn;
                    alertState.actionFeedback = null;
                    alertState.selectedAlertId = detId;
                    Pages.renderAlertsPage(latestSnap, alertState);
                    const detPanel = document.getElementById('alert-detail-panel');
                    if (detPanel && typeof detPanel.scrollIntoView === 'function') {
                        detPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                    }
                    const res = await telemetry.markAlertRead(detId);
                    if (res && !res.ok && !res.inFlight) {
                        alertState.actionFeedback = {
                            kind: 'error',
                            message: tr('alerts.markOneFailed', 'Failed to mark alert {{id}} as read: {{err}}', {
                                id: detId,
                                err: res.error || tr('common.unavailable', 'Unavailable')
                            })
                        };
                        Pages.renderAlertsPage(latestSnap, alertState);
                    }
                }
            });

            const opAuthBadgeBtn = document.getElementById('hdr-operator-auth-badge');
            if (opAuthBadgeBtn) {
                opAuthBadgeBtn.addEventListener('click', () => {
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
                    fb.textContent = tr('set.err.apiUrl', 'Invalid Backend API URL (must start with https:// or http://).');
                    fb.className = 'mc-body-text mc-status-text text-[#DC2626]';
                    return;
                }
                if (socketUrl && !/^https?:\/\/|^wss?:\/\//i.test(socketUrl)) {
                    fb.textContent = tr('set.err.wsUrl', 'Invalid Socket.IO URL (must start with https:// or http://).');
                    fb.className = 'mc-body-text mc-status-text text-[#DC2626]';
                    return;
                }

                const hLatRaw = document.getElementById('set-home-lat').value.trim();
                const hLngRaw = document.getElementById('set-home-lng').value.trim();
                const geoRaw = document.getElementById('set-geofence-m').value.trim();
                const geoFb = document.getElementById('geofence-form-feedback');
                const showGeoErr = (msg) => {
                    if (geoFb) {
                        geoFb.textContent = msg;
                        geoFb.className = 'mc-supporting-text mc-status-text text-[#DC2626]';
                    }
                    fb.textContent = msg;
                    fb.className = 'mc-body-text mc-status-text text-[#DC2626]';
                };
                if (geoFb) {
                    geoFb.textContent = '';
                    geoFb.className = 'hidden';
                }

                const hasLatText = hLatRaw !== '';
                const hasLngText = hLngRaw !== '';
                const hasGeoText = geoRaw !== '';

                if (hasLatText !== hasLngText) {
                    showGeoErr(tr('set.err.latLngPair', 'Home Latitude and Home Longitude must be entered together.'));
                    return;
                }

                let homeLat = null;
                let homeLng = null;
                if (hasLatText && hasLngText) {
                    homeLat = Number(hLatRaw);
                    homeLng = Number(hLngRaw);
                    if (!Number.isFinite(homeLat) || homeLat < -90 || homeLat > 90) {
                        showGeoErr(tr('set.err.latRange', 'Home Latitude must be a valid number between -90 and 90.'));
                        return;
                    }
                    if (!Number.isFinite(homeLng) || homeLng < -180 || homeLng > 180) {
                        showGeoErr(tr('set.err.lngRange', 'Home Longitude must be a valid number between -180 and 180.'));
                        return;
                    }
                }

                let geofenceRadiusM = null;
                if (hasGeoText) {
                    geofenceRadiusM = Number(geoRaw);
                    if (!Number.isFinite(geofenceRadiusM) || geofenceRadiusM < 10 || geofenceRadiusM > 50000) {
                        showGeoErr(tr('set.err.geoRange', 'Geofence Radius must be between 10 and 50,000 metres.'));
                        return;
                    }
                    if (homeLat === null || homeLng === null) {
                        showGeoErr(tr('set.err.geoNeedHome', 'Cannot enable Geofence Radius without valid Home Latitude and Home Longitude.'));
                        return;
                    }
                }

                const refreshEl = document.getElementById('set-refresh-ms');
                const refreshRaw = refreshEl ? String(refreshEl.value || '').trim() : '';
                const refreshMs = Number(refreshRaw);
                const refreshFb = document.getElementById('refresh-ms-feedback');
                if (refreshFb) {
                    refreshFb.textContent = '';
                    refreshFb.className = 'hidden';
                }
                if (refreshRaw === '' || !Number.isFinite(refreshMs) || refreshMs < 250 || refreshMs > 5000) {
                    const errMsg = tr('set.err.refreshRange', 'REST Poll Interval must be between 250 and 5,000 ms.');
                    if (refreshFb) {
                        refreshFb.textContent = errMsg;
                        refreshFb.className = 'mc-supporting-text mc-status-text text-[#DC2626] mt-1';
                    }
                    fb.textContent = errMsg;
                    fb.className = 'mc-body-text mc-status-text text-[#DC2626]';
                    if (refreshEl && typeof refreshEl.focus === 'function') refreshEl.focus();
                    return;
                }

                const battCellsRaw = document.getElementById('set-battery-cells')?.value || '';
                const batteryCellCount = battCellsRaw ? Number(battCellsRaw) : null;
                const opTokenEl = document.getElementById('set-operator-token');
                const pendingOpToken = opTokenEl ? opTokenEl.value.trim() : '';

                hasCenteredOnHardwareGps = false;
                pendingHomeFocus = homeLat !== null && homeLng !== null;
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
                    mapDefaultLayer: document.getElementById('set-map-layer').value,
                    followDroneDefault: document.getElementById('set-follow-default').checked,
                    notifyLowBattery: document.getElementById('set-notify-batt').checked,
                    notifyStale: document.getElementById('set-notify-stale').checked,
                    refreshMs: Math.round(refreshMs)
                });
                Pages.syncSettingsForm(telemetry.getSettings());
                followDrone = telemetry.getSettings().followDroneDefault;
                updateFollowBtnClass();
                syncMapOverlaysGeometry();
                if (pendingHomeFocus && (currentRoute === 'dashboard' || currentRoute === 'gps') && !(latestSnap && latestSnap.isLiveGps)) {
                    pendingHomeFocus = false;
                    focusMapOnConfiguredHome();
                }
                if (pendingOpToken) {
                    const authRes = await telemetry.loginOperator(pendingOpToken, apiUrl || socketUrl);
                    const authFb = document.getElementById('operator-auth-feedback');
                    if (authRes.ok) {
                        if (opTokenEl) opTokenEl.value = '';
                        if (authFb) {
                            authFb.textContent = authRes.expiresAt
                                ? tr('set.auth.activeExpires', 'Session active (expires {{time}}).', { time: new Date(authRes.expiresAt).toLocaleTimeString() })
                                : tr('set.auth.active', 'Session active.');
                            authFb.className = 'mc-supporting-text mc-status-text text-[#16A34A] mt-1.5';
                        }
                        fb.textContent = tr('set.savedAuthed', 'Settings saved and operator session authenticated.');
                        fb.className = 'mc-body-text mc-status-text text-[#16A34A]';
                    } else {
                        if (authFb) {
                            authFb.textContent = authRes.error || tr('set.auth.failed', 'Operator authentication failed.');
                            authFb.className = 'mc-supporting-text mc-status-text text-[#DC2626] mt-1.5';
                        }
                        fb.textContent = tr('set.savedAuthFailed', 'Settings saved, but sign-in failed: {{err}}', { err: authRes.error || 'Unauthorized' });
                        fb.className = 'mc-body-text mc-status-text text-[#DC2626]';
                    }
                } else {
                    fb.textContent = tr('set.savedApplied', 'Settings saved and applied.');
                    fb.className = 'mc-body-text mc-status-text text-[#16A34A]';
                }
                setTimeout(() => { fb.textContent = ''; }, 4000);
            });

            document.getElementById('btn-reset-settings').addEventListener('click', () => {
                if (!global.confirm(tr('set.confirmReset', 'Reset all operator settings to production defaults?'))) return;
                hasCenteredOnHardwareGps = false;
                pendingHomeFocus = false;
                const geoFb = document.getElementById('geofence-form-feedback');
                if (geoFb) {
                    geoFb.textContent = '';
                    geoFb.className = 'hidden';
                }
                const refreshFb = document.getElementById('refresh-ms-feedback');
                if (refreshFb) {
                    refreshFb.textContent = '';
                    refreshFb.className = 'hidden';
                }
                telemetry.resetSettings();
                followDrone = telemetry.getSettings().followDroneDefault;
                updateFollowBtnClass();
                Pages.syncSettingsForm(telemetry.getSettings());
                syncMapOverlaysGeometry();
                const fb = document.getElementById('settings-feedback');
                fb.textContent = tr('set.resetDone', 'Settings reset to defaults.');
                fb.className = 'mc-body-text mc-status-text text-[#2563EB]';
            });

            const testBtn = document.getElementById('btn-test-ws');
            testBtn.addEventListener('click', async () => {
                const fb = document.getElementById('settings-test-result');
                testBtn.disabled = true;
                testBtn.textContent = tr('set.testingBtn', 'Testing...');
                fb.textContent = tr('set.testingMsg', 'Testing backend REST & Socket.IO connectivity...');
                fb.className = 'mc-caption-label text-[#2563EB] mt-1.5';
                const res = await telemetry.testConnection(
                    document.getElementById('set-ws-url').value,
                    document.getElementById('set-api-url').value
                );
                testBtn.disabled = false;
                testBtn.textContent = tr('set.testBtn', 'Test');
                fb.textContent = res.ok
                    ? tr('set.testConnected', 'Connected: {{msg}}', { msg: res.message })
                    : tr('set.testFailed', 'Failed: {{msg}}', { msg: res.message });
                fb.className = res.ok
                    ? 'mc-supporting-text mc-status-text text-[#16A34A] mt-1.5'
                    : 'mc-supporting-text mc-status-text text-[#DC2626] mt-1.5';
            });

            const loginBtn = document.getElementById('btn-operator-login');
            const logoutBtn = document.getElementById('btn-operator-logout');
            if (loginBtn) {
                loginBtn.addEventListener('click', async () => {
                    const tokenInput = document.getElementById('set-operator-token');
                    const authFb = document.getElementById('operator-auth-feedback');
                    const apiInput = document.getElementById('set-api-url').value.trim() || document.getElementById('set-ws-url').value.trim();
                    loginBtn.disabled = true;
                    loginBtn.textContent = tr('set.auth.signingInBtn', 'Signing in...');
                    if (authFb) {
                        authFb.textContent = tr('set.auth.verifying', 'Verifying operator credentials...');
                        authFb.className = 'mc-caption-label text-[#2563EB] mt-1.5';
                    }
                    const res = await telemetry.loginOperator(tokenInput ? tokenInput.value : '', apiInput);
                    loginBtn.disabled = false;
                    loginBtn.textContent = tr('set.auth.signInBtn', 'Sign In');
                    if (res.ok) {
                        if (tokenInput) tokenInput.value = '';
                        if (authFb) {
                            authFb.textContent = res.expiresAt
                                ? tr('set.auth.activeExpires', 'Session active (expires {{time}}).', { time: new Date(res.expiresAt).toLocaleTimeString() })
                                : tr('set.auth.active', 'Session active.');
                            authFb.className = 'mc-supporting-text mc-status-text text-[#16A34A] mt-1.5';
                        }
                    } else if (authFb) {
                        authFb.textContent = res.error || tr('set.auth.failed', 'Operator authentication failed.');
                        authFb.className = 'mc-supporting-text mc-status-text text-[#DC2626] mt-1.5';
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
                        authFb.textContent = tr('set.auth.signedOut', 'Signed out. Operator session cleared.');
                        authFb.className = 'mc-caption-label mt-1.5';
                    }
                });
            }

            const camFullscreenBtn = document.getElementById('btn-cam-fullscreen');
            if (camFullscreenBtn && typeof Pages.toggleLiveVideoFullscreen === 'function') {
                camFullscreenBtn.addEventListener('click', () => Pages.toggleLiveVideoFullscreen());
            }

            document.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape') return;
                if (!rtlModal.classList.contains('hidden')) {
                    rtlModal.classList.add('hidden');
                    return;
                }
                const profileModal = document.getElementById('profile-modal');
                if (profileModal && !profileModal.classList.contains('hidden')) {
                    if (profileCtrl) profileCtrl.requestCloseModal();
                    return;
                }
                if (currentRoute === 'history' && historyState.selectedFlightId) {
                    closeHistoryDetail({ restoreFocus: true });
                    return;
                }
                if (currentRoute === 'alerts' && alertState.selectedAlertId) {
                    closeAlertDetail({ restoreFocus: true });
                    return;
                }
                if (setTargetMode) toggleSetTargetMode(false);
            }, globalListenerOpts);
        }

        global.addEventListener('hashchange', () => activateRoute(parseRouteFromHash()), globalListenerOpts);
        global.addEventListener('beforeunload', () => {
            if (medReqSearchTimer) {
                clearTimeout(medReqSearchTimer);
                medReqSearchTimer = null;
            }
            if (appEventsAbort) appEventsAbort.abort();
            cleanupDroneMarkerHandlers();
            if (typeof telemetry.stop === 'function') telemetry.stop();
            if (typeof Pages.cleanupLiveVideoViewer === 'function') Pages.cleanupLiveVideoViewer();
            if (typeof Pages.cleanupHistoryRouteViewer === 'function') Pages.cleanupHistoryRouteViewer();
        }, globalListenerOpts);
        initMapOnce();
        bindAllHandlers();
        telemetry.subscribe((snap) => {
            latestSnap = snap;
            renderCurrentPage(snap);
        });
        activateRoute(parseRouteFromHash());
        telemetry.start();
        if (typeof document !== 'undefined' && document.body && document.body.dataset) {
            document.body.dataset.mcReady = '1';
        }
    }

    global.MedicopterApp = { init: initApp };
})(window);
