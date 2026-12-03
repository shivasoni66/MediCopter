/**
 * Page 6: Flight History Renderer (Confirmed Real Flights Only — Local Browser Storage)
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
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const { selectedFlightId } = filterState;
        const u = snap.settings.units;

        const list = getFilteredFlights(snap.flightHistory, filterState);

        const tbody = document.getElementById('history-table-body');
        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-[13px] text-[#64748B]">No flight records.</td></tr>`;
        } else {
            tbody.innerHTML = list
                .map(
                    (f) => {
                        const startLocal = formatLocalTime(f.startedAt, f.startTime || f.dateTime);
                        const endLocal = formatLocalTime(f.endedAt, f.endTime || '');
                        return `<tr class="hover:bg-[#F8FAFC] transition-colors">
                        <td class="px-4 py-3.5 font-mono font-semibold text-[#1E293B] whitespace-nowrap">${escapeHtml(f.flightId)}</td>
                        <td class="px-4 py-3.5 text-[#64748B] whitespace-nowrap">${escapeHtml(startLocal)} → ${escapeHtml(endLocal)}</td>
                        <td class="px-4 py-3.5 font-mono text-[#1E293B] whitespace-nowrap">${f.durationSec}s</td>
                        <td class="px-4 py-3.5 font-mono text-[#1E293B] whitespace-nowrap">${escapeHtml(fmtAlt(f.maxAltitude, u))}</td>
                        <td class="px-4 py-3.5 font-mono text-[#1E293B] whitespace-nowrap">${escapeHtml(fmtSpeed(f.maxSpeed, u))}</td>
                        <td class="px-4 py-3.5 whitespace-nowrap"><span class="px-2 py-0.5 rounded-[6px] bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0] text-[12px] font-medium">${escapeHtml(f.outcome)}</span> <span class="text-[12px] text-[#64748B]">(${escapeHtml(f.storageType || 'Local Browser Storage')})</span></td>
                        <td class="px-4 py-3.5 text-right whitespace-nowrap"><button type="button" data-flight-id="${escapeHtml(f.flightId)}" class="h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-semibold transition-colors">Details</button></td>
                    </tr>`;
                    }
                )
                .join('');
        }

        const detailBox = document.getElementById('history-detail-panel');
        const selected = snap.flightHistory.find((f) => f.flightId === selectedFlightId);
        if (selected) {
            detailBox.classList.remove('hidden');
            document.getElementById('hist-det-id').textContent = `${selected.flightId} · Mission: ${selected.missionCode}`;
            document.getElementById('hist-det-dest').textContent = `${selected.destination} (${selected.storageType || 'Local Browser Storage'})`;
            document.getElementById('hist-det-route').textContent =
                selected.waypoints && selected.waypoints.length
                    ? selected.waypoints.map((w) => w.label).join(' → ')
                    : 'No route waypoints associated';
            const selStart = formatLocalTime(selected.startedAt, selected.startTime || selected.dateTime);
            const selEnd = formatLocalTime(selected.endedAt, selected.endTime || 'N/A');
            document.getElementById('hist-det-summary').textContent =
                `Window: ${selStart} – ${selEnd} · Max Alt: ${fmtAlt(selected.maxAltitude, u)} · Max Speed: ${fmtSpeed(selected.maxSpeed, u)} · Min Volt: ${selected.minVoltage ?? 'N/A'} V · Trail Pts: ${selected.trailPointsCount}`;
        } else {
            detailBox.classList.add('hidden');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.getFilteredFlights = getFilteredFlights;
    global.MedicopterPages.renderHistoryPage = renderHistoryPage;
})(window);
