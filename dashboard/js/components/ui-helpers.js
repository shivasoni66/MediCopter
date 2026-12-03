/**
 * Shared UI Formatting & Chart Helpers
 */
(function (global) {
    'use strict';

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function downloadFile(filename, content, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function formatLocalTime(value, fallback = 'N/A') {
        if (value === null || value === undefined || value === '') return fallback;
        if (typeof value === 'string' && /^\d{2}:\d{2}:\d{2}$/.test(value.trim())) {
            return value.trim();
        }
        const d = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(d.getTime())) return fallback;
        return d.toLocaleTimeString('en-US', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    }

    function formatLocalDateTime(value, fallback = 'N/A') {
        if (value === null || value === undefined || value === '') return fallback;
        const d = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(d.getTime())) return String(value);
        return d.toLocaleString();
    }

    function fmtAlt(meters, units) {
        if (typeof meters !== 'number' || !Number.isFinite(meters)) return 'N/A';
        return units === 'imperial' ? `${(meters * 3.28084).toFixed(1)} ft` : `${meters.toFixed(1)} m`;
    }

    function fmtSpeed(ms, units) {
        if (typeof ms !== 'number' || !Number.isFinite(ms)) return 'N/A';
        return units === 'imperial' ? `${(ms * 2.23694).toFixed(1)} mph` : `${ms.toFixed(1)} m/s`;
    }

    function renderSvgChart(svgId, values, strokeColor, fillColor, minFloor = null, unitSuffix = '') {
        const svg = document.getElementById(svgId);
        if (!svg) return;
        const line = svg.querySelector('.chart-line');
        const fill = svg.querySelector('.chart-fill');
        const empty = svg.querySelector('.chart-empty');
        const minLbl = svg.querySelector('.chart-min');
        const maxLbl = svg.querySelector('.chart-max');
        const curLbl = document.getElementById(`${svgId}-cur`);

        const cleanValues = Array.isArray(values)
            ? values.filter((v) => typeof v === 'number' && Number.isFinite(v))
            : [];

        if (cleanValues.length < 2) {
            if (line) line.setAttribute('points', '');
            if (fill) fill.setAttribute('points', '');
            if (empty) empty.classList.remove('hidden');
            if (minLbl) minLbl.textContent = '';
            if (maxLbl) maxLbl.textContent = '';
            if (curLbl) curLbl.textContent = cleanValues.length === 1 ? `${cleanValues[0].toFixed(1)}${unitSuffix}` : 'N/A';
            return;
        }
        if (empty) empty.classList.add('hidden');
        const rawMin = Math.min(...cleanValues);
        const minVal = typeof minFloor === 'number' ? Math.min(minFloor, rawMin) : rawMin;
        const maxVal = Math.max(minVal + 1, ...cleanValues);
        const span = maxVal - minVal;
        const pts = cleanValues.map((v, i) => {
            const x = 34 + (i / (cleanValues.length - 1)) * 242;
            const y = 78 - ((v - minVal) / span) * 62;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        if (line) {
            line.setAttribute('stroke', strokeColor);
            line.setAttribute('points', pts.join(' '));
        }
        if (fill) {
            fill.setAttribute('fill', fillColor);
            fill.setAttribute('points', `34,82 ${pts.join(' ')} 276,82`);
        }
        if (maxLbl) maxLbl.textContent = `${maxVal.toFixed(1)}`;
        if (minLbl) minLbl.textContent = `${minVal.toFixed(1)}`;
        if (curLbl) curLbl.textContent = `${cleanValues[cleanValues.length - 1].toFixed(1)}${unitSuffix}`;
    }

    function t(key, vars = {}, fallback = '') {
        if (global.MedicopterI18n && typeof global.MedicopterI18n.t === 'function') {
            return global.MedicopterI18n.t(key, vars);
        }
        return fallback || key;
    }

    function translateStatus(raw) {
        if (global.MedicopterI18n && typeof global.MedicopterI18n.translateStatus === 'function') {
            return global.MedicopterI18n.translateStatus(raw);
        }
        return String(raw || '');
    }

    function haversineMeters(lat1, lng1, lat2, lng2) {
        const R = 6371000;
        const toRad = (d) => (d * Math.PI) / 180;
        const dLat = toRad(lat2 - lat1);
        const dLng = toRad(lng2 - lng1);
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function fmtDistance(meters, units = 'metric') {
        if (typeof meters !== 'number' || !Number.isFinite(meters)) return 'N/A';
        if (units === 'imperial') {
            const ft = meters * 3.28084;
            return ft >= 5280 ? `${(ft / 5280).toFixed(2)} mi` : `${Math.round(ft)} ft`;
        }
        return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`;
    }

    global.MedicopterUIHelpers = {
        escapeHtml,
        downloadFile,
        formatLocalTime,
        formatLocalDateTime,
        fmtAlt,
        fmtSpeed,
        fmtDistance,
        haversineMeters,
        renderSvgChart,
        t,
        translateStatus
    };
})(window);
