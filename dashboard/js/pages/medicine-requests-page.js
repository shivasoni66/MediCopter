/**
 * Page: Operator Medicine Requests Management
 * Displays real backend requests with filtering, pagination, safe details, and review actions.
 */
(function (global) {
    'use strict';

    const STATUS_META = {
        pending_review: {
            labelKey: 'medreq.status.pending_review',
            labelFallback: 'Pending',
            badgeCls: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
        },
        under_review: {
            labelKey: 'medreq.status.under_review',
            labelFallback: 'Under Review',
            badgeCls: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
        },
        approved: {
            labelKey: 'medreq.status.approved',
            labelFallback: 'Approved',
            badgeCls: 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
        },
        assigned: {
            labelKey: 'medreq.status.assigned',
            labelFallback: 'Assigned',
            badgeCls: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
        },
        rejected: {
            labelKey: 'medreq.status.rejected',
            labelFallback: 'Rejected',
            badgeCls: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
        },
        cancelled: {
            labelKey: 'medreq.status.cancelled',
            labelFallback: 'Cancelled',
            badgeCls: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
        },
        fulfilled: {
            labelKey: 'medreq.status.fulfilled',
            labelFallback: 'Completed',
            badgeCls: 'bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]'
        }
    };

    const ACTION_CONFIGS = {
        pending_review: [
            { status: 'under_review', labelKey: 'medreq.action.startReview', fallback: 'Start Review', confirm: false, cls: 'bg-[#2563EB] hover:bg-[#1D4ED8] text-white' },
            { status: 'approved', labelKey: 'medreq.action.approve', fallback: 'Approve', confirm: false, cls: 'bg-[#16A34A] hover:bg-[#15803D] text-white' },
            { status: 'rejected', labelKey: 'medreq.action.reject', fallback: 'Reject', confirm: true, cls: 'bg-[#DC2626] hover:bg-[#B91C1C] text-white' }
        ],
        under_review: [
            { status: 'approved', labelKey: 'medreq.action.approve', fallback: 'Approve', confirm: false, cls: 'bg-[#16A34A] hover:bg-[#15803D] text-white' },
            { status: 'rejected', labelKey: 'medreq.action.reject', fallback: 'Reject', confirm: true, cls: 'bg-[#DC2626] hover:bg-[#B91C1C] text-white' }
        ],
        approved: [
            { status: 'fulfilled', labelKey: 'medreq.action.fulfill', fallback: 'Mark Completed', confirm: true, cls: 'bg-[#16A34A] hover:bg-[#15803D] text-white' },
            { status: 'cancelled', labelKey: 'medreq.action.cancel', fallback: 'Cancel', confirm: true, cls: 'bg-white hover:bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626]' }
        ]
    };

    function getStatusMeta(status, tr, item = null) {
        const clean = String(status || '').trim().toLowerCase();
        const effectiveKey = clean === 'approved' && item && item.deliveryId ? 'assigned' : clean;
        const meta = STATUS_META[effectiveKey] || {
            labelKey: '',
            labelFallback: status || 'Unknown',
            badgeCls: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
        };
        return {
            label: meta.labelKey ? tr(meta.labelKey, meta.labelFallback) : meta.labelFallback,
            badgeCls: meta.badgeCls
        };
    }

    const FORM_LABELS = {
        tablet: 'Tablet',
        capsule: 'Capsule',
        syrup: 'Syrup',
        injection: 'Injection',
        drops: 'Drops',
        cream: 'Cream',
        other: 'Other'
    };

    const UNIT_LABELS = {
        tablets: 'Tablets',
        capsules: 'Capsules',
        strips: 'Strips',
        bottles: 'Bottles',
        packs: 'Packs',
        units: 'Units',
        other: 'Other'
    };

    function formatReqForm(form) {
        return FORM_LABELS[String(form || '').toLowerCase()] || (form || 'Other');
    }

    function formatReqUnit(unit) {
        return UNIT_LABELS[String(unit || '').toLowerCase()] || (unit || 'Units');
    }

    function renderMedicineRequestsPage(snap, state) {
        const { escapeHtml, formatLocalDateTime, formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n
            ? i18n.t
            : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));

        const summary = state.summary || {
            total: 0,
            pending_review: 0,
            under_review: 0,
            approved: 0,
            rejected: 0,
            cancelled: 0,
            fulfilled: 0
        };

        const setText = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.textContent = String(val ?? '');
        };

        setText('medreq-stat-total', summary.total ?? 0);
        setText('medreq-stat-pending', summary.pending_review ?? 0);
        setText('medreq-stat-under-review', summary.under_review ?? 0);
        setText('medreq-stat-approved', summary.approved ?? 0);
        setText('medreq-stat-rejected', summary.rejected ?? 0);
        setText('medreq-stat-fulfilled', summary.fulfilled ?? 0);

        const lastUpdatedEl = document.getElementById('medreq-last-updated');
        if (lastUpdatedEl) {
            lastUpdatedEl.textContent = state.lastFetchedAt
                ? tr('medreq.lastUpdated', 'Last synced {{time}}', { time: formatLocalTime(state.lastFetchedAt, 'Just now') })
                : tr('medreq.notLoadedYet', 'Not loaded yet');
        }

        const refreshBtn = document.getElementById('btn-medreq-refresh');
        if (refreshBtn) {
            refreshBtn.disabled = Boolean(state.loading);
        }

        const errBanner = document.getElementById('medreq-error-banner');
        const errText = document.getElementById('medreq-error-text');
        if (errBanner && errText) {
            const showErr = Boolean(state.error && !state.authError);
            errBanner.classList.toggle('hidden', !showErr);
            if (showErr) errText.textContent = state.error;
        }

        const loadingEl = document.getElementById('medreq-loading-state');
        if (loadingEl) {
            loadingEl.classList.toggle('hidden', !(state.loading && !state.items.length));
        }

        const sortEl = document.getElementById('medreq-filter-sort');
        if (sortEl && state.sortOrder) {
            sortEl.value = state.sortOrder;
        }

        const tbody = document.getElementById('medreq-table-body');
        if (tbody) {
            if (state.loading && !state.items.length) {
                tbody.innerHTML = '';
            } else if (!state.items.length) {
                if (state.authError) {
                    const authMsg = tr('medreq.authRequired', 'Operator sign-in required to manage requests.');
                    const signInLabel = tr('delops.signInSettings', 'Sign In in Settings');
                    tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-8 text-center">
                        <div class="flex flex-col items-center gap-3">
                            <span class="mc-body-text text-[#92400E]">${escapeHtml(authMsg)}</span>
                            <button type="button" data-goto="settings" class="mc-btn-compact h-8 px-3 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white transition-colors">${escapeHtml(signInLabel)}</button>
                        </div>
                    </td></tr>`;
                } else {
                    const hasActiveFilters = Boolean(
                        (state.statusFilter && state.statusFilter !== 'all') ||
                        state.searchQuery ||
                        state.dateFrom ||
                        state.dateTo
                    );
                    const emptyText = hasActiveFilters
                        ? tr('medreq.noFilterResults', 'No medicine requests match the current filters.')
                        : tr('medreq.empty', 'No medicine requests.');
                    tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center mc-body-text text-[#64748B]">${escapeHtml(emptyText)}</td></tr>`;
                }
            } else {
                tbody.innerHTML = state.items.map((item) => {
                    const st = getStatusMeta(item.status, tr, item);
                    const isSelected = state.selectedRequestId === item.requestId;
                    const rowHighlight = isSelected ? 'bg-[#EFF6FF]/60' : 'hover:bg-[#F8FAFC]';
                    const patientLabel = item.patientDisplayName || item.patientId || 'N/A';
                    const medTitle = item.strength ? `${item.medicineName} (${item.strength})` : item.medicineName;
                    const qtyText = `${item.quantity} ${formatReqUnit(item.quantityUnit)}`;
                    const isWaitingAssignment = !item.deliveryId &&
                        (item.status === 'pending_review' || item.status === 'under_review' || item.status === 'approved');
                    const deliveryCell = item.deliveryId
                        ? `<span class="mc-tech-value font-medium text-[#2563EB]">${escapeHtml(item.deliveryId)}</span>`
                        : isWaitingAssignment
                            ? `<span class="mc-supporting-text text-[#64748B]">${escapeHtml(tr('medreq.delivery.waiting', 'Waiting for drone assignment'))}</span>`
                            : '<span class="text-[#94A3B8]">—</span>';
                    const statusExtra = item.status === 'pending_review' && !item.deliveryId
                        ? `<div class="mc-supporting-text text-[#64748B] mt-1">${escapeHtml(tr('medreq.delivery.waiting', 'Waiting for drone assignment'))}</div>`
                        : '';
                    return `<tr class="${rowHighlight} transition-colors">
                        <td class="px-4 py-3.5 text-[#1E293B] min-w-[140px]">
                            <div class="font-medium">${escapeHtml(patientLabel)}</div>
                            <div class="mc-supporting-text mc-tech-value">${escapeHtml(item.requestId)}</div>
                        </td>
                        <td class="px-4 py-3.5 text-[#1E293B] min-w-[150px] font-medium">${escapeHtml(medTitle)}</td>
                        <td class="px-4 py-3.5 text-[#1E293B] whitespace-nowrap tabular-nums">${escapeHtml(formatReqForm(item.medicineForm))} · ${escapeHtml(qtyText)}</td>
                        <td class="px-4 py-3.5 text-[#64748B] whitespace-nowrap tabular-nums">${escapeHtml(formatLocalDateTime(item.createdAt, 'N/A'))}</td>
                        <td class="px-4 py-3.5">${deliveryCell}</td>
                        <td class="px-4 py-3.5"><span class="mc-caption-label px-2 py-0.5 rounded-[6px] border ${st.badgeCls}">${escapeHtml(st.label)}</span>${statusExtra}</td>
                        <td class="px-4 py-3.5 text-right whitespace-nowrap"><button type="button" data-medreq-view="${escapeHtml(item.requestId)}" class="mc-btn-compact h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] transition-colors">${escapeHtml(tr('medreq.viewDetails', 'View'))}</button></td>
                    </tr>`;
                }).join('');
            }
        }

        const total = Number(state.total || 0);
        const page = Number(state.page || 1);
        const limit = Number(state.limit || 20);
        const totalPages = Math.max(1, Math.ceil(total / limit));
        setText('medreq-pagination-info', tr('medreq.paginationInfo', 'Page {{page}} of {{totalPages}} · {{total}} total requests', {
            page,
            totalPages,
            total
        }));
        const prevBtn = document.getElementById('btn-medreq-prev');
        const nextBtn = document.getElementById('btn-medreq-next');
        if (prevBtn) prevBtn.disabled = page <= 1 || Boolean(state.loading);
        if (nextBtn) nextBtn.disabled = page >= totalPages || Boolean(state.loading);

        // Detail panel
        const detailPanel = document.getElementById('medreq-detail-panel');
        const selected = state.selectedDetail || state.items.find((r) => r.requestId === state.selectedRequestId) || null;
        if (!detailPanel) return;

        if (!selected) {
            detailPanel.classList.add('hidden');
            return;
        }

        detailPanel.classList.remove('hidden');
        setText('medreq-det-id', selected.requestId);
        const badgeEl = document.getElementById('medreq-det-status-badge');
        if (badgeEl) {
            const st = getStatusMeta(selected.status, tr, selected);
            badgeEl.textContent = st.label;
            badgeEl.className = `mc-badge px-2.5 py-0.5 rounded-[6px] border ${st.badgeCls}`;
        }

        setText('medreq-det-patient-name', selected.patientDisplayName || tr('common.unavailable', 'Unavailable'));
        setText('medreq-det-patient-phone', selected.patientPhoneMasked || tr('common.unavailable', 'Unavailable'));
        setText('medreq-det-patient-id', selected.patientId || tr('common.na', 'N/A'));
        setText('medreq-det-medicine', selected.strength ? `${selected.medicineName} (${selected.strength})` : selected.medicineName);
        setText('medreq-det-form-qty', `${formatReqForm(selected.medicineForm)} · ${selected.quantity} ${formatReqUnit(selected.quantityUnit)}`);
        setText('medreq-det-instructions', selected.instructions || tr('medreq.noneProvided', 'None provided'));
        setText('medreq-det-address', selected.deliveryAddress);
        setText('medreq-det-locality-pin', `${selected.locality} · PIN ${selected.pinCode}`);
        setText('medreq-det-landmark', selected.landmark || tr('medreq.noneProvided', 'None provided'));
        setText('medreq-det-submitted', formatLocalDateTime(selected.createdAt, 'N/A'));

        const delRow = document.getElementById('medreq-det-delivery-row');
        const delIdEl = document.getElementById('medreq-det-delivery-id');
        if (delRow && delIdEl) {
            const hasLinkedDel = Boolean(selected.deliveryId);
            delRow.classList.toggle('hidden', !hasLinkedDel);
            delIdEl.textContent = selected.deliveryId || '';
        }

        const timelineEl = document.getElementById('medreq-det-timeline');
        if (timelineEl) {
            const entries = Array.isArray(selected.timeline) ? [...selected.timeline].reverse() : [];
            if (!entries.length) {
                timelineEl.innerHTML = `<p class="mc-supporting-text">${escapeHtml(tr('medreq.noTimeline', 'No timeline entries recorded yet.'))}</p>`;
            } else {
                timelineEl.innerHTML = entries.map((entry) => {
                    const st = getStatusMeta(entry.status, tr);
                    const actorTxt = entry.actor ? ` · ${entry.actor}` : '';
                    return `<div class="p-2.5 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col gap-1">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            <span class="mc-badge px-2 py-0.5 rounded-[6px] border ${st.badgeCls}">${escapeHtml(st.label)}</span>
                            <span class="mc-supporting-text mc-tech-value">${escapeHtml(formatLocalDateTime(entry.timestamp, 'N/A'))}${escapeHtml(actorTxt)}</span>
                        </div>
                        <p class="mc-body-text leading-snug">${escapeHtml(entry.message)}</p>
                    </div>`;
                }).join('');
            }
        }

        // Action buttons
        const actionsWrap = document.getElementById('medreq-actions-buttons');
        const noteInput = document.getElementById('medreq-action-note');
        const confirmBox = document.getElementById('medreq-confirm-box');
        const confirmText = document.getElementById('medreq-confirm-text');
        const confirmSubmitBtn = document.getElementById('btn-medreq-confirm-submit');

        if (noteInput) noteInput.disabled = Boolean(state.updating);

        const activeDeliveryLock = Boolean(selected.status === 'approved' && selected.deliveryId);
        const lockBanner = document.getElementById('medreq-linked-delivery-lock');
        if (lockBanner) {
            lockBanner.classList.toggle('hidden', !activeDeliveryLock);
            if (activeDeliveryLock) {
                lockBanner.textContent = tr(
                    'medreq.linkedDeliveryActiveLock',
                    'Linked delivery {{id}} is active. Manage delivery status, completion, or cancellation in Delivery Operations.',
                    { id: selected.deliveryId }
                );
            }
        }

        if (actionsWrap) {
            const choices = ACTION_CONFIGS[selected.status] || [];
            if (!choices.length) {
                actionsWrap.innerHTML = `<span class="mc-supporting-text">${escapeHtml(tr('medreq.terminalStateNotice', 'This request has reached a final review state.'))}</span>`;
            } else {
                actionsWrap.innerHTML = choices.map((act) => {
                    const blockedByDelivery = activeDeliveryLock && (act.status === 'fulfilled' || act.status === 'cancelled');
                    const disabledAttr = (state.updating || blockedByDelivery) ? 'disabled' : '';
                    return `<button type="button" data-medreq-action="${escapeHtml(act.status)}" ${disabledAttr}
                        class="mc-btn h-9 px-3.5 rounded-[8px] transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${act.cls}">${escapeHtml(tr(act.labelKey, act.fallback))}</button>`;
                }).join('');
            }
        }

        if (confirmBox && confirmText && confirmSubmitBtn) {
            if (state.pendingAction && state.pendingAction.requestId === selected.requestId) {
                const targetMeta = getStatusMeta(state.pendingAction.status, tr);
                confirmText.textContent = tr('medreq.confirmPrompt', 'Confirm updating {{id}} to {{status}}?', {
                    id: selected.requestId,
                    status: targetMeta.label
                });
                confirmSubmitBtn.disabled = Boolean(state.updating);
                confirmBox.classList.remove('hidden');
            } else {
                confirmBox.classList.add('hidden');
            }
        }

        const fbEl = document.getElementById('medreq-action-feedback');
        if (global.MedicopterUIHelpers && typeof global.MedicopterUIHelpers.renderFeedbackBanner === 'function') {
            global.MedicopterUIHelpers.renderFeedbackBanner(fbEl, state.actionFeedback, { compact: true });
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderMedicineRequestsPage = renderMedicineRequestsPage;
})(window);
