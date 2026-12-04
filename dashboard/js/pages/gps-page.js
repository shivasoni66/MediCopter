/**
 * Page 2: Live GPS Tracking Telemetry Strip, Position Quality & Map Overlay Renderer
 */
(function (global) {
    'use strict';

    function renderGpsStrip(snap) {
        const { formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStatus = i18n ? i18n.translateStatus : (v) => v;
        const u = snap.settings.units;
        const isLiveGps = Boolean(snap.isLiveGps && typeof snap.lat === 'number' && typeof snap.lng === 'number');
        const lastCoord = snap.lastKnownCoord;
        const q = snap.gpsQuality;
        const trQual = i18n ? i18n.translateGpsQuality(q, snap) : { label: q.qualityLabel, warning: q.warning };
        const pktLocalStr = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || 'N/A');
        const lastCoordLocalStr = formatLocalTime(snap.lastKnownCoordAtMs || snap.lastPacketAt, snap.lastKnownCoordAt || pktLocalStr);

        // Bottom Map Information Overlay:
        // Never present old coordinates as current live position. Explicitly label LAST KNOWN POSITION.
        const latText = isLiveGps
            ? `${snap.lat.toFixed(5)}°`
            : lastCoord
                ? tr('map.hud.lastKnownPrefix', 'LAST KNOWN POSITION: {{lat}}', { lat: `${lastCoord[0].toFixed(5)}°` })
                : 'N/A';
        const lngText = isLiveGps
            ? `${snap.lng.toFixed(5)}°`
            : lastCoord
                ? `${lastCoord[1].toFixed(5)}°`
                : 'N/A';

        document.getElementById('map-lat').textContent = latText;
        document.getElementById('map-lng').textContent = lngText;
        const fixDisp = trStatus(snap.gpsFix || 'No Fix');
        document.getElementById('map-fix').textContent =
            typeof snap.satellites === 'number'
                ? tr('map.hud.fixSatsQual', '{{fix}} ({{sats}} sats · {{quality}})', {
                    fix: fixDisp,
                    sats: snap.satellites,
                    quality: trQual.label
                })
                : fixDisp;
        document.getElementById('map-hdg').textContent =
            typeof snap.heading === 'number' ? `${String(snap.heading).padStart(3, '0')}° ${snap.headingCompass}` : 'N/A';
        document.getElementById('map-last-update').textContent =
            !isLiveGps && lastCoord
                ? `${lastCoordLocalStr} (${snap.isStale || snap.isGpsStale ? tr('map.hud.stale', 'Stale') : tr('map.hud.offline', 'Offline')})`
                : pktLocalStr;

        // Shared map HUD Geofence readout (never displays distance from stale or last-known coordinates)
        const geoHudEl = document.getElementById('map-geofence-status');
        if (geoHudEl) {
            const g = snap.geofence;
            if (!g || !g.configured) {
                geoHudEl.className = 'hidden';
                geoHudEl.textContent = '';
            } else if (g.status === 'outside') {
                geoHudEl.className = 'font-semibold text-[#FCA5A5] tabular-nums';
                geoHudEl.textContent = tr('map.hud.geofenceOutside', 'Geofence: OUTSIDE ({{dist}} / {{radius}} m)', {
                    dist: g.distanceM,
                    radius: g.radiusM
                });
            } else if (g.status === 'inside') {
                geoHudEl.className = 'font-semibold text-[#86EFAC] tabular-nums';
                geoHudEl.textContent = tr('map.hud.geofenceInside', 'Geofence: INSIDE ({{dist}} / {{radius}} m)', {
                    dist: g.distanceM,
                    radius: g.radiusM
                });
            } else {
                geoHudEl.className = 'text-[#94A3B8] tabular-nums';
                geoHudEl.textContent = tr('map.hud.geofenceUnavailable', 'Geofence: GPS Unavailable ({{radius}} m limit)', {
                    radius: g.radiusM
                });
            }
        }

        // GPS Position Quality & Readiness Banner (never equate 3D Fix alone with healthy nav readiness)
        const qBanner = document.getElementById('gps-quality-banner');
        if (qBanner) {
            if (q.qualityLevel === 'poor' || q.qualityLevel === 'moderate') {
                qBanner.className = 'p-3.5 rounded-[8px] border text-[13px] bg-[#FFFBEB] border-[#FDE68A] text-[#D97706] font-medium flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = `${trQual.warning || q.warning} (${pktLocalStr})`;
            } else {
                qBanner.className = 'hidden';
                qBanner.textContent = '';
            }
        }

        // Ground-station advisory outside-boundary warning (strictly fresh valid GPS only)
        const geoBanner = document.getElementById('gps-geofence-banner');
        if (geoBanner) {
            const g = snap.geofence;
            if (g && g.configured && g.status === 'outside') {
                geoBanner.className = 'p-3.5 rounded-[8px] border text-[13px] bg-[#FEF2F2] border-[#FECACA] text-[#DC2626] font-semibold flex flex-wrap items-center justify-between gap-2';
                const advMsg = tr('gps.geofenceAdvisory', g.warningMessage, {
                    dist: g.distanceM,
                    home: g.homeName,
                    radius: g.radiusM,
                    excess: g.excessM
                });
                geoBanner.textContent = `${advMsg} (${pktLocalStr})`;
            } else {
                geoBanner.className = 'hidden';
                geoBanner.textContent = '';
            }
        }

        // 7 Live GPS Metric Cards (strictly unified with snap used on Dashboard)
        const gpsStrip = document.getElementById('gps-live-strip');
        if (gpsStrip) {
            document.getElementById('gps-val-lat').textContent = isLiveGps ? `${snap.lat.toFixed(5)}°` : 'N/A';
            document.getElementById('gps-val-lng').textContent = isLiveGps ? `${snap.lng.toFixed(5)}°` : 'N/A';

            const fixEl = document.getElementById('gps-val-fix');
            fixEl.textContent = fixDisp;
            fixEl.className =
                isLiveGps && q.qualityLevel === 'good'
                    ? 'text-[22px] xl:text-[24px] font-semibold leading-tight text-[#16A34A] mt-2'
                    : snap.connectionState === 'disconnected'
                        ? 'text-[22px] xl:text-[24px] font-semibold leading-tight text-[#DC2626] mt-2'
                        : 'text-[22px] xl:text-[24px] font-semibold leading-tight text-[#D97706] mt-2';

            const qualEl = document.getElementById('gps-val-quality');
            if (qualEl) {
                qualEl.textContent = trQual.label || tr('common.unavailable', 'Unavailable');
                qualEl.className =
                    q.qualityLevel === 'good'
                        ? 'text-[12px] font-medium text-[#16A34A] mt-2 leading-snug'
                        : q.qualityLevel === 'poor' || q.qualityLevel === 'moderate'
                            ? 'text-[12px] font-medium text-[#D97706] mt-2 leading-snug'
                            : 'text-[12px] text-[#64748B] mt-2 leading-snug';
            }

            document.getElementById('gps-val-sats').textContent =
                typeof snap.satellites === 'number' ? `${snap.satellites}` : 'N/A';
            document.getElementById('gps-val-hdop').textContent =
                typeof snap.hdop === 'number' ? `HDOP ${snap.hdop.toFixed(2)}` : 'HDOP N/A';

            document.getElementById('gps-val-alt').textContent = fmtAlt(snap.altitude, u);
            document.getElementById('gps-val-agl').textContent =
                `AGL ${fmtAlt(snap.agl, u)}`;

            document.getElementById('gps-val-hdg').textContent =
                typeof snap.heading === 'number' ? `${snap.heading}°` : 'N/A';
            document.getElementById('gps-val-compass').textContent =
                snap.headingCompass && snap.headingCompass !== 'N/A'
                    ? tr('gps.card.bearing', 'Bearing {{compass}}', { compass: snap.headingCompass })
                    : tr('gps.card.compassNa', 'Compass N/A');

            document.getElementById('gps-val-spd').textContent = fmtSpeed(snap.groundSpeed, u);
            document.getElementById('gps-val-kmh').textContent =
                typeof snap.groundSpeedKmh === 'number' ? `${snap.groundSpeedKmh.toFixed(1)} km/h` : 'N/A';
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderGpsStrip = renderGpsStrip;
})(window);
