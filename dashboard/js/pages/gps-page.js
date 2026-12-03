/**
 * Page 2: Live GPS Tracking Telemetry Strip, Geofence Status & Map Overlay Renderer
 */
(function (global) {
    'use strict';

    function renderGpsStrip(snap) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed, fmtDistance, t, translateStatus } = global.MedicopterUIHelpers;
        const u = snap.settings.units;
        const isLiveGps = Boolean(snap.isLiveGps && typeof snap.lat === 'number' && typeof snap.lng === 'number');
        const lastCoord = snap.lastKnownCoord;
        const q = snap.gpsQuality;
        const pktLocalStr = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || 'N/A');
        const lastCoordLocalStr = formatLocalTime(snap.lastKnownCoordAtMs || snap.lastPacketAt, snap.lastKnownCoordAt || pktLocalStr);

        const latEl = document.getElementById('map-lat');
        const lngEl = document.getElementById('map-lng');
        const fixElHud = document.getElementById('map-fix');
        const hdgElHud = document.getElementById('map-hdg');
        const tsElHud = document.getElementById('map-last-update');
        const gfHudEl = document.getElementById('map-hud-geofence');

        if (latEl) {
            latEl.textContent = isLiveGps
                ? `${snap.lat.toFixed(5)}°`
                : lastCoord
                    ? `${lastCoord[0].toFixed(5)}°`
                    : 'N/A';
        }
        if (lngEl) {
            lngEl.textContent = isLiveGps
                ? `${snap.lng.toFixed(5)}°`
                : lastCoord
                    ? `${lastCoord[1].toFixed(5)}°`
                    : 'N/A';
        }
        if (fixElHud) {
            const qualLabel = translateStatus(q.qualityLabel);
            fixElHud.textContent = typeof snap.satellites === 'number'
                ? `${snap.gpsFix || 'No Fix'} (${snap.satellites} sats · ${qualLabel})`
                : translateStatus(snap.gpsFix || 'No Fix');
        }
        if (hdgElHud) {
            hdgElHud.textContent = typeof snap.heading === 'number'
                ? `${String(Math.round(snap.heading)).padStart(3, '0')}° ${snap.headingCompass || ''}`.trim()
                : 'N/A';
        }
        if (tsElHud) {
            tsElHud.textContent = !isLiveGps && lastCoord
                ? `${lastCoordLocalStr} (${translateStatus(snap.isStale || snap.isGpsStale ? 'Stale' : 'Offline')})`
                : pktLocalStr;
        }

        const gf = snap.geofence || { configured: false, home: snap.home, radiusM: null, distanceM: null, status: 'unconfigured' };
        if (gfHudEl) {
            if (!gf.configured) {
                gfHudEl.textContent = gf.home
                    ? t('geofence.homeOnly', { lat: gf.home.lat.toFixed(4), lng: gf.home.lng.toFixed(4) }, 'Home Set')
                    : t('geofence.off', {}, 'Not Set');
                gfHudEl.className = 'font-medium mc-mono-num text-[#94A3B8]';
            } else if (gf.status === 'outside') {
                gfHudEl.textContent = `${fmtDistance(gf.distanceM, u)} / ${fmtDistance(gf.radiusM, u)} (!)` ;
                gfHudEl.className = 'font-semibold mc-mono-num text-[#FCA5A5]';
            } else if (gf.status === 'inside') {
                gfHudEl.textContent = `${fmtDistance(gf.distanceM, u)} / ${fmtDistance(gf.radiusM, u)}`;
                gfHudEl.className = 'font-semibold mc-mono-num text-[#86EFAC]';
            } else {
                gfHudEl.textContent = fmtDistance(gf.radiusM, u);
                gfHudEl.className = 'font-medium mc-mono-num text-[#93C5FD]';
            }
        }

        // GPS Position Quality Banner (concise operator guidance)
        const qBanner = document.getElementById('gps-quality-banner');
        if (qBanner) {
            if (snap.isStale || snap.isGpsStale) {
                qBanner.className = 'mc-banner mc-pill-warning flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = t('gps.bannerStale', { sats: snap.satellites ?? 0, fix: snap.gpsFix || 'No Fix' });
            } else if (q.qualityLevel === 'poor') {
                qBanner.className = 'mc-banner mc-pill-warning flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = t('gps.bannerPoor', { sats: snap.satellites ?? 0, hdop: typeof snap.hdop === 'number' ? snap.hdop.toFixed(2) : 'N/A' });
            } else if (q.qualityLevel === 'moderate') {
                qBanner.className = 'mc-banner mc-pill-warning flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = t('gps.bannerModerate', { sats: snap.satellites ?? 0, hdop: typeof snap.hdop === 'number' ? snap.hdop.toFixed(2) : 'N/A' });
            } else if (isLiveGps && q.qualityLevel === 'good') {
                qBanner.className = 'mc-banner mc-pill-success flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = t('gps.bannerGood', { fix: snap.gpsFix, sats: snap.satellites ?? 0, hdop: typeof snap.hdop === 'number' ? snap.hdop.toFixed(2) : 'N/A' });
            } else if (snap.connectionState !== 'disconnected') {
                qBanner.className = 'mc-banner mc-pill-neutral flex flex-wrap items-center justify-between gap-2';
                qBanner.textContent = t('gps.bannerNoFix', { sats: snap.satellites ?? 0 });
            } else {
                qBanner.className = 'hidden';
                qBanner.textContent = '';
            }
        }

        const gpsStrip = document.getElementById('gps-live-strip');
        if (gpsStrip) {
            document.getElementById('gps-val-lat').textContent = isLiveGps ? `${snap.lat.toFixed(5)}°` : 'N/A';
            document.getElementById('gps-val-lng').textContent = isLiveGps ? `${snap.lng.toFixed(5)}°` : 'N/A';

            const fixEl = document.getElementById('gps-val-fix');
            fixEl.textContent = translateStatus(snap.gpsFix || 'No Fix');
            fixEl.className =
                isLiveGps && q.qualityLevel === 'good'
                    ? 'text-[18px] font-semibold text-[#16A34A] mt-1 truncate'
                    : snap.connectionState === 'disconnected'
                        ? 'text-[18px] font-semibold text-[#DC2626] mt-1 truncate'
                        : 'text-[18px] font-semibold text-[#D97706] mt-1 truncate';

            const qualEl = document.getElementById('gps-val-quality');
            if (qualEl) {
                qualEl.textContent = translateStatus(q.qualityLabel);
                qualEl.className =
                    q.qualityLevel === 'good'
                        ? 'mc-supporting font-medium text-[#16A34A] mt-1 truncate'
                        : q.qualityLevel === 'poor' || q.qualityLevel === 'moderate'
                            ? 'mc-supporting font-medium text-[#D97706] mt-1 truncate'
                            : 'mc-supporting mt-1 truncate';
            }

            document.getElementById('gps-val-sats').textContent =
                typeof snap.satellites === 'number' ? `${snap.satellites}` : 'N/A';
            document.getElementById('gps-val-hdop').textContent =
                typeof snap.hdop === 'number' ? `HDOP ${snap.hdop.toFixed(2)}` : 'HDOP N/A';

            document.getElementById('gps-val-alt').textContent = fmtAlt(snap.altitude, u);
            document.getElementById('gps-val-agl').textContent = `AGL: ${fmtAlt(snap.agl, u)}`;

            document.getElementById('gps-val-hdg').textContent =
                typeof snap.heading === 'number' ? `${Math.round(snap.heading)}°` : 'N/A';
            document.getElementById('gps-val-compass').textContent =
                snap.headingCompass && snap.headingCompass !== 'N/A' ? `${snap.headingCompass}` : 'N/A';

            document.getElementById('gps-val-spd').textContent = fmtSpeed(snap.groundSpeed, u);
            document.getElementById('gps-val-kmh').textContent =
                typeof snap.groundSpeedKmh === 'number' ? `${snap.groundSpeedKmh.toFixed(1)} km/h` : 'N/A';
        }

        const gfSummaryEl = document.getElementById('gps-geofence-summary');
        if (gfSummaryEl) {
            if (!gf.home) {
                gfSummaryEl.innerHTML = `<span style="color: var(--text-muted)">${escapeHtml(t('gps.geofenceNotSet'))}</span>`;
            } else if (!gf.configured) {
                gfSummaryEl.innerHTML = `<span style="color: var(--text-primary)"><strong>${escapeHtml(gf.home.name || 'Home')}</strong> · <span class="mc-mono-num">${gf.home.lat.toFixed(5)}, ${gf.home.lng.toFixed(5)}</span></span><span class="mc-pill mc-pill-neutral">${escapeHtml(t('geofence.off'))}</span>`;
            } else if (gf.status === 'outside') {
                gfSummaryEl.innerHTML = `<span class="font-medium text-[#DC2626]">${escapeHtml(t('geofence.outsideBanner', { dist: fmtDistance(gf.distanceM, u), limit: fmtDistance(gf.radiusM, u) }))}</span><span class="mc-pill mc-pill-danger">Advisory Alert</span>`;
            } else if (gf.status === 'inside') {
                gfSummaryEl.innerHTML = `<span class="font-medium text-[#16A34A]">${escapeHtml(t('geofence.insideBanner', { dist: fmtDistance(gf.distanceM, u), limit: fmtDistance(gf.radiusM, u) }))}</span><span class="mc-pill mc-pill-success">Inside</span>`;
            } else {
                gfSummaryEl.innerHTML = `<span style="color: var(--text-secondary)">${escapeHtml(t('geofence.gpsNotSetBanner', { home: `${gf.home.lat.toFixed(5)}, ${gf.home.lng.toFixed(5)}`, limit: fmtDistance(gf.radiusM, u) }))}</span><span class="mc-pill mc-pill-info">${escapeHtml(t('status.waitingData'))}</span>`;
            }
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderGpsStrip = renderGpsStrip;
})(window);
