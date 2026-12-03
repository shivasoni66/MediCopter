/**
 * Page 6: Flight History Renderer (Confirmed Real Flights Only)
 */
(function (global) {
    'use strict';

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
                String(f.destination || '').toLowerCase().includes(q);
            return matchFilter && matchSearch;
        });
    }

    function renderHistoryPage(snap, filterState) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed, t } = global.MedicopterUIHelpers;
        const { selectedFlightId } = filterState;
        const u = snap.settings.units;

        const list = getFilteredFlights(snap.flightHistory, filterState);

        const tbody = document.getElementById('history-table-body');
        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-[13px]" style="color: var(--text-muted)">${escapeHtml(t('history.empty', {}, 'No flight records yet.'))}</td></tr>`;
        } else {
            tbody.innerHTML = list
                .map(
                    (f) => {
                        const startLocal = formatLocalTime(f.startedAt, f.startTime || f.dateTime);
                        const endLocal = formatLocalTime(f.endedAt, f.endTime || '');
                        return `<tr class="hover:bg-[#F8FAFC] transition-colors">
                        <td class="px-4 py-3.5 mc-mono-num font-semibold whitespace-nowrap" style="color: var(--text-primary)">${escapeHtml(f.flightId)}</td>
                        <td class="px-4 py-3.5 whitespace-nowrap" style="color: var(--text-muted)">${escapeHtml(startLocal)} → ${escapeHtml(endLocal)}</td>
                        <td class="px-4 py-3.5 mc-mono-num whitespace-nowrap" style="color: var(--text-primary)">${f.durationSec}s</td>
                        <td class="px-4 py-3.5 mc-mono-num whitespace-nowrap" style="color: var(--text-primary)">${escapeHtml(fmtAlt(f.maxAltitude, u))}</td>
                        <td class="px-4 py-3.5 mc-mono-num whitespace-nowrap" style="color: var(--text-primary)">${escapeHtml(fmtSpeed(f.maxSpeed, u))}</td>
                        <td class="px-4 py-3.5 whitespace-nowrap"><span class="mc-pill mc-pill-success">${escapeHtml(f.outcome)}</span></td>
                        <td class="px-4 py-3.5 text-right whitespace-nowrap"><button type="button" data-flight-id="${escapeHtml(f.flightId)}" class="h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-medium transition-colors">${escapeHtml(t('history.details', {}, 'Details'))}</button></td>
                    </tr>`;
                    }
                )
                .join('');
        }

        const detailBox = document.getElementById('history-detail-panel');
        const selected = snap.flightHistory.find((f) => f.flightId === selectedFlightId);
        if (selected) {
            detailBox.classList.remove('hidden');
            document.getElementById('hist-det-id').textContent = `${selected.flightId} · ${selected.missionCode}`;
            document.getElementById('hist-det-dest').textContent = selected.destination || 'N/A';
            document.getElementById('hist-det-route').textContent =
                selected.waypoints && selected.waypoints.length
                    ? selected.waypoints.map((w) => w.label).join(' → ')
                    : t('history.noWaypoints', {}, 'No route waypoints associated.');
            const selStart = formatLocalTime(selected.startedAt, selected.startTime || selected.dateTime);
            const selEnd = formatLocalTime(selected.endedAt, selected.endTime || 'N/A');
            document.getElementById('hist-det-summary').textContent =
                `${selStart} – ${selEnd} · Max Alt ${fmtAlt(selected.maxAltitude, u)} · Max Speed ${fmtSpeed(selected.maxSpeed, u)} · Min Volt ${selected.minVoltage ?? 'N/A'} V`;
        } else {
            detailBox.classList.add('hidden');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.getFilteredFlights = getFilteredFlights;
    global.MedicopterPages.renderHistoryPage = renderHistoryPage;
})(window);
