/**
 * Page 6: Flight History Renderer (Confirmed Real Flights Only — Local Browser Storage)
 */
(function (global) {
    'use strict';

    function renderHistoryPage(snap, filterState) {
        const { escapeHtml } = global.MedicopterUIHelpers;
        const { historyFilter, historySearch, selectedFlightId } = filterState;

        const list = snap.flightHistory.filter((f) => {
            const matchFilter =
                historyFilter === 'all' ||
                f.storageType === historyFilter ||
                f.outcome.toLowerCase().includes(historyFilter.toLowerCase());
            const q = historySearch.trim().toLowerCase();
            const matchSearch =
                !q ||
                f.flightId.toLowerCase().includes(q) ||
                f.missionCode.toLowerCase().includes(q) ||
                f.destination.toLowerCase().includes(q);
            return matchFilter && matchSearch;
        });

        const tbody = document.getElementById('history-table-body');
        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-[13px] text-[#64748B]">No flight records.</td></tr>`;
        } else {
            tbody.innerHTML = list
                .map(
                    (f) => `<tr class="hover:bg-[#F8FAFC] transition-colors">
                        <td class="px-4 py-3.5 font-mono font-semibold text-[#1E293B] whitespace-nowrap">${escapeHtml(f.flightId)}</td>
                        <td class="px-4 py-3.5 text-[#64748B] whitespace-nowrap">${escapeHtml(f.startTime || f.dateTime)} → ${escapeHtml(f.endTime || '')}</td>
                        <td class="px-4 py-3.5 font-mono text-[#1E293B] whitespace-nowrap">${f.durationSec}s</td>
                        <td class="px-4 py-3.5 font-mono text-[#1E293B] whitespace-nowrap">${f.maxAltitude} m</td>
                        <td class="px-4 py-3.5 font-mono text-[#1E293B] whitespace-nowrap">${f.maxSpeed} m/s</td>
                        <td class="px-4 py-3.5 whitespace-nowrap"><span class="px-2 py-0.5 rounded-[6px] bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0] text-[12px] font-medium">${escapeHtml(f.outcome)}</span> <span class="text-[12px] text-[#64748B]">(${escapeHtml(f.storageType || 'Local Browser Storage')})</span></td>
                        <td class="px-4 py-3.5 text-right whitespace-nowrap"><button type="button" data-flight-id="${f.flightId}" class="h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-semibold transition-colors">Details</button></td>
                    </tr>`
                )
                .join('');
        }

        const detailBox = document.getElementById('history-detail-panel');
        const selected = snap.flightHistory.find((f) => f.flightId === selectedFlightId);
        if (selected) {
            detailBox.classList.remove('hidden');
            document.getElementById('hist-det-id').textContent = `${selected.flightId} · Mission: ${selected.missionCode}`;
            document.getElementById('hist-det-dest').textContent = `${selected.destination} (${selected.storageType || 'Local Browser Storage'} — no backend database connected)`;
            document.getElementById('hist-det-route').textContent =
                selected.waypoints && selected.waypoints.length
                    ? selected.waypoints.map((w) => w.label).join(' → ')
                    : 'No route waypoints associated';
            document.getElementById('hist-det-summary').textContent =
                `Window: ${selected.startTime || selected.dateTime} – ${selected.endTime || 'N/A'} · Max Alt: ${selected.maxAltitude} m · Max Speed: ${selected.maxSpeed} m/s · Min Volt: ${selected.minVoltage ?? 'N/A'} V · Trail Pts: ${selected.trailPointsCount}`;
        } else {
            detailBox.classList.add('hidden');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderHistoryPage = renderHistoryPage;
})(window);
