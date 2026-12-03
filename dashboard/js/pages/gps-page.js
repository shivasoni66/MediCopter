/**
 * Page 2: Live GPS Tracking Telemetry Strip, Position Quality & Map Overlay Renderer
 */
(function (global) {
    'use strict';

    function renderGpsStrip(snap) {
        const { formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const u = snap.settings.units;
        const isLiveGps = Boolean(snap.isLiveGps && typeof snap.lat === 'number' && typeof snap.lng === 'number');
        const lastCoord = snap.lastKnownCoord;
        const q = snap.gpsQuality;
        const pktLocalStr = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || 'N/A');
        const lastCoordLocalStr = formatLocalTime(snap.lastKnownCoordAtMs || snap.lastPacketAt, snap.lastKnownCoordAt || pktLocalStr);

        // Bottom Map Information Overlay:
        // Never present old coordinates as current live position. Explicitly label LAST KNOWN POSITION.
        const latText = isLiveGps
            ? `${snap.lat.toFixed(5)}°`
            : lastCoord
            ? `LAST KNOWN POSITION: ${lastCoord[0].toFixed(5)}°`
            : 'N/A';
        const lngText = isLiveGps
            ? `${snap.lng.toFixed(5)}°`
            : lastCoord
            ? `${lastCoord[1].toFixed(5)}°`
            : 'N/A';

        document.getElementById('map-lat').textContent = latText;
        document.getElementById('map-lng').textContent = lngText;
        document.getElementById('map-fix').textContent =
            typeof snap.satellites === 'number'
                ? `${snap.gpsFix || 'No Fix'} (${snap.satellites} sats · ${q.qualityLabel})`
                : (snap.gpsFix || 'No Fix');
        document.getElementById('map-hdg').textContent =
            typeof snap.heading === 'number' ? `${String(snap.heading).padStart(3, '0')}° ${snap.headingCompass}` : 'N/A';
        document.getElementById('map-last-update').textContent =
            !isLiveGps && lastCoord
                ? `${lastCoordLocalStr} (${snap.isStale || snap.isGpsStale ? 'Stale' : 'Offline'})`
                : pktLocalStr;

        // GPS Position Quality & Readiness Banner (never equate 3D Fix alone with healthy nav readiness)
        const qBanner = document.getElementById('gps-quality-banner');
        if (qBanner) {
            if (q.qualityLevel === 'poor' || q.qualityLevel === 'moderate') {
                qBanner.className = 'p-3.5 rounded-[8px] border text-[13px] bg-[#FFFBEB] border-[#FDE68A] text-[#D97706] font-medium flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = `${q.warning} · Module: ${q.moduleStatus} · Fix: ${q.fixStatus} · Freshness: ${q.freshness} (${pktLocalStr})`;
            } else {
                qBanner.className = 'hidden';
                qBanner.textContent = '';
            }
        }

        // 7 Live GPS Metric Cards (strictly unified with snap used on Dashboard)
        const gpsStrip = document.getElementById('gps-live-strip');
        if (gpsStrip) {
            document.getElementById('gps-val-lat').textContent = isLiveGps ? `${snap.lat.toFixed(5)}°` : 'N/A';
            document.getElementById('gps-val-lng').textContent = isLiveGps ? `${snap.lng.toFixed(5)}°` : 'N/A';

            const fixEl = document.getElementById('gps-val-fix');
            fixEl.textContent = snap.gpsFix || 'No Fix';
            fixEl.className =
                isLiveGps && q.qualityLevel === 'good'
                    ? 'text-[24px] xl:text-[26px] font-semibold leading-none tracking-tight text-[#16A34A] whitespace-nowrap mt-2'
                    : snap.connectionState === 'disconnected'
                    ? 'text-[24px] xl:text-[26px] font-semibold leading-none tracking-tight text-[#DC2626] whitespace-nowrap mt-2'
                    : 'text-[24px] xl:text-[26px] font-semibold leading-none tracking-tight text-[#D97706] whitespace-nowrap mt-2';

            const qualEl = document.getElementById('gps-val-quality');
            if (qualEl) {
                qualEl.textContent = `Module: ${q.moduleStatus} · ${q.qualityLabel}`;
                qualEl.className =
                    q.qualityLevel === 'good'
                        ? 'text-[12px] font-medium text-[#16A34A] mt-2 whitespace-nowrap truncate'
                        : q.qualityLevel === 'poor' || q.qualityLevel === 'moderate'
                        ? 'text-[12px] font-medium text-[#D97706] mt-2 whitespace-nowrap truncate'
                        : 'text-[12px] text-[#64748B] mt-2 whitespace-nowrap truncate';
            }

            document.getElementById('gps-val-sats').textContent =
                typeof snap.satellites === 'number' ? `${snap.satellites}` : 'N/A';
            document.getElementById('gps-val-hdop').textContent =
                typeof snap.hdop === 'number' ? `HDOP ${snap.hdop.toFixed(2)} · ${q.freshness}` : 'HDOP N/A';

            document.getElementById('gps-val-alt').textContent = fmtAlt(snap.altitude, u);
            document.getElementById('gps-val-agl').textContent =
                `AGL ${fmtAlt(snap.agl, u)} (relative_alt) · MSL: ${snap.altitudeSource || 'N/A'}`;

            document.getElementById('gps-val-hdg').textContent =
                typeof snap.heading === 'number' ? `${snap.heading}°` : 'N/A';
            document.getElementById('gps-val-compass').textContent =
                snap.headingCompass && snap.headingCompass !== 'N/A' ? `Bearing ${snap.headingCompass}` : 'Compass N/A';

            document.getElementById('gps-val-spd').textContent = fmtSpeed(snap.groundSpeed, u);
            document.getElementById('gps-val-kmh').textContent =
                typeof snap.groundSpeedKmh === 'number' ? `${snap.groundSpeedKmh.toFixed(1)} km/h` : 'N/A';
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderGpsStrip = renderGpsStrip;
})(window);
