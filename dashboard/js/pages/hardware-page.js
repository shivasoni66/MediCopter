/**
 * Page 5: Hardware Status Renderer
 * Organizes installed drone hardware into 5 concise operational groups using verified telemetry only.
 */
(function (global) {
    'use strict';

    const HARDWARE_GROUPS = [
        { id: 'flight_controller', titleKey: 'hw.group.fc', titleFallback: 'Flight Controller' },
        { id: 'sensors_camera', titleKey: 'hw.group.sensors', titleFallback: 'Sensors & Camera' },
        { id: 'payload_system', titleKey: 'hw.group.payload', titleFallback: 'Payload System' },
        { id: 'propulsion_system', titleKey: 'hw.group.propulsion', titleFallback: 'Propulsion System' },
        { id: 'control_system', titleKey: 'hw.group.control', titleFallback: 'Control System' }
    ];

    function formatHardwareDescription(c, tr, effStatus) {
        if (c.id === 'bridge') {
            if (effStatus === 'Status Unavailable') return tr('hw.desc.bridge.unavail', 'Connection status unavailable.');
            if (effStatus === 'Connected') {
                const match = /Wi-Fi\s*(-?\d+)\s*dBm/i.exec(String(c.diagnostic || ''));
                return match
                    ? tr('hw.desc.bridge.connRssi', 'Telemetry bridge online (Wi-Fi {{rssi}} dBm).', { rssi: match[1] })
                    : tr('hw.desc.bridge.conn', 'Online · Telemetry link active');
            }
            return tr('hw.desc.bridge.off', 'Offline');
        }
        if (c.id === 'pixhawk') {
            if (effStatus === 'Connected') {
                const raw = String(c.diagnostic || '');
                const parts = raw.split(' · ');
                const mode = parts[0] || 'N/A';
                const armed = parts[1] || '';
                return armed ? `${mode} · ${armed}` : mode;
            }
            if (effStatus === 'Waiting for Data') return tr('hw.desc.pixhawk.wait', 'Waiting for heartbeat');
            if (effStatus === 'Stale') return tr('hw.desc.pixhawk.stale', 'Telemetry stale');
            return tr('hw.desc.pixhawk.off', 'Disconnected');
        }
        if (c.id === 'gps') {
            const raw = String(c.diagnostic || '');
            const satsM = /(\d+)\s*sats/i.exec(raw);
            const hdopM = /HDOP\s*([\d.]+)/i.exec(raw);
            if (effStatus === 'Connected') {
                const fixPart = raw.split(' · ')[0] || 'No Fix';
                if (satsM) {
                    return tr('hw.desc.gps.connSats', '{{fix}} · {{sats}} sats{{hdop}}', {
                        fix: fixPart,
                        sats: satsM[1],
                        hdop: hdopM ? ` · HDOP ${hdopM[1]}` : ''
                    });
                }
                return fixPart;
            }
            if (effStatus === 'Waiting for Data') return tr('hw.desc.gps.wait', 'Waiting for GPS data');
            if (effStatus === 'Stale') return tr('hw.desc.gps.stale', 'GPS telemetry stale');
            return tr('hw.desc.gps.off', 'Disconnected');
        }
        if (c.id === 'battery') {
            if (effStatus === 'Invalid') {
                const m = /Invalid\s*\(([\d.]+)\s*V\)/i.exec(String(c.diagnostic || ''));
                return tr('hw.desc.batt.invalid', 'Invalid voltage ({{raw}} V)', { raw: m ? m[1] : 'N/A' });
            }
            if (effStatus === 'Connected' || effStatus === 'Unverified') {
                return effStatus === 'Unverified'
                    ? `${String(c.diagnostic || '').split(' · ')[0]} · ${tr('hw.desc.batt.unverifiedLabel', 'Unverified')}`
                    : String(c.diagnostic || tr('hw.desc.batt.connActive', 'Power active'));
            }
            if (effStatus === 'Unavailable') return tr('hw.desc.batt.unavail', 'Battery telemetry unavailable');
            if (effStatus === 'Waiting for Data') return tr('hw.desc.batt.wait', 'Waiting for battery data');
            if (effStatus === 'Stale') return tr('hw.desc.batt.stale', 'Battery telemetry stale');
            return tr('hw.desc.batt.off', 'Disconnected');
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
        if (c.id === 'servo') {
            if (c.diagnostic && c.diagnostic.includes('PWM reported')) {
                return tr('hw.desc.servo.pwmOnly', 'Servo active; release status not reported.');
            }
            if (effStatus === 'Active') {
                return tr('hw.desc.servo.conn', 'Payload status: {{status}}.', { status: c.telemetryAvailability || effStatus });
            }
            return tr('hw.desc.servo.notReported', 'Output telemetry unavailable.');
        }
        if (c.id === 'payload_release') {
            if (effStatus === 'Active') {
                return String(c.diagnostic || tr('hw.desc.release.reported', 'Release state reported'));
            }
            return tr('hw.desc.release.unknown', 'Manual RC Ch7 switch · Release state unknown');
        }
        if (c.id === 'esc') {
            if (effStatus === 'Connected') {
                const rpmM = /Avg\s*(\d+)\s*RPM/i.exec(String(c.diagnostic || ''));
                return rpmM ? tr('hw.desc.esc.connRpm', 'ESC telemetry active ({{rpm}} RPM avg)', { rpm: rpmM[1] }) : tr('hw.desc.esc.conn', 'ESC telemetry active');
            }
            if (effStatus === 'PWM Output Detected') {
                return tr('hw.desc.esc.pwmOnly', 'Pixhawk motor output signals detected. RPM telemetry unavailable.');
            }
            if (effStatus === 'Unavailable') return tr('hw.desc.esc.unavail', 'Output and RPM telemetry unavailable.');
            if (effStatus === 'Stale Data') return tr('hw.desc.esc.stale', 'Motor output telemetry stale.');
            return tr('hw.desc.esc.off', 'Disconnected.');
        }
        if (c.id === 'motors') {
            if (effStatus === 'Active') {
                const rpmM = /Avg\s*(\d+)\s*RPM/i.exec(String(c.diagnostic || ''));
                return rpmM ? tr('hw.desc.motors.active', 'Avg {{rpm}} RPM · Controls locked', { rpm: rpmM[1] }) : tr('hw.desc.motors.conn', 'RPM telemetry active');
            }
            return tr('hw.desc.motors.unavail', 'No individual RPM telemetry · Flight controls locked');
        }
        if (c.id === 'rc') {
            const raw = String(c.diagnostic || '');
            const rssiM = /RSSI\s*(-?\d+\s*dBm)/i.exec(raw);
            if (effStatus === 'RC Input Detected') {
                return rssiM
                    ? tr('hw.desc.rc.inputWithRssi', 'RC input detected at Pixhawk ({{count}} ch · RSSI {{rssi}}).', { count: c.rcValidChannelCount || c.rcChannelCount || 4, rssi: rssiM[1] })
                    : tr('hw.desc.rc.inputNoRssi', 'RC input detected at Pixhawk. Signal strength unavailable.');
            }
            if (effStatus === 'RC Input Lost') return tr('hw.desc.rc.lost', 'No active RC channels received (transmitter off or failsafe).');
            if (effStatus === 'Connected') return rssiM ? tr('hw.desc.rc.connRssi', 'Radio link active ({{rssi}}).', { rssi: rssiM[1] }) : tr('hw.desc.rc.conn', 'Radio link active.');
            if (effStatus === 'Unavailable') return tr('hw.desc.rc.unavail', 'RC input and signal strength unavailable.');
            if (effStatus === 'Stale Data') return tr('hw.desc.rc.stale', 'RC telemetry paused.');
            return tr('hw.desc.rc.off', 'Transmitter link not connected.');
        }
        if (c.id === 'receiver') {
            if (effStatus === 'Connected') {
                return tr('hw.desc.rx.conn', 'Active RC input · {{count}} ch', { count: c.rcValidChannelCount || c.rcChannelCount || 4 });
            }
            if (effStatus === 'Stale Data') return tr('hw.desc.rx.stale', 'RC input timed out');
            if (effStatus === 'Disconnected') return String(c.diagnostic || tr('hw.desc.rx.off', 'No active RC input'));
            return tr('hw.desc.rx.unavail', 'RC receiver signal unavailable');
        }
        return c.diagnostic || '';
    }

    function getStatusBadgeClass(effStatus, warning) {
        if (effStatus === 'Connected' || effStatus === 'Active' || effStatus === 'RC Input Detected') {
            return warning
                ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                : 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]';
        }
        if (effStatus === 'PWM Output Detected') {
            return 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]';
        }
        if (effStatus === 'Invalid' || effStatus === 'Disconnected' || effStatus === 'RC Input Lost') {
            return 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]';
        }
        if (effStatus === 'Stale' || effStatus === 'Stale Data' || effStatus === 'Unverified' || effStatus === 'Unknown' || warning) {
            return 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]';
        }
        return 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]';
    }

    function renderHardwareCard(c, snap, helpers, tr, trStatus, trHwName) {
        const { escapeHtml, formatLocalTime } = helpers;
        const effStatus = c.id === 'bridge' && snap.operatorAuthRequired && !snap.backendConnected
            ? 'Status Unavailable'
            : c.status;
        const badgeCls = getStatusBadgeClass(effStatus, Boolean(c.warning));
        const desc = formatHardwareDescription(c, tr, effStatus);
        const updLocal = formatLocalTime(c.lastUpdateMs || c.lastUpdate, c.lastUpdate || 'N/A');
        const installedTxt = c.installed !== false
            ? tr('hw.installedYes', 'Installed: Yes')
            : tr('hw.installedNo', 'Installed: No');
        const iconName = c.icon || 'devices';

        const rssiAvailTxt = c.rssiStatus === 'RSSI Available'
            ? (c.telemetryAvailability || trStatus(c.rssiStatus))
            : trStatus(c.rssiStatus || 'RSSI Unavailable');
        const chCountBadge = c.id === 'rc' && effStatus === 'RC Input Detected' && (c.rcValidChannelCount || c.rcChannelCount)
            ? `<div class="flex justify-between gap-2 mc-supporting-text"><span class="text-[#64748B]">${escapeHtml(tr('hw.rcChannelsLabel', 'Active Channels'))}</span><span class="mc-tech-value font-medium text-[#16A34A]">${escapeHtml(tr('hw.rcChannelsActive', '{{count}} ch active', { count: c.rcValidChannelCount || c.rcChannelCount }))}</span></div>`
            : '';

        const rcExtraRows = c.id === 'rc'
            ? `<div class="flex justify-between gap-2 mc-supporting-text"><span class="text-[#64748B]">${escapeHtml(tr('hw.avail.rssiPrefix', 'Signal Strength'))}</span><span class="font-medium text-right">${escapeHtml(rssiAvailTxt)}</span></div>${chCountBadge}`
            : '';

        const pwmLine = c.id === 'esc' && Array.isArray(c.motorOutputsUs) && c.motorOutputsUs.length
            ? `${trStatus(c.motorPwmStatus || 'Motor PWM Output Detected')} (${c.motorOutputsUs.join('/')} µs)`
            : trStatus(c.motorPwmStatus || 'Motor PWM Output Unavailable');
        const escExtraRows = c.id === 'esc'
            ? `<div class="flex justify-between gap-2 mc-supporting-text"><span class="text-[#64748B]">${escapeHtml(tr('hw.avail.pwmPrefix', 'Motor PWM'))}</span><span class="mc-tech-value font-medium text-right">${escapeHtml(pwmLine)}</span></div>
               <div class="flex justify-between gap-2 mc-supporting-text"><span class="text-[#64748B]">${escapeHtml(tr('hw.avail.rpmPrefix', 'ESC RPM'))}</span><span class="font-medium text-right">${escapeHtml(trStatus(c.escRpmStatus || 'ESC RPM Telemetry Unavailable'))}</span></div>`
            : '';

        const irExtraRow = c.id === 'ir_sensor'
            ? `<div class="flex justify-between gap-2 mc-supporting-text"><span class="text-[#64748B]">${escapeHtml(tr('hw.irPinLabel', 'Pin / Logic'))}</span><span class="mc-tech-value font-medium text-right">${escapeHtml(tr('hw.irPinValue', 'GPIO33 · Active-LOW'))}</span></div>`
            : '';

        return `<div class="bg-white border border-[#E2E8F0] rounded-[8px] p-4 flex flex-col justify-between gap-2.5 min-w-0">
            <div class="flex items-start justify-between gap-2.5">
                <div class="flex items-start gap-2.5 min-w-0">
                    <span class="material-symbols-outlined text-[20px] text-[#64748B] shrink-0 mt-0.5">${escapeHtml(iconName)}</span>
                    <div class="min-w-0">
                        <h3 class="mc-card-title leading-snug break-words">${escapeHtml(trHwName(c))}</h3>
                        <p class="mc-supporting-text mt-0.5">${escapeHtml(installedTxt)}</p>
                    </div>
                </div>
                <span class="mc-caption-label shrink-0 px-2 py-0.5 rounded-[6px] border ${badgeCls}">${escapeHtml(trStatus(effStatus))}</span>
            </div>
            <p class="mc-body-text text-[#475569] leading-snug break-words">${escapeHtml(desc)}</p>
            <div class="pt-2 border-t border-[#E2E8F0] flex flex-col gap-1">
                ${irExtraRow}${rcExtraRows}${escExtraRows}
                <div class="flex justify-between gap-2 mc-supporting-text">
                    <span class="text-[#64748B]">${escapeHtml(tr('hw.updatedLabel', 'Updated'))}</span>
                    <span class="mc-tech-value">${escapeHtml(updLocal)}</span>
                </div>
            </div>
        </div>`;
    }

    function renderHardwarePage(snap) {
        const helpers = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStatus = i18n ? i18n.translateStatus : (v) => v;
        const trHwName = i18n ? i18n.translateHardwareName : (c) => c.name;

        const gridEl = document.getElementById('hw-cards-grid');
        if (!gridEl) return;

        const components = Array.isArray(snap.hardwareComponents) ? snap.hardwareComponents : [];
        const renderedIds = new Set();
        const sections = [];

        HARDWARE_GROUPS.forEach((grp) => {
            const items = components.filter((c) => c.group === grp.id);
            if (!items.length) return;
            items.forEach((c) => renderedIds.add(c.id));
            const cardsHtml = items.map((c) => renderHardwareCard(c, snap, helpers, tr, trStatus, trHwName)).join('');
            sections.push(`<section class="flex flex-col gap-3">
                <h2 class="mc-label font-semibold uppercase tracking-wide text-[#64748B]">${helpers.escapeHtml(tr(grp.titleKey, grp.titleFallback))}</h2>
                <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">${cardsHtml}</div>
            </section>`);
        });

        const ungrouped = components.filter((c) => !renderedIds.has(c.id));
        if (ungrouped.length) {
            const cardsHtml = ungrouped.map((c) => renderHardwareCard(c, snap, helpers, tr, trStatus, trHwName)).join('');
            sections.push(`<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">${cardsHtml}</div>`);
        }

        gridEl.innerHTML = sections.join('');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderHardwarePage = renderHardwarePage;
})(window);
