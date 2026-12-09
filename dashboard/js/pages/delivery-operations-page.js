/**
 * Page: Operator Delivery Operations
 * Connects approved medicine requests, saved missions, authorized drones, and backend Delivery records.
 */
(function (global) {
    'use strict';

    const STATUS_META = {
        assigned: {
            labelKey: 'delops.status.assigned',
            labelFallback: 'Assigned',
            badgeCls: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
        },
        approved: {
            labelKey: 'delops.status.approved',
            labelFallback: 'Approved',
            badgeCls: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
        },
        dispatched: {
            labelKey: 'delops.status.dispatched',
            labelFallback: 'Dispatched',
            badgeCls: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
        },
        in_transit: {
            labelKey: 'delops.status.in_transit',
            labelFallback: 'In Progress',
            badgeCls: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
        },
        arrived: {
            labelKey: 'delops.status.arrived',
            labelFallback: 'Arrived',
            badgeCls: 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
        },
        completed: {
            labelKey: 'delops.status.completed',
            labelFallback: 'Completed',
            badgeCls: 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
        },
        cancelled: {
            labelKey: 'delops.status.cancelled',
            labelFallback: 'Cancelled',
            badgeCls: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
        }
    };

    const FILTER_KEYS = ['all', 'assigned', 'approved', 'dispatched', 'in_transit', 'arrived', 'completed', 'cancelled'];

    const TRANSITION_CONFIGS = {
        assigned: [
            { status: 'approved', labelKey: 'delops.action.approve', fallback: 'Approve', confirm: false, cls: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white' },
            { status: 'cancelled', labelKey: 'delops.action.cancel', fallback: 'Cancel', confirm: true, cls: 'bg-white hover:bg-[#FEE2E2] border border-[#FECACA] text-[#DC2626]' }
        ],
        approved: [
            { status: 'dispatched', labelKey: 'delops.action.dispatch', fallback: 'Dispatch', confirm: false, cls: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white' },
            { status: 'cancelled', labelKey: 'delops.action.cancel', fallback: 'Cancel', confirm: true, cls: 'bg-white hover:bg-[#FEE2E2] border border-[#FECACA] text-[#DC2626]' }
        ],
        dispatched: [
            { status: 'in_transit', labelKey: 'delops.action.inTransit', fallback: 'Mark In Progress', confirm: false, cls: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white' },
            { status: 'arrived', labelKey: 'delops.action.arrived', fallback: 'Mark Arrived', confirm: false, cls: 'bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] text-[#2563EB]' },
            { status: 'completed', labelKey: 'delops.action.complete', fallback: 'Complete', confirm: true, cls: 'bg-[#16A34A] hover:bg-[#15803D] text-white' },
            { status: 'cancelled', labelKey: 'delops.action.cancel', fallback: 'Cancel', confirm: true, cls: 'bg-white hover:bg-[#FEE2E2] border border-[#FECACA] text-[#DC2626]' }
        ],
        in_transit: [
            { status: 'arrived', labelKey: 'delops.action.arrived', fallback: 'Mark Arrived', confirm: false, cls: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white' },
            { status: 'completed', labelKey: 'delops.action.complete', fallback: 'Complete', confirm: true, cls: 'bg-[#16A34A] hover:bg-[#15803D] text-white' },
            { status: 'cancelled', labelKey: 'delops.action.cancel', fallback: 'Cancel', confirm: true, cls: 'bg-white hover:bg-[#FEE2E2] border border-[#FECACA] text-[#DC2626]' }
        ],
        arrived: [
            { status: 'completed', labelKey: 'delops.action.complete', fallback: 'Complete', confirm: true, cls: 'bg-[#16A34A] hover:bg-[#15803D] text-white' },
            { status: 'cancelled', labelKey: 'delops.action.cancel', fallback: 'Cancel', confirm: true, cls: 'bg-white hover:bg-[#FEE2E2] border border-[#FECACA] text-[#DC2626]' }
        ],
        completed: [],
        cancelled: []
    };

    function renderDeliveryLifecycleHtml(status, escapeHtml, tr) {
        if (status === 'cancelled') {
            return `<span class="mc-caption-label px-2.5 py-1 rounded-[6px] border bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]">${escapeHtml(tr('delops.status.cancelled', 'Cancelled'))}</span>`;
        }
        const stageIdx = status === 'assigned'
            ? 1
            : status === 'completed'
                ? 3
                : (status === 'approved' || status === 'dispatched' || status === 'in_transit' || status === 'arrived')
                    ? 2
                    : 0;
        const steps = [
            tr('delops.step.reqApproved', 'Request Approved'),
            tr('delops.step.assigned', 'Delivery Assigned'),
            tr('delops.step.inProgress', 'In Progress'),
            tr('delops.step.completed', 'Completed')
        ];
        return steps.map((label, idx) => {
            const done = idx < stageIdx || (idx === 3 && status === 'completed');
            const active = idx === stageIdx && !done;
            const cls = done
                ? 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
                : active
                    ? 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE] font-semibold'
                    : 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]';
            const arrow = idx < steps.length - 1 ? '<span class="text-[#94A3B8]">→</span>' : '';
            return `<span class="mc-caption-label px-2.5 py-1 rounded-[6px] border ${cls}">${escapeHtml(label)}</span>${arrow}`;
        }).join(' ');
    }

    const ACTIVE_SET = new Set(['assigned', 'approved', 'dispatched', 'in_transit', 'arrived']);

    function getDeliveryStatusMeta(status, tr) {
        const clean = String(status || '').trim().toLowerCase();
        const meta = STATUS_META[clean] || {
            labelKey: '',
            labelFallback: status || 'Unknown',
            badgeCls: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
        };
        return {
            label: meta.labelKey ? tr(meta.labelKey, meta.labelFallback) : meta.labelFallback,
            badgeCls: meta.badgeCls
        };
    }

    function formatOperatorDeliveryError(res, tr) {
        if (!res) return tr('delops.err.generic', 'Operation failed.');
        const code = String(res.code || '').toUpperCase();
        if (code === 'PATIENT_HAS_ACTIVE_DELIVERY') {
            return tr('delops.err.patientBusy', 'Patient already has an active delivery assignment.');
        }
        if (code === 'DEVICE_HAS_ACTIVE_DELIVERY') {
            return tr('delops.err.deviceBusy', 'Selected drone already has an active delivery assignment.');
        }
        if (code === 'REQUEST_HAS_ACTIVE_DELIVERY') {
            return tr('delops.err.requestBusy', 'Medicine request already has an active delivery assignment.');
        }
        if (code === 'INVALID_REQUEST_STATUS') {
            return tr('delops.err.requestNotApproved', 'Medicine request is not approved. Only approved requests can be assigned.');
        }
        if (code === 'MISSION_UNAVAILABLE') {
            return tr('delops.err.missionUnavailable', 'Selected mission is unavailable (Completed or Cancelled).');
        }
        if (code === 'MISSION_DEVICE_MISMATCH') {
            return tr('delops.err.missionDeviceMismatch', 'Selected mission belongs to a different drone and is incompatible.');
        }
        if (code === 'INVALID_DEVICE_ID') {
            return tr('delops.err.deviceUnauthorized', 'Selected drone/device is not authorized in backend configuration.');
        }
        if (code === 'DB_DISCONNECTED' || code === 'SERVICE_UNAVAILABLE' || code === 'NETWORK_ERROR' || res.status === 503) {
            return tr('delops.err.backendUnavailable', 'Backend service or database is unavailable. Check connection and retry.');
        }
        return res.error || tr('delops.err.generic', 'Operation failed.');
    }

    function computeEligibleApprovedRequests(state) {
        const allApproved = Array.isArray(state.approvedRequests) ? state.approvedRequests : [];
        const activeDeliveries = (Array.isArray(state.deliveries) ? state.deliveries : []).filter((d) => ACTIVE_SET.has(d.status));
        const activeReqIds = new Set(activeDeliveries.map((d) => d.medicineRequestId).filter(Boolean));
        return allApproved.filter((req) => req && req.status === 'approved' && !req.deliveryId && !activeReqIds.has(req.requestId));
    }

    function computeAuthorizedDevices(snap, state) {
        const set = new Set();
        if (Array.isArray(state.devices)) {
            state.devices.forEach((id) => {
                if (id && String(id).trim()) set.add(String(id).trim());
            });
        }
        if (snap && Array.isArray(snap.allowedDeviceIds)) {
            snap.allowedDeviceIds.forEach((id) => {
                if (id && String(id).trim()) set.add(String(id).trim());
            });
        }
        if (snap && Array.isArray(snap.availableDevices)) {
            snap.availableDevices.forEach((d) => {
                if (d && d.deviceId && String(d.deviceId).trim()) set.add(String(d.deviceId).trim());
            });
        }
        return Array.from(set);
    }

    function computeCompatibleMissions(snap, state, deviceId) {
        const allMissions = Array.isArray(state.missions) && state.missions.length
            ? state.missions
            : (snap && Array.isArray(snap.missions) ? snap.missions : []);
        const fallbackDevice = (snap && snap.settings && snap.settings.droneId) || 'MEDICOPTER-01';
        return allMissions.filter((m) => {
            if (!m || m.status === 'Cancelled' || m.status === 'Completed') return false;
            const mDev = String(m.deviceId || fallbackDevice).trim();
            return !deviceId || mDev === deviceId;
        });
    }

    function renderDeliveryOperationsPage(snap, state) {
        const { escapeHtml, formatLocalDateTime, formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n
            ? i18n.t
            : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));

        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(val ?? '');
        };

        const deliveries = Array.isArray(state.deliveries) ? state.deliveries : [];
        const activeDeliveries = deliveries.filter((d) => ACTIVE_SET.has(d.status));
        const busyDroneMap = new Map(activeDeliveries.map((d) => [d.deviceId, d.deliveryId]));

        // Tab badge reflects real active deliveries count
        const tabBadge = document.getElementById('mc-tab-delivery-badge');
        if (tabBadge) {
            tabBadge.textContent = String(activeDeliveries.length);
            tabBadge.classList.toggle('hidden', activeDeliveries.length <= 0);
        }

        const lastSyncedEl = document.getElementById('delops-last-updated');
        if (lastSyncedEl) {
            lastSyncedEl.textContent = state.lastFetchedAt
                ? tr('delops.lastUpdated', 'Last synced {{time}}', { time: formatLocalTime(state.lastFetchedAt, 'Just now') })
                : tr('delops.notLoadedYet', 'Not synced yet');
        }

        const refreshBtn = document.getElementById('btn-delops-refresh');
        if (refreshBtn) refreshBtn.disabled = Boolean(state.loading);

        // Auth / Error banners (strictly one visible status banner for load failure)
        const needsAuth = Boolean(state.authError || (snap && snap.operatorAuthRequired && !snap.operatorAuthenticated));
        const showErr = Boolean(state.error && !needsAuth);
        const errBanner = document.getElementById('delops-error-banner');
        const errText = document.getElementById('delops-error-text');
        if (errBanner && errText) {
            errBanner.classList.toggle('hidden', !showErr);
            if (showErr) errText.textContent = state.error;
        }

        const authNotice = document.getElementById('delops-auth-notice');
        if (authNotice) {
            authNotice.classList.toggle('hidden', !needsAuth);
        }

        // Loading indicator
        const loadingEl = document.getElementById('delops-loading-state');
        if (loadingEl) {
            loadingEl.classList.toggle('hidden', !(state.loading && !deliveries.length));
        }

        // Filter buttons styling + counts
        const counts = { all: deliveries.length };
        FILTER_KEYS.forEach((k) => {
            if (k !== 'all') counts[k] = 0;
        });
        deliveries.forEach((d) => {
            if (Object.prototype.hasOwnProperty.call(counts, d.status)) {
                counts[d.status] += 1;
            }
        });
        document.querySelectorAll('.delops-filter-btn').forEach((btn) => {
            const key = btn.getAttribute('data-delops-filter') || 'all';
            const active = (state.statusFilter || 'all') === key;
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
            btn.className = active
                ? 'delops-filter-btn mc-btn-compact h-8 px-3 rounded-[8px] bg-[#2563EB] text-white border border-[#2563EB] transition-colors'
                : 'delops-filter-btn mc-btn-compact h-8 px-3 rounded-[8px] bg-white hover:bg-[#F8FAFC] text-[#64748B] border border-[#E2E8F0] transition-colors';
            const labelBase = key === 'all' ? tr('delops.filter.all', 'All') : getDeliveryStatusMeta(key, tr).label;
            btn.textContent = `${labelBase} (${counts[key] ?? 0})`;
        });

        // Filtered table rows
        const filteredDeliveries = state.statusFilter && state.statusFilter !== 'all'
            ? deliveries.filter((d) => d.status === state.statusFilter)
            : deliveries;

        const tbody = document.getElementById('delops-table-body');
        if (tbody) {
            if (state.loading && !deliveries.length) {
                tbody.innerHTML = '';
            } else if (!filteredDeliveries.length) {
                const emptyMsg = state.statusFilter && state.statusFilter !== 'all'
                    ? tr('delops.emptyFiltered', 'No deliveries match this filter.')
                    : tr('delops.empty', 'No delivery records yet.');
                tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center mc-body-text text-[#64748B]">${escapeHtml(emptyMsg)}</td></tr>`;
            } else {
                tbody.innerHTML = filteredDeliveries.map((d) => {
                    const st = getDeliveryStatusMeta(d.status, tr);
                    const isSelected = state.selectedDeliveryId === d.deliveryId;
                    const rowCls = isSelected ? 'bg-[#EFF6FF]/60' : 'hover:bg-[#F8FAFC]';
                    const destName = d.destination && d.destination.name ? d.destination.name : 'N/A';
                    const reqText = d.medicineRequestId
                        ? `<div class="mc-supporting-text mc-tech-value text-[#64748B]">${escapeHtml(d.medicineRequestId)}</div>`
                        : `<div class="mc-supporting-text text-[#94A3B8]">${escapeHtml(tr('delops.unlinked', 'Unlinked'))}</div>`;
                    const missionLabel = d.title ? `${d.missionId || ''} · ${d.title}` : (d.missionId || 'N/A');
                    return `<tr class="${rowCls} transition-colors">
                        <td class="px-3 py-2.5 mc-tech-value font-semibold text-[#1E293B] whitespace-nowrap">${escapeHtml(d.deliveryId)}</td>
                        <td class="px-3 py-2.5 text-[#1E293B] whitespace-nowrap">
                            <div class="mc-tech-value">${escapeHtml(d.patientId || 'N/A')}</div>
                            ${reqText}
                        </td>
                        <td class="px-3 py-2.5 text-[#1E293B] min-w-[110px]">${escapeHtml(d.payloadSummary || 'N/A')}</td>
                        <td class="px-3 py-2.5 text-[#1E293B] min-w-[130px]">
                            <div class="font-medium">${escapeHtml(missionLabel)}</div>
                            <div class="mc-supporting-text text-[#64748B]"><span class="mc-tech-value">${escapeHtml(d.deviceId || 'N/A')}</span> · ${escapeHtml(destName)}</div>
                        </td>
                        <td class="px-3 py-2.5 whitespace-nowrap"><span class="mc-caption-label px-2 py-0.5 rounded-[6px] border ${st.badgeCls}">${escapeHtml(st.label)}</span></td>
                        <td class="px-3 py-2.5 mc-supporting-text tabular-nums whitespace-nowrap">${escapeHtml(formatLocalDateTime(d.assignedAt, 'N/A'))}</td>
                        <td class="px-3 py-2.5 mc-supporting-text tabular-nums whitespace-nowrap">${escapeHtml(formatLocalDateTime(d.updatedAt, 'N/A'))}</td>
                        <td class="px-3 py-2.5 text-right whitespace-nowrap"><button type="button" data-delops-select="${escapeHtml(d.deliveryId)}" class="mc-btn-compact h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] transition-colors">${escapeHtml(tr('delops.manageBtn', 'Manage'))}</button></td>
                    </tr>`;
                }).join('');
            }
        }

        // Selected delivery detail & transitions panel
        const detailPanel = document.getElementById('delops-detail-panel');
        const selected = state.selectedDetail || deliveries.find((d) => d.deliveryId === state.selectedDeliveryId) || null;
        if (detailPanel) {
            if (!selected) {
                detailPanel.classList.add('hidden');
            } else {
                detailPanel.classList.remove('hidden');
                const stMeta = getDeliveryStatusMeta(selected.status, tr);
                setText('delops-det-id', selected.deliveryId);
                const detBadge = document.getElementById('delops-det-status-badge');
                if (detBadge) {
                    detBadge.textContent = stMeta.label;
                    detBadge.className = `mc-badge px-2.5 py-0.5 rounded-[6px] border ${stMeta.badgeCls}`;
                }
                const lifecycleEl = document.getElementById('delops-det-lifecycle');
                if (lifecycleEl) {
                    lifecycleEl.innerHTML = renderDeliveryLifecycleHtml(selected.status, escapeHtml, tr);
                }
                setText('delops-det-patient', selected.patientId || 'N/A');
                setText('delops-det-request-id', selected.medicineRequestId || tr('delops.unlinked', 'Unlinked'));
                setText('delops-det-device', selected.deviceId || 'N/A');
                setText('delops-det-mission', `${selected.missionId || 'N/A'}${selected.title ? ' · ' + selected.title : ''}`);
                setText('delops-det-payload', selected.payloadSummary || 'N/A');
                const dLat = selected.destination && typeof selected.destination.lat === 'number' ? selected.destination.lat.toFixed(6) : 'N/A';
                const dLng = selected.destination && typeof selected.destination.lng === 'number' ? selected.destination.lng.toFixed(6) : 'N/A';
                setText('delops-det-destination', `${selected.destination && selected.destination.name ? selected.destination.name : 'N/A'} (${dLat}, ${dLng})`);
                setText('delops-det-assigned-at', formatLocalDateTime(selected.assignedAt, 'N/A'));
                setText('delops-det-updated-at', formatLocalDateTime(selected.updatedAt, 'N/A'));

                const noteEl = document.getElementById('delops-status-note');
                if (noteEl) noteEl.disabled = Boolean(state.updatingStatus);

                const actionsWrap = document.getElementById('delops-status-buttons');
                const allowed = TRANSITION_CONFIGS[selected.status] || [];
                if (actionsWrap) {
                    if (!allowed.length) {
                        actionsWrap.innerHTML = `<span class="mc-supporting-text">${escapeHtml(tr('delops.terminalNotice', 'This delivery is in a terminal state ({{status}}); no further transitions are permitted.', { status: stMeta.label }))}</span>`;
                    } else {
                        actionsWrap.innerHTML = allowed.map((cfg) => {
                            const disabledAttr = state.updatingStatus ? 'disabled' : '';
                            return `<button type="button" data-delops-transition="${escapeHtml(cfg.status)}" ${disabledAttr}
                                class="mc-btn h-9 px-3.5 rounded-[8px] transition-colors disabled:opacity-50 ${cfg.cls}">${escapeHtml(tr(cfg.labelKey, cfg.fallback))}</button>`;
                        }).join('');
                    }
                }

                const confirmBox = document.getElementById('delops-status-confirm-box');
                const confirmText = document.getElementById('delops-status-confirm-text');
                const confirmBtn = document.getElementById('btn-delops-status-confirm');
                if (confirmBox && confirmText && confirmBtn) {
                    const pend = state.pendingStatusTransition;
                    if (pend && pend.deliveryId === selected.deliveryId) {
                        const targetMeta = getDeliveryStatusMeta(pend.status, tr);
                        confirmText.textContent = tr('delops.confirmTransitionPrompt', 'Confirm updating {{id}} to {{status}}?', {
                            id: selected.deliveryId,
                            status: targetMeta.label
                        });
                        confirmBtn.disabled = Boolean(state.updatingStatus);
                        confirmBox.classList.remove('hidden');
                    } else {
                        confirmBox.classList.add('hidden');
                    }
                }

                const statusFbEl = document.getElementById('delops-status-feedback');
                if (global.MedicopterUIHelpers && typeof global.MedicopterUIHelpers.renderFeedbackBanner === 'function') {
                    global.MedicopterUIHelpers.renderFeedbackBanner(statusFbEl, state.statusFeedback, { compact: true });
                }

                const timelineEl = document.getElementById('delops-det-timeline');
                if (timelineEl) {
                    const entries = Array.isArray(selected.timeline) ? selected.timeline : [];
                    if (!entries.length) {
                        timelineEl.innerHTML = `<p class="mc-supporting-text">${escapeHtml(tr('delops.noTimeline', 'No timeline entries recorded yet.'))}</p>`;
                    } else {
                        timelineEl.innerHTML = entries.map((entry) => {
                            const est = getDeliveryStatusMeta(entry.status, tr);
                            return `<div class="p-2.5 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col gap-1">
                                <div class="flex items-center justify-between gap-2 flex-wrap">
                                    <span class="mc-caption-label px-2 py-0.5 rounded-[6px] border ${est.badgeCls}">${escapeHtml(est.label)}</span>
                                    <span class="mc-supporting-text mc-tech-value tabular-nums">${escapeHtml(formatLocalDateTime(entry.timestamp, 'N/A'))}</span>
                                </div>
                                <p class="mc-body-text leading-snug">${escapeHtml(entry.message)}</p>
                            </div>`;
                        }).join('');
                    }
                }
            }
        }

        // Area B: New Delivery Assignment form
        const eligibleReqs = computeEligibleApprovedRequests(state);
        const authorizedDevices = computeAuthorizedDevices(snap, state);

        if (state.selectedRequestId && !eligibleReqs.some((r) => r.requestId === state.selectedRequestId)) {
            state.selectedRequestId = '';
            state.verifiedAddressMatch = false;
        }
        if (!state.selectedDeviceId || (authorizedDevices.length && !authorizedDevices.includes(state.selectedDeviceId))) {
            state.selectedDeviceId = authorizedDevices[0] || '';
        }

        const compatibleMissions = computeCompatibleMissions(snap, state, state.selectedDeviceId);
        if (state.selectedMissionId && !compatibleMissions.some((m) => m.id === state.selectedMissionId)) {
            state.selectedMissionId = '';
            state.verifiedAddressMatch = false;
        }

        // Request dropdown (ONLY approved unassigned requests)
        const reqSelect = document.getElementById('delops-req-select');
        if (reqSelect) {
            const opts = [`<option value="">${escapeHtml(eligibleReqs.length
                ? tr('delops.assign.selectReqPh', 'Select an approved medicine request...')
                : tr('delops.assign.noEligibleReq', 'No approved medicine requests waiting for assignment'))}</option>`];
            eligibleReqs.forEach((req) => {
                const patName = req.patientDisplayName || req.patientId || 'Patient';
                const medLabel = req.strength ? `${req.medicineName} (${req.strength})` : req.medicineName;
                const label = `${req.requestId} · ${patName} · ${medLabel} · ${req.locality}`;
                opts.push(`<option value="${escapeHtml(req.requestId)}">${escapeHtml(label)}</option>`);
            });
            reqSelect.innerHTML = opts.join('');
            reqSelect.value = state.selectedRequestId || '';
            reqSelect.disabled = Boolean(state.creatingAssignment || !eligibleReqs.length);
        }

        // Request verification preview
        const selectedReq = eligibleReqs.find((r) => r.requestId === state.selectedRequestId) || null;
        const reqPreview = document.getElementById('delops-req-preview');
        if (reqPreview) {
            if (!selectedReq) {
                reqPreview.classList.add('hidden');
            } else {
                reqPreview.classList.remove('hidden');
                setText('delops-prev-req-id', selectedReq.requestId);
                setText('delops-prev-patient-name', selectedReq.patientDisplayName || tr('common.unavailable', 'Unavailable'));
                setText('delops-prev-patient-id', selectedReq.patientId || 'N/A');
                setText('delops-prev-patient-phone', selectedReq.patientPhoneMasked || tr('common.unavailable', 'Unavailable'));
                setText('delops-prev-medicine', selectedReq.strength ? `${selectedReq.medicineName} (${selectedReq.strength})` : selectedReq.medicineName);
                setText('delops-prev-form-qty', `${selectedReq.medicineForm || ''} · ${selectedReq.quantity} ${selectedReq.quantityUnit || ''}`);
                setText('delops-prev-instructions', selectedReq.instructions || tr('medreq.noneProvided', 'None provided'));
                setText('delops-prev-address', selectedReq.deliveryAddress);
                setText('delops-prev-locality-pin', `${selectedReq.locality} · PIN ${selectedReq.pinCode}`);
                setText('delops-prev-landmark', selectedReq.landmark || tr('medreq.noneProvided', 'None provided'));
            }
        }

        // Authorized drone dropdown
        const devSelect = document.getElementById('delops-device-select');
        if (devSelect) {
            if (!authorizedDevices.length) {
                devSelect.innerHTML = `<option value="">${escapeHtml(tr('delops.assign.noDevices', 'No authorized drones configured'))}</option>`;
                devSelect.value = '';
                devSelect.disabled = true;
            } else {
                devSelect.innerHTML = authorizedDevices.map((devId) => {
                    const busyId = busyDroneMap.get(devId);
                    const suffix = busyId ? ` (${tr('delops.assign.busySuffix', 'Active: {{id}}', { id: busyId })})` : '';
                    return `<option value="${escapeHtml(devId)}">${escapeHtml(devId + suffix)}</option>`;
                }).join('');
                devSelect.value = state.selectedDeviceId || authorizedDevices[0];
                devSelect.disabled = Boolean(state.creatingAssignment);
            }
        }

        // Compatible saved missions dropdown
        const misSelect = document.getElementById('delops-mission-select');
        if (misSelect) {
            const opts = [`<option value="">${escapeHtml(compatibleMissions.length
                ? tr('delops.assign.selectMisPh', 'Select a compatible saved mission...')
                : tr('delops.assign.noCompatibleMisOpt', 'No eligible saved mission for selected drone'))}</option>`];
            compatibleMissions.forEach((m) => {
                const coords = typeof m.lat === 'number' && typeof m.lng === 'number'
                    ? `${m.lat.toFixed(4)}, ${m.lng.toFixed(4)}`
                    : 'N/A';
                opts.push(`<option value="${escapeHtml(m.id)}">${escapeHtml(`${m.id} · ${m.title} · ${m.destinationName} (${coords})`)}</option>`);
            });
            misSelect.innerHTML = opts.join('');
            misSelect.value = state.selectedMissionId || '';
            misSelect.disabled = Boolean(state.creatingAssignment || !compatibleMissions.length);
        }

        const noMisNotice = document.getElementById('delops-no-mission-notice');
        if (noMisNotice) {
            noMisNotice.classList.toggle('hidden', needsAuth || showErr || compatibleMissions.length > 0 || Boolean(state.loading) || !state.selectedDeviceId);
        }

        const selectedMission = compatibleMissions.find((m) => m.id === state.selectedMissionId) || null;
        const misPreview = document.getElementById('delops-mission-preview');
        if (misPreview) {
            if (!selectedMission) {
                misPreview.classList.add('hidden');
            } else {
                misPreview.classList.remove('hidden');
                setText('delops-prev-mis-id', selectedMission.id);
                setText('delops-prev-mis-title', selectedMission.title);
                setText('delops-prev-mis-status', selectedMission.status || 'Saved Config');
                setText('delops-prev-mis-device', selectedMission.deviceId || state.selectedDeviceId || 'N/A');
                setText('delops-prev-mis-dest', selectedMission.destinationName || 'N/A');
                const latStr = typeof selectedMission.lat === 'number' ? selectedMission.lat.toFixed(6) : 'N/A';
                const lngStr = typeof selectedMission.lng === 'number' ? selectedMission.lng.toFixed(6) : 'N/A';
                setText('delops-prev-mis-coords', `${latStr}, ${lngStr}`);
                setText('delops-prev-mis-payload', selectedMission.payloadName || 'N/A');
            }
        }

        const verifyCheckbox = document.getElementById('delops-verify-checkbox');
        if (verifyCheckbox) {
            verifyCheckbox.checked = Boolean(state.verifiedAddressMatch);
            verifyCheckbox.disabled = Boolean(state.creatingAssignment || !selectedReq || !selectedMission);
        }

        const submitBtn = document.getElementById('btn-delops-create-assignment');
        if (submitBtn) {
            const canSubmit = Boolean(
                selectedReq &&
                state.selectedDeviceId &&
                selectedMission &&
                state.verifiedAddressMatch &&
                !state.creatingAssignment
            );
            submitBtn.disabled = !canSubmit;
        }

        const assignFbEl = document.getElementById('delops-assign-feedback');
        if (global.MedicopterUIHelpers && typeof global.MedicopterUIHelpers.renderFeedbackBanner === 'function') {
            global.MedicopterUIHelpers.renderFeedbackBanner(assignFbEl, state.assignFeedback);
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderDeliveryOperationsPage = renderDeliveryOperationsPage;
    global.MedicopterPages.formatOperatorDeliveryError = formatOperatorDeliveryError;
    global.MedicopterPages.getDeliveryStatusMeta = getDeliveryStatusMeta;
})(window);
