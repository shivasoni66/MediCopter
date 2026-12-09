/**
 * Page 5: Hardware Overview Renderer
 * Clean, student-friendly (Class 7-9) hardware overview with 5 clear sections,
 * real-time status badges, dynamic summary counts, and click-to-expand technical details.
 */
(function (global) {
    'use strict';

    const HARDWARE_GROUPS = [
        { id: 'flight_controller', titleKey: 'hw.group.fc', titleFallback: 'A. Flight & Navigation' },
        { id: 'sensors_camera', titleKey: 'hw.group.sensors', titleFallback: 'B. Sensors & Camera' },
        { id: 'payload_system', titleKey: 'hw.group.payload', titleFallback: 'C. Payload System' },
        { id: 'propulsion_system', titleKey: 'hw.group.propulsion', titleFallback: 'D. Power & Motors' },
        { id: 'control_system', titleKey: 'hw.group.control', titleFallback: 'E. Remote Control' }
    ];

    const SHORT_TITLE_CONFIG = {
        bridge: { key: 'hw.cardTitle.bridge', fallback: 'Telemetry Bridge' },
        pixhawk: { key: 'hw.cardTitle.pixhawk', fallback: 'Flight Controller (Pixhawk)' },
        gps: { key: 'hw.cardTitle.gps', fallback: 'GPS / Compass' }
    };

    const expandedCardIds = new Set();

    function resolveEffectiveStatus(c, snap) {
        if (c.id === 'bridge' && snap && snap.operatorAuthRequired && !snap.backendConnected) {
            return 'Status Unavailable';
        }
        return c.status || 'Unknown';
    }

    function classifySummaryBucket(effStatus) {
        if (effStatus === 'Connected' || effStatus === 'Active' || effStatus === 'RC Input Detected') {
            return 'connected';
        }
        if (effStatus === 'Disconnected' || effStatus === 'Invalid' || effStatus === 'RC Input Lost') {
            return 'disconnected';
        }
        return 'unknown';
    }

    function getStatusStyle(effStatus, warning) {
        if (effStatus === 'Connected' || effStatus === 'Active' || effStatus === 'RC Input Detected') {
            if (warning) {
                return {
                    badge: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]',
                    dot: 'bg-[#D97706]',
                    iconBox: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                };
            }
            return {
                badge: 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]',
                dot: 'bg-[#16A34A]',
                iconBox: 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
            };
        }
        if (effStatus === 'PWM Output Detected') {
            return {
                badge: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]',
                dot: 'bg-[#2563EB]',
                iconBox: 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
            };
        }
        if (effStatus === 'Disconnected' || effStatus === 'Invalid' || effStatus === 'RC Input Lost') {
            return {
                badge: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]',
                dot: 'bg-[#DC2626]',
                iconBox: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
            };
        }
        if (effStatus === 'Unknown' || effStatus === 'Waiting for Data' || effStatus === 'Stale' || effStatus === 'Stale Data' || effStatus === 'Unverified' || warning) {
            return {
                badge: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]',
                dot: 'bg-[#D97706]',
                iconBox: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
            };
        }
        return {
            badge: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]',
            dot: 'bg-[#64748B]',
            iconBox: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
        };
    }

    function getCardDisplayTitle(c, tr, trHwName) {
        const override = SHORT_TITLE_CONFIG[c.id];
        if (override) {
            return tr(override.key, override.fallback);
        }
        return trHwName(c);
    }

    function formatStudentDescription(c, tr, effStatus) {
        if (c.id === 'bridge') {
            if (effStatus === 'Connected') return tr('hw.simple.bridge.conn', 'Sends flight information to the dashboard.');
            if (effStatus === 'Status Unavailable') return tr('hw.simple.bridge.unavail', 'Sign in to check the telemetry bridge connection.');
            return tr('hw.simple.bridge.off', 'No connection detected.');
        }
        if (c.id === 'pixhawk') {
            if (effStatus === 'Connected') return tr('hw.simple.pixhawk.conn', 'Receiving data from the flight controller.');
            if (effStatus === 'Waiting for Data') return tr('hw.simple.pixhawk.wait', 'Waiting for signals from the flight controller.');
            if (effStatus === 'Stale') return tr('hw.simple.pixhawk.stale', 'Status updates paused. Checking flight controller.');
            return tr('hw.simple.pixhawk.off', 'No connection detected.');
        }
        if (c.id === 'gps') {
            if (effStatus === 'Connected') {
                const noFix = c.fixStatus === 'No Fix' || String(c.diagnostic || '').includes('No Fix');
                return noFix
                    ? tr('hw.simple.gps.noFix', 'Helps the drone know its location (searching for satellites).')
                    : tr('hw.simple.gps.conn', 'Helps the drone know its location.');
            }
            if (effStatus === 'Waiting for Data') return tr('hw.simple.gps.wait', 'Waiting for GPS location data.');
            if (effStatus === 'Stale') return tr('hw.simple.gps.stale', 'Location updates paused. Signal may be weak.');
            return tr('hw.simple.gps.off', 'No connection detected.');
        }
        if (c.id === 'ir_sensor') {
            if (effStatus === 'Active') {
                return c.detectionState === 'PRESENT' || String(c.diagnostic || '').includes('PRESENT')
                    ? tr('hw.simple.ir.present', 'Detects an object in front of the sensor (medicine present).')
                    : tr('hw.simple.ir.absent', 'Detects whether something is in front of the sensor (empty).');
            }
            if (effStatus === 'Stale') return tr('hw.simple.ir.stale', 'Sensor reading is outdated. Waiting for fresh data.');
            if (effStatus === 'Disconnected') return tr('hw.simple.ir.off', 'No connection detected.');
            return tr('hw.simple.ir.unavail', 'Detects whether something is in front of the sensor.');
        }
        if (c.id === 'camera') {
            return tr('hw.simple.cam.unknown', 'Status information is not available.');
        }
        if (c.id === 'servo') {
            if (effStatus === 'Active') return tr('hw.simple.servo.active', 'Controls the mechanism that releases the medical kit.');
            if (effStatus === 'Stale') return tr('hw.simple.servo.stale', 'Payload servo updates have paused.');
            if (effStatus === 'Disconnected') return tr('hw.simple.servo.off', 'No connection detected.');
            return tr('hw.simple.servo.unavail', 'Controls the mechanism that releases the medical kit.');
        }
        if (c.id === 'payload_release') {
            if (effStatus === 'Active') return tr('hw.simple.release.active', 'Component is reporting that it is active.');
            if (effStatus === 'Disconnected') return tr('hw.simple.release.off', 'No connection detected.');
            return tr('hw.simple.release.unknown', 'Status information is not available.');
        }
        if (c.id === 'battery') {
            if (effStatus === 'Connected') return tr('hw.simple.batt.conn', 'Shows the available battery power.');
            if (effStatus === 'Unverified') return tr('hw.simple.batt.unverified', 'Shows battery power, but pack cell count needs checking.');
            if (effStatus === 'Invalid') return tr('hw.simple.batt.invalid', 'Battery voltage reading is not valid.');
            if (effStatus === 'Waiting for Data') return tr('hw.simple.batt.wait', 'Waiting for battery power data.');
            if (effStatus === 'Stale') return tr('hw.simple.batt.stale', 'Battery updates have paused.');
            if (effStatus === 'Disconnected') return tr('hw.simple.batt.off', 'No connection detected.');
            return tr('hw.simple.batt.unavail', 'Shows the available battery power.');
        }
        if (c.id === 'esc') {
            if (effStatus === 'Connected') return tr('hw.simple.esc.conn', 'Controls the speed of the motors.');
            if (effStatus === 'PWM Output Detected') return tr('hw.simple.esc.pwmOnly', 'Controls motor speed signals (RPM feedback not reported).');
            if (effStatus === 'Stale Data') return tr('hw.simple.esc.stale', 'Motor speed updates have paused.');
            if (effStatus === 'Disconnected') return tr('hw.simple.esc.off', 'No connection detected.');
            return tr('hw.simple.esc.unavail', 'Controls the speed of the motors.');
        }
        if (c.id === 'motors') {
            if (effStatus === 'Active') return tr('hw.simple.motors.active', 'Motors are reporting spin speed (controls locked).');
            if (effStatus === 'Stale Data') return tr('hw.simple.motors.stale', 'Motor speed updates have paused.');
            if (effStatus === 'Disconnected') return tr('hw.simple.motors.off', 'No connection detected.');
            return tr('hw.simple.motors.unavail', 'Spins the drone propellers; speed data unavailable.');
        }
        if (c.id === 'rc') {
            if (effStatus === 'RC Input Detected') return tr('hw.simple.rc.detected', 'Receiving control signals from the pilot remote.');
            if (effStatus === 'RC Input Lost') return tr('hw.simple.rc.lost', 'No signal from the pilot remote (it may be off).');
            if (effStatus === 'Connected') return tr('hw.simple.rc.conn', 'Pilot remote link is active.');
            if (effStatus === 'Stale Data') return tr('hw.simple.rc.stale', 'Pilot remote updates have paused.');
            if (effStatus === 'Disconnected') return tr('hw.simple.rc.off', 'No connection detected.');
            return tr('hw.simple.rc.unavail', 'Connects the pilot handheld remote; signal unavailable.');
        }
        if (c.id === 'receiver') {
            if (effStatus === 'Connected') return tr('hw.simple.rx.conn', 'Receives pilot control signals on the drone.');
            if (effStatus === 'Stale Data') return tr('hw.simple.rx.stale', 'Receiver updates have paused.');
            if (effStatus === 'Disconnected') return tr('hw.simple.rx.off', 'No connection detected.');
            return tr('hw.simple.rx.unavail', 'Receives pilot signals on the drone; status unavailable.');
        }
        return c.diagnostic || tr('hw.simple.release.unknown', 'Status information is not available.');
    }

    function formatDetailedReading(c, tr, effStatus) {
        if (c.id === 'bridge') {
            if (effStatus === 'Connected') {
                const match = /Wi-Fi\s*(-?\d+)\s*dBm/i.exec(String(c.diagnostic || ''));
                return match
                    ? tr('hw.desc.bridge.connRssi', 'Telemetry bridge online (Wi-Fi {{rssi}} dBm).', { rssi: match[1] })
                    : tr('hw.desc.bridge.conn', 'Receiving telemetry link from aircraft.');
            }
            return c.diagnostic || trStatusFallback(effStatus);
        }
        if (c.id === 'ir_sensor') {
            if (effStatus === 'Active') {
                return String(c.diagnostic || '').includes('PRESENT')
                    ? tr('hw.desc.ir.present', 'PRESENT (LOW) · Medicine detected · GPIO33')
                    : tr('hw.desc.ir.absent', 'ABSENT (HIGH) · No medicine detected · GPIO33');
            }
            if (effStatus === 'Stale') return tr('hw.desc.ir.stale', 'Signal stale · GPIO33 active-low');
            return tr('hw.desc.ir.unavail', 'Signal unavailable · GPIO33 active-low');
        }
        if (c.id === 'camera') {
            return tr('hw.desc.cam.installed', 'Video: Unavailable · Connection: Unknown');
        }
        if (c.id === 'servo' && c.diagnostic && c.diagnostic.includes('PWM reported')) {
            return c.diagnostic;
        }
        if (c.id === 'esc' && effStatus === 'PWM Output Detected') {
            return tr('hw.desc.esc.pwmOnly', 'Pixhawk motor output signals detected. RPM feedback is not supported or not received from the current ESC configuration.');
        }
        return c.diagnostic || trStatusFallback(effStatus);
    }

    function trStatusFallback(val) {
        return val || 'Unknown';
    }

    function renderDetailRows(c, snap, effStatus, helpers, tr, trStatus, trHwName) {
        const { escapeHtml, formatLocalTime } = helpers;
        const rows = [];
        const addRow = (label, value, isTech = false) => {
            if (value === undefined || value === null || value === '') return;
            rows.push(`<div class="flex items-start justify-between gap-3 mc-supporting-text">
                <span class="text-[#64748B] shrink-0">${escapeHtml(label)}</span>
                <span class="${isTech ? 'mc-tech-value ' : ''}font-medium text-[#1E293B] text-right break-words min-w-0">${escapeHtml(String(value))}</span>
            </div>`);
        };

        if (SHORT_TITLE_CONFIG[c.id]) {
            addRow(tr('hw.details.model', 'Hardware Model'), trHwName(c));
        }

        const reading = formatDetailedReading(c, tr, effStatus);
        if (reading) {
            addRow(tr('hw.details.reading', 'Live Reading'), reading, c.id === 'battery' || c.id === 'gps');
        }

        if (c.id === 'ir_sensor') {
            addRow(tr('hw.irPinLabel', 'Pin / Logic'), tr('hw.irPinValue', 'GPIO33 · Active-LOW'), true);
            if (c.detectionState) {
                addRow(tr('hw.details.irDetection', 'Sensor State'), c.detectionState, true);
            }
        }

        if (c.id === 'rc') {
            const rssiAvailTxt = c.rssiStatus === 'RSSI Available'
                ? (c.telemetryAvailability || trStatus(c.rssiStatus))
                : trStatus(c.rssiStatus || 'RSSI Unavailable');
            addRow(tr('hw.avail.rssiPrefix', 'Signal Strength'), rssiAvailTxt);
            if (effStatus === 'RC Input Detected' && (c.rcValidChannelCount || c.rcChannelCount)) {
                addRow(
                    tr('hw.rcChannelsLabel', 'Active Channels'),
                    tr('hw.rcChannelsActive', '{{count}} ch active', { count: c.rcValidChannelCount || c.rcChannelCount }),
                    true
                );
            }
        }

        if (c.id === 'esc') {
            const pwmLine = Array.isArray(c.motorOutputsUs) && c.motorOutputsUs.length
                ? `${trStatus(c.motorPwmStatus || 'Motor PWM Output Detected')} (${c.motorOutputsUs.join('/')} µs)`
                : trStatus(c.motorPwmStatus || 'Motor PWM Output Unavailable');
            addRow(tr('hw.avail.pwmPrefix', 'Motor PWM'), pwmLine, true);
            addRow(tr('hw.avail.rpmPrefix', 'ESC RPM'), trStatus(c.escRpmStatus || 'ESC RPM Telemetry Unavailable'));
        }

        if (c.source) {
            addRow(tr('hw.details.source', 'Data Source'), c.source, true);
        }

        const updLocal = formatLocalTime(c.lastUpdateMs || c.lastUpdate, c.lastUpdate || 'N/A');
        addRow(tr('hw.updatedLabel', 'Updated'), updLocal, true);

        const warningHtml = c.warning
            ? `<div class="mt-1 px-2.5 py-1.5 rounded-[6px] border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] mc-supporting-text break-words">${escapeHtml(c.warning)}</div>`
            : '';

        return rows.join('') + warningHtml;
    }

    function renderSummaryGrid(components, snap, helpers, tr) {
        const summaryEl = document.getElementById('hw-summary-grid');
        if (!summaryEl) return;

        let connected = 0;
        let disconnected = 0;
        let unknown = 0;
        components.forEach((c) => {
            const bucket = classifySummaryBucket(resolveEffectiveStatus(c, snap));
            if (bucket === 'connected') connected += 1;
            else if (bucket === 'disconnected') disconnected += 1;
            else unknown += 1;
        });

        const cards = [
            {
                id: 'total',
                label: tr('hw.summary.total', 'Total Components'),
                value: components.length,
                icon: 'widgets',
                valueCls: 'text-[#1E293B]',
                iconCls: 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
            },
            {
                id: 'connected',
                label: tr('hw.summary.connected', 'Connected'),
                value: connected,
                icon: 'check_circle',
                valueCls: 'text-[#16A34A]',
                iconCls: 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
            },
            {
                id: 'disconnected',
                label: tr('hw.summary.disconnected', 'Disconnected'),
                value: disconnected,
                icon: 'cancel',
                valueCls: 'text-[#DC2626]',
                iconCls: 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
            },
            {
                id: 'unknown',
                label: tr('hw.summary.unknown', 'Unknown'),
                value: unknown,
                icon: 'help',
                valueCls: 'text-[#D97706]',
                iconCls: 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
            }
        ];

        summaryEl.innerHTML = cards.map((item) => `<div data-hw-summary="${helpers.escapeHtml(item.id)}" class="bg-white border border-[#E2E8F0] rounded-[8px] p-3 sm:p-4 flex items-center justify-between gap-2 sm:gap-3 min-w-0">
            <div class="min-w-0">
                <div class="mc-caption-label text-[#64748B] leading-snug break-words">${helpers.escapeHtml(item.label)}</div>
                <div class="mc-stat-value mt-1 ${item.valueCls}">${helpers.escapeHtml(String(item.value))}</div>
            </div>
            <div class="w-8 h-8 sm:w-9 sm:h-9 rounded-[8px] border flex items-center justify-center shrink-0 ${item.iconCls}">
                <span class="material-symbols-outlined text-[18px] sm:text-[20px]">${helpers.escapeHtml(item.icon)}</span>
            </div>
        </div>`).join('');
    }

    function renderHardwareCard(c, snap, helpers, tr, trStatus, trHwName) {
        const { escapeHtml } = helpers;
        const effStatus = resolveEffectiveStatus(c, snap);
        const style = getStatusStyle(effStatus, Boolean(c.warning));
        const cardTitle = getCardDisplayTitle(c, tr, trHwName);
        const desc = formatStudentDescription(c, tr, effStatus);
        const iconName = c.icon || 'devices';
        const isExpanded = expandedCardIds.has(c.id);
        const detailsId = `hw-details-${c.id}`;
        const detailsHtml = renderDetailRows(c, snap, effStatus, helpers, tr, trStatus, trHwName);

        return `<div class="bg-white border border-[#E2E8F0] rounded-[8px] flex flex-col justify-between min-w-0 hw-card" data-hw-card="${escapeHtml(c.id)}" data-expanded="${isExpanded ? 'true' : 'false'}">
            <button type="button" data-hw-toggle="${escapeHtml(c.id)}" aria-expanded="${isExpanded ? 'true' : 'false'}" aria-controls="${escapeHtml(detailsId)}" class="hw-card-trigger w-full text-left p-4 flex flex-col gap-3 flex-1 min-w-0 rounded-[8px]">
                <div class="flex items-start justify-between gap-2.5 w-full min-w-0">
                    <div class="flex items-center gap-2.5 min-w-0 flex-1">
                        <div class="w-9 h-9 rounded-[8px] border flex items-center justify-center shrink-0 ${style.iconBox}">
                            <span class="material-symbols-outlined text-[20px]">${escapeHtml(iconName)}</span>
                        </div>
                        <h3 class="mc-card-title leading-snug break-words min-w-0">${escapeHtml(cardTitle)}</h3>
                    </div>
                    <span class="material-symbols-outlined text-[18px] text-[#64748B] shrink-0 mt-1" data-hw-chevron="${escapeHtml(c.id)}" aria-hidden="true">${isExpanded ? 'expand_less' : 'expand_more'}</span>
                </div>
                <div class="flex items-center flex-wrap gap-2">
                    <span class="mc-caption-label inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[6px] border ${style.badge}">
                        <span class="w-1.5 h-1.5 rounded-full shrink-0 ${style.dot}"></span>
                        <span>${escapeHtml(trStatus(effStatus))}</span>
                    </span>
                </div>
                <p class="mc-body-text text-[#475569] leading-snug break-words">${escapeHtml(desc)}</p>
            </button>
            <div id="${escapeHtml(detailsId)}" data-hw-details="${escapeHtml(c.id)}" class="${isExpanded ? '' : 'hidden '}px-4 pb-4 pt-3 border-t border-[#E2E8F0] flex flex-col gap-1.5">
                ${detailsHtml}
            </div>
        </div>`;
    }

    function bindGridToggleHandler(gridEl) {
        if (!gridEl || typeof gridEl.addEventListener !== 'function' || gridEl.dataset.hwBound === 'true') {
            return;
        }
        gridEl.dataset.hwBound = 'true';
        gridEl.addEventListener('click', (evt) => {
            const btn = evt.target && typeof evt.target.closest === 'function'
                ? evt.target.closest('[data-hw-toggle]')
                : null;
            if (!btn) return;
            const id = btn.getAttribute('data-hw-toggle');
            if (!id) return;

            const willExpand = !expandedCardIds.has(id);
            if (willExpand) {
                expandedCardIds.add(id);
            } else {
                expandedCardIds.delete(id);
            }

            btn.setAttribute('aria-expanded', willExpand ? 'true' : 'false');
            const cardEl = btn.closest('[data-hw-card]');
            if (cardEl) {
                cardEl.setAttribute('data-expanded', willExpand ? 'true' : 'false');
            }
            const chevronEl = cardEl && cardEl.querySelector(`[data-hw-chevron="${id}"]`);
            if (chevronEl) {
                chevronEl.textContent = willExpand ? 'expand_less' : 'expand_more';
            }
            const detailsEl = document.getElementById(`hw-details-${id}`);
            if (detailsEl) {
                detailsEl.classList.toggle('hidden', !willExpand);
            }
            const sectionGrid = cardEl && cardEl.closest('[data-hw-group-grid]');
            if (sectionGrid) {
                const anyExpanded = Boolean(sectionGrid.querySelector('[data-expanded="true"]'));
                sectionGrid.classList.toggle('items-start', anyExpanded);
                sectionGrid.classList.toggle('items-stretch', !anyExpanded);
            }
        });
    }

    function renderHardwarePage(snap) {
        const helpers = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStatus = i18n ? i18n.translateStatus : (v) => v;
        const trHwName = i18n ? i18n.translateHardwareName : (c) => c.name;

        const components = Array.isArray(snap && snap.hardwareComponents) ? snap.hardwareComponents : [];
        renderSummaryGrid(components, snap, helpers, tr);

        const gridEl = document.getElementById('hw-cards-grid');
        if (!gridEl) return;
        bindGridToggleHandler(gridEl);

        const renderedIds = new Set();
        const sections = [];

        HARDWARE_GROUPS.forEach((grp) => {
            const items = components.filter((c) => c.group === grp.id);
            if (!items.length) return;
            items.forEach((c) => renderedIds.add(c.id));
            const sectionConnected = items.filter((c) => classifySummaryBucket(resolveEffectiveStatus(c, snap)) === 'connected').length;
            const sectionAnyExpanded = items.some((c) => expandedCardIds.has(c.id));
            const countText = tr('hw.summary.sectionCount', '{{connected}}/{{total}} connected', {
                connected: sectionConnected,
                total: items.length
            });
            const cardsHtml = items.map((c) => renderHardwareCard(c, snap, helpers, tr, trStatus, trHwName)).join('');
            sections.push(`<section class="flex flex-col gap-3" data-hw-group="${helpers.escapeHtml(grp.id)}">
                <div class="flex items-center justify-between gap-2">
                    <h2 class="mc-card-title text-[#1E293B]">${helpers.escapeHtml(tr(grp.titleKey, grp.titleFallback))}</h2>
                    <span class="mc-caption-label text-[#64748B] shrink-0">${helpers.escapeHtml(countText)}</span>
                </div>
                <div data-hw-group-grid="${helpers.escapeHtml(grp.id)}" class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 ${sectionAnyExpanded ? 'items-start' : 'items-stretch'}">${cardsHtml}</div>
            </section>`);
        });

        const ungrouped = components.filter((c) => !renderedIds.has(c.id));
        if (ungrouped.length) {
            const cardsHtml = ungrouped.map((c) => renderHardwareCard(c, snap, helpers, tr, trStatus, trHwName)).join('');
            sections.push(`<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 items-stretch">${cardsHtml}</div>`);
        }

        gridEl.innerHTML = sections.join('');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderHardwarePage = renderHardwarePage;
})(window);
