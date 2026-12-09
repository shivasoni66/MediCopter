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
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const { selectedFlightId } = filterState;
        const u = snap.settings.units;

        const localizeOutcome = (outcome) => {
            if (outcome === 'Confirmed RTL & Disarm') return tr('hist.outcome.rtl', outcome);
            if (outcome === 'Confirmed Landing / Disarm') return tr('hist.outcome.land', outcome);
            return outcome;
        };
        const localizeStorage = (st) => {
            if (!st || st === 'Local Browser Storage') return tr('hist.filter.local', 'Local Browser Storage');
            return st;
        };

        const list = getFilteredFlights(snap.flightHistory, filterState);

        const tbody = document.getElementById('history-table-body');
        if (!list.length) {
            tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center mc-body-text text-[#64748B]">${escapeHtml(tr('hist.empty', 'No flight records.'))}</td></tr>`;
        } else {
            tbody.innerHTML = list
                .map(
                    (f) => {
                        const startLocal = formatLocalTime(f.startedAt, f.startTime || f.dateTime);
                        const endLocal = formatLocalTime(f.endedAt, f.endTime || '');
                        const isSelected = Boolean(selectedFlightId && String(f.flightId) === String(selectedFlightId));
                        return `<tr class="${isSelected ? 'bg-[#EFF6FF]/40' : 'hover:bg-[#F8FAFC]'} transition-colors">
                        <td class="px-4 py-3.5 mc-tech-value font-semibold text-[#1E293B] whitespace-nowrap">${escapeHtml(f.flightId)}</td>
                        <td class="px-4 py-3.5 text-[#64748B] whitespace-nowrap tabular-nums">${escapeHtml(startLocal)} → ${escapeHtml(endLocal)}</td>
                        <td class="px-4 py-3.5 mc-tech-value text-[#1E293B] whitespace-nowrap">${f.durationSec}s</td>
                        <td class="px-4 py-3.5 mc-tech-value text-[#1E293B] whitespace-nowrap">${escapeHtml(fmtAlt(f.maxAltitude, u))}</td>
                        <td class="px-4 py-3.5 mc-tech-value text-[#1E293B] whitespace-nowrap">${escapeHtml(fmtSpeed(f.maxSpeed, u))}</td>
                        <td class="px-4 py-3.5 whitespace-nowrap"><span class="mc-caption-label px-2 py-0.5 rounded-[6px] bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0]">${escapeHtml(localizeOutcome(f.outcome))}</span> <span class="mc-supporting-text">(${escapeHtml(localizeStorage(f.storageType))})</span></td>
                        <td class="px-4 py-3.5 text-right whitespace-nowrap"><button type="button" data-flight-id="${escapeHtml(f.flightId)}" aria-expanded="${isSelected ? 'true' : 'false'}" class="mc-btn-compact h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] transition-colors">${escapeHtml(tr('common.details', 'Details'))}</button></td>
                    </tr>`;
                    }
                )
                .join('');
        }

        const detailBox = document.getElementById('history-detail-panel');
        const idEl = document.getElementById('hist-det-id');
        const destEl = document.getElementById('hist-det-dest');
        const routeEl = document.getElementById('hist-det-route');
        const summaryEl = document.getElementById('hist-det-summary');
        const selected = selectedFlightId
            ? (Array.isArray(snap.flightHistory) ? snap.flightHistory : []).find((f) => String(f.flightId) === String(selectedFlightId))
            : null;
        if (selected && detailBox) {
            detailBox.classList.remove('hidden');
            detailBox.setAttribute('aria-hidden', 'false');
            if (idEl) {
                idEl.textContent = tr('hist.detMissionId', '{{id}} · Mission: {{mission}}', {
                    id: selected.flightId,
                    mission: selected.missionCode
                });
            }
            if (destEl) destEl.textContent = `${selected.destination} (${localizeStorage(selected.storageType)})`;
            if (routeEl) {
                routeEl.textContent =
                    selected.waypoints && selected.waypoints.length
                        ? selected.waypoints.map((w) => w.label).join(' → ')
                        : tr('hist.noWaypoints', 'No route waypoints associated');
            }
            const selStart = formatLocalTime(selected.startedAt, selected.startTime || selected.dateTime);
            const selEnd = formatLocalTime(selected.endedAt, selected.endTime || 'N/A');
            if (summaryEl) {
                summaryEl.textContent = tr(
                    'hist.summaryLine',
                    'Window: {{start}} – {{end}} · Max Alt: {{alt}} · Max Speed: {{spd}} · Min Volt: {{volt}} V · Trail Pts: {{pts}}',
                    {
                        start: selStart,
                        end: selEnd,
                        alt: fmtAlt(selected.maxAltitude, u),
                        spd: fmtSpeed(selected.maxSpeed, u),
                        volt: selected.minVoltage ?? 'N/A',
                        pts: selected.trailPointsCount
                    }
                );
            }
        } else if (detailBox) {
            detailBox.classList.add('hidden');
            detailBox.setAttribute('aria-hidden', 'true');
            if (idEl) idEl.textContent = '';
            if (destEl) destEl.textContent = '';
            if (routeEl) routeEl.textContent = '';
            if (summaryEl) summaryEl.textContent = '';
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.getFilteredFlights = getFilteredFlights;
    global.MedicopterPages.renderHistoryPage = renderHistoryPage;
})(window);
