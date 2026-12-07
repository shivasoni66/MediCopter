/**
 * Page 5: Hardware Status Renderer (Clean Component Readiness Cards)
 */
(function (global) {
    'use strict';

    function tr(key, fallback, vars) {
        const i18n = global.MedicopterI18n;
        if (i18n && typeof i18n.t === 'function') return i18n.t(key, fallback, vars);
        let s = typeof fallback === 'string' ? fallback : key;
        if (vars && typeof s === 'string') {
            s = s.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
        }
        return s;
    }

    function formatHardwareDescription(c, snap) {
        switch (c.id) {
            case 'bridge':
                if (c.status === 'Connected') {
                    return typeof snap.wifiRssiDbm === 'number'
                        ? tr('hw.desc.bridge.connRssi', 'Telemetry bridge online (Wi-Fi {{rssi}} dBm).', { rssi: snap.wifiRssiDbm })
                        : tr('hw.desc.bridge.conn', 'Receiving telemetry link from aircraft.');
                }
                if (c.status === 'Status Unavailable' || (snap.operatorAuthRequired && !snap.backendConnected)) {
                    return tr('hw.desc.bridge.unavail', 'Device connection status unavailable.');
                }
                return tr('hw.desc.bridge.off', 'Telemetry bridge is offline.');

            case 'pixhawk':
                if (c.status === 'Connected') {
                    const armState = snap.armed === true
                        ? ` · ${tr('common.armed', 'Armed')}`
                        : snap.armed === false
                            ? ` · ${tr('common.disarmed', 'Disarmed')}`
                            : '';
                    return tr('hw.desc.pixhawk.conn', 'Flight mode {{mode}}{{arm}}.', { mode: snap.flightMode || 'Active', arm: armState });
                }
                if (c.status === 'Waiting for Data') return tr('hw.desc.pixhawk.wait', 'Waiting for flight controller telemetry.');
                if (c.status === 'Stale') return tr('hw.desc.pixhawk.stale', 'Flight controller telemetry paused.');
                return tr('hw.desc.pixhawk.off', 'Flight controller not connected.');

            case 'gps':
                if (c.status === 'Connected') {
                    if (typeof snap.satellites === 'number') {
                        const hdopTxt = typeof snap.hdop === 'number' ? ` · HDOP ${snap.hdop.toFixed(2)}` : '';
                        return tr('hw.desc.gps.connSats', '{{fix}} · {{sats}} sats{{hdop}}.', {
                            fix: snap.gpsFix || '3D Fix',
                            sats: snap.satellites,
                            hdop: hdopTxt
                        });
                    }
                    return tr('hw.desc.gps.conn', 'Receiving live GPS position.');
                }
                if (c.status === 'No Fix') {
                    return typeof snap.satellites === 'number'
                        ? tr('hw.desc.gps.noFixSats', 'Searching for satellite lock ({{sats}} visible).', { sats: snap.satellites })
                        : tr('hw.desc.gps.noFix', 'Waiting for satellite lock.');
                }
                if (c.status === 'Waiting for Data') return tr('hw.desc.gps.wait', 'Waiting for GPS telemetry.');
                if (c.status === 'Stale') return tr('hw.desc.gps.stale', 'GPS telemetry paused.');
                return tr('hw.desc.gps.off', 'GPS receiver not connected.');

            case 'battery':
                if (c.status === 'Connected') {
                    const parts = [];
                    if (typeof snap.voltage === 'number') parts.push(`${snap.voltage.toFixed(1)} V`);
                    if (typeof snap.batteryPct === 'number') parts.push(`${snap.batteryPct}%`);
                    if (typeof snap.currentAmps === 'number') parts.push(`${snap.currentAmps.toFixed(1)} A`);
                    return parts.length ? `${parts.join(' · ')}.` : tr('hw.desc.batt.connActive', 'Power telemetry active.');
                }
                if (c.status === 'Unverified') {
                    const voltPart = typeof snap.voltage === 'number'
                        ? `${snap.voltage.toFixed(1)} V`
                        : tr('hw.desc.batt.unverifiedLabel', 'Voltage unverified');
                    const pctPart = typeof snap.batteryPct === 'number' ? ` · ${snap.batteryPct}%` : '';
                    return `${voltPart}${pctPart}.`;
                }
                if (c.status === 'Invalid') {
                    return tr('hw.desc.batt.invalid', 'Invalid voltage reading ({{raw}} V).', { raw: snap.voltageRawRejected ?? tr('common.invalid', 'Out of range') });
                }
                if (c.status === 'Unavailable') {
                    return typeof snap.batteryPct === 'number'
                        ? tr('hw.desc.batt.unavailPct', 'Charge {{pct}}% · Voltage unavailable.', { pct: snap.batteryPct })
                        : tr('hw.desc.batt.unavail', 'Battery telemetry unavailable.');
                }
                if (c.status === 'Waiting for Data') return tr('hw.desc.batt.wait', 'Waiting for battery telemetry.');
                if (c.status === 'Stale') return tr('hw.desc.batt.stale', 'Battery telemetry paused.');
                return tr('hw.desc.batt.off', 'Power module not connected.');

            case 'rc':
                if (c.status === 'RC Input Detected') {
                    if (typeof snap.rssiDbm === 'number') {
                        return tr('hw.desc.rc.inputWithRssi', 'RC input detected at Pixhawk ({{count}} ch · RSSI {{rssi}} dBm).', {
                            count: c.rcValidChannelCount || c.rcChannelCount || 4,
                            rssi: snap.rssiDbm
                        });
                    }
                    return tr('hw.desc.rc.inputNoRssi', 'RC input detected at Pixhawk. Signal strength unavailable.');
                }
                if (c.status === 'RC Input Lost') {
                    return tr('hw.desc.rc.lost', 'No active RC channels received by Pixhawk (transmitter off or failsafe).');
                }
                if (c.status === 'Connected') {
                    return typeof snap.rssiDbm === 'number'
                        ? tr('hw.desc.rc.connRssi', 'Radio link active ({{rssi}} dBm).', { rssi: snap.rssiDbm })
                        : tr('hw.desc.rc.conn', 'Radio control link active.');
                }
                if (c.status === 'Unavailable') return tr('hw.desc.rc.unavail', 'RC input and signal strength unavailable.');
                if (c.status === 'Stale' || c.status === 'Stale Data') return tr('hw.desc.rc.stale', 'RC telemetry updates paused while flight controller remains connected.');
                return tr('hw.desc.rc.off', 'Transmitter link not connected.');

            case 'esc':
                if (c.status === 'Connected') {
                    if (Array.isArray(snap.rpm) && snap.rpm.length) {
                        const avgRpm = Math.round(snap.rpm.reduce((acc, v) => acc + v, 0) / snap.rpm.length);
                        return tr('hw.desc.esc.connRpm', 'Motor telemetry active ({{rpm}} RPM avg).', { rpm: avgRpm });
                    }
                    return tr('hw.desc.esc.conn', 'Motor telemetry active.');
                }
                if (c.status === 'PWM Output Detected') {
                    return tr('hw.desc.esc.pwmOnly', 'Pixhawk motor output signals detected. RPM feedback is not supported or not received from the current ESC configuration.');
                }
                if (c.status === 'Unavailable') return tr('hw.desc.esc.unavail', 'Motor PWM output and ESC RPM telemetry unavailable.');
                if (c.status === 'Stale' || c.status === 'Stale Data') return tr('hw.desc.esc.stale', 'Motor output and ESC telemetry updates paused.');
                return tr('hw.desc.esc.off', 'ESC telemetry not connected.');

            case 'camera':
                return tr('hw.desc.camera.unavail', 'Camera stream unavailable.');

            case 'servo':
                if (c.status === 'Connected') {
                    return tr('hw.desc.servo.conn', 'Payload status: {{status}}.', { status: snap.payloadStatus });
                }
                if (c.status === 'Not Reported') {
                    return typeof c.diagnostic === 'string' && c.diagnostic.includes('PWM reported')
                        ? tr('hw.desc.servo.pwmOnly', 'Servo active; release status not reported.')
                        : tr('hw.desc.servo.notReported', 'Payload release status not reported.');
                }
                if (c.status === 'Stale') return tr('hw.desc.servo.stale', 'Payload status updates paused.');
                return tr('hw.desc.servo.off', 'Payload servo not connected.');

            default:
                return c.diagnostic || '';
        }
    }

    function formatHardwareWarning(c, snap) {
        if (!c.warning) return null;
        const i18n = global.MedicopterI18n;
        if (c.id === 'bridge') {
            if (c.status === 'Connected' && /Weak ESP32 Wi-Fi RSSI/i.test(c.warning)) {
                return c.warning.replace('Weak ESP32 Wi-Fi RSSI', tr('hw.warn.weakWifi', 'Weak Wi-Fi signal'));
            }
            return null;
        }
        if (c.id === 'pixhawk' && /HEARTBEAT timed out/i.test(c.warning)) {
            return tr('hw.warn.hbTimeout', 'Flight controller heartbeat timed out.');
        }
        if (c.id === 'gps' && i18n && snap && snap.gpsQuality) {
            return i18n.translateGpsQuality(snap.gpsQuality, snap).warning || c.warning;
        }
        if (c.id === 'rc') {
            if (/lost|failsafe/i.test(c.warning)) return tr('hw.warn.rcLost', 'Verify FlySky FS-i6S power and receiver bind link.');
            if (/paused|timed out/i.test(c.warning)) return tr('hw.warn.rcStale', 'RC telemetry updates timed out (>5s).');
            if (/Weak RF/i.test(c.warning)) return tr('hw.warn.weakRf', 'Weak RF signal');
        }
        if (c.id === 'esc' && /paused|timed out/i.test(c.warning)) {
            return tr('hw.warn.escStale', 'Motor output updates timed out (>5s).');
        }
        return c.warning;
    }

    function formatHardwareAvailability(c, snap, escapeHtml) {
        if (!c || c.status === 'Disconnected') return '';
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : (_k, fb, v) => String(fb || '').replace(/\{\{(\w+)\}\}/g, (_, n) => (v && v[n] !== undefined ? v[n] : ''));

        if (c.id === 'rc') {
            const hasRssi = c.rssiStatus === 'RSSI Available' && typeof snap.rssiDbm === 'number';
            const rssiText = hasRssi
                ? tr('hw.avail.rssiAvailValue', 'RSSI Available ({{rssi}} dBm)', { rssi: snap.rssiDbm })
                : tr('hw.avail.rssiUnavailValue', 'RSSI Unavailable');
            const rssiCls = hasRssi ? 'text-[#16A34A] font-medium' : 'text-[#64748B]';
            const chInfo = c.status === 'RC Input Detected' && (c.rcValidChannelCount || c.rcChannelCount)
                ? `<div class="tabular-nums">${escapeHtml(tr('hw.avail.rcChannels', '{{valid}} ch active', { valid: c.rcValidChannelCount || c.rcChannelCount }))}</div>`
                : '';
            return `<div class="text-[12px] text-[#64748B] border-t border-[#E2E8F0] pt-2 leading-snug space-y-0.5">
                <div><span>${escapeHtml(tr('hw.avail.rssiPrefix', 'Signal Strength'))}:</span> <span class="${rssiCls}">${escapeHtml(rssiText)}</span></div>
                ${chInfo}
            </div>`;
        }

        if (c.id === 'esc') {
            const pwmStateText = c.motorPwmStatus === 'Motor PWM Output Detected'
                ? tr('hw.avail.detected', 'Detected')
                : c.motorPwmStatus === 'Stale Data'
                    ? tr('hw.avail.staleData', 'Stale Data')
                    : tr('hw.avail.unavailable', 'Unavailable');
            const rpmStateText = c.escRpmStatus === 'ESC RPM Telemetry Available'
                ? tr('hw.avail.available', 'Available')
                : c.escRpmStatus === 'Stale Data'
                    ? tr('hw.avail.staleData', 'Stale Data')
                    : tr('hw.avail.unavailable', 'Unavailable');
            const pwmCls = c.motorPwmStatus === 'Motor PWM Output Detected' ? 'text-[#2563EB] font-medium' : 'text-[#64748B]';
            const rpmCls = c.escRpmStatus === 'ESC RPM Telemetry Available' ? 'text-[#16A34A] font-medium' : 'text-[#64748B]';
            const pwmUs = c.motorPwmStatus === 'Motor PWM Output Detected' && Array.isArray(c.motorOutputsUs) && c.motorOutputsUs.length === 4
                ? ` <span class="font-mono tabular-nums text-[#64748B] whitespace-nowrap">(${escapeHtml(c.motorOutputsUs.join('/'))} µs)</span>`
                : '';
            return `<div class="text-[12px] text-[#64748B] border-t border-[#E2E8F0] pt-2 leading-snug space-y-0.5">
                <div><span>${escapeHtml(tr('hw.avail.pwmPrefix', 'Motor PWM'))}:</span> <span class="${pwmCls}">${escapeHtml(pwmStateText)}</span>${pwmUs}</div>
                <div><span>${escapeHtml(tr('hw.avail.rpmPrefix', 'ESC RPM'))}:</span> <span class="${rpmCls}">${escapeHtml(rpmStateText)}</span></div>
            </div>`;
        }

        return '';
    }

    function renderHardwarePage(snap) {
        const { escapeHtml } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const trStatus = i18n ? i18n.translateStatus : (s) => s;
        const trHwName = i18n ? i18n.translateHardwareName : (c) => c.name;
        const grid = document.getElementById('hw-cards-grid');
        if (!grid) return;

        grid.innerHTML = snap.hardwareComponents
            .map((c) => {
                const effectiveStatus = c.id === 'bridge' && snap.operatorAuthRequired && !snap.backendConnected
                    ? 'Status Unavailable'
                    : c.status;
                const displayStatus = trStatus(effectiveStatus === 'Camera Not Connected' ? 'Not Connected' : effectiveStatus);
                const warningText = formatHardwareWarning(c, snap);
                const isOk = (effectiveStatus === 'Connected' || effectiveStatus === 'RC Input Detected') && !warningText;
                const isInfo = effectiveStatus === 'PWM Output Detected' && !warningText;
                const isNeutral =
                    (effectiveStatus === 'Not Reported' || effectiveStatus === 'Unavailable' || effectiveStatus === 'Status Unavailable' || effectiveStatus === 'Camera Not Connected') &&
                    !warningText;
                const isCrit = effectiveStatus === 'Invalid' || effectiveStatus === 'Disconnected' || effectiveStatus === 'RC Input Lost';
                const isWarn =
                    !isCrit &&
                    (Boolean(warningText) ||
                        effectiveStatus === 'Unverified' ||
                        effectiveStatus === 'Stale' ||
                        effectiveStatus === 'Stale Data' ||
                        effectiveStatus === 'Waiting for Data' ||
                        effectiveStatus === 'No Fix');

                const dotCls = isOk ? 'bg-[#16A34A]' : isInfo ? 'bg-[#2563EB]' : isNeutral ? 'bg-[#64748B]' : isWarn ? 'bg-[#D97706]' : 'bg-[#DC2626]';
                const badgeCls = isOk
                    ? 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
                    : isInfo
                        ? 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]'
                        : isNeutral
                            ? 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
                            : isWarn
                                ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                                : 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]';

                const description = formatHardwareDescription(c, snap);
                const availabilityHtml = formatHardwareAvailability(c, snap, escapeHtml);

                return `<div class="bg-white border border-[#E2E8F0] rounded-[8px] p-4 flex flex-col justify-between gap-3 h-full">
                    <div class="space-y-2.5">
                        <div class="flex items-start justify-between gap-2">
                            <h3 class="text-[15px] font-semibold text-[#1E293B] leading-snug">${escapeHtml(trHwName(c))}</h3>
                            <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[6px] border text-[12px] font-medium shrink-0 whitespace-nowrap ${badgeCls}">
                                <span class="w-1.5 h-1.5 rounded-full ${dotCls}"></span>${escapeHtml(displayStatus)}
                            </span>
                        </div>
                        <p class="text-[14px] text-[#475569] leading-relaxed tabular-nums">${escapeHtml(description)}</p>
                        ${availabilityHtml}
                    </div>
                    ${warningText ? `<div class="text-[12px] font-medium text-[#D97706] bg-[#FFFBEB] border border-[#FDE68A] rounded-[6px] px-2.5 py-1.5 leading-snug">${escapeHtml(warningText)}</div>` : ''}
                </div>`;
            })
            .join('');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderHardwarePage = renderHardwarePage;
})(window);
