/**
 * MEDICOPTER Interactive Operator Profile Component
 *
 * Manages local operator profile overview, validated raster avatar upload/preview/remove,
 * role safety controls, visual theme & language selection, real dashboard UI preferences,
 * unsaved-changes warnings, and local preference reset.
 */
(function (global) {
    'use strict';

    const PROFILE_STORAGE_KEY = 'medicopter_operator_profile_v1';
    const THEME_STORAGE_KEY = 'medicopter_theme_preference_v1';

    const DEFAULT_PROFILE = Object.freeze({
        displayName: 'Flight Operator',
        role: 'Operator',
        avatarDataUrl: null,
        lastSavedAt: null
    });

    const DEFAULT_PREFS = Object.freeze({
        mapDefaultLayer: 'satellite',
        followDroneDefault: true,
        units: 'metric',
        notifyLowBattery: true,
        notifyStale: true
    });

    const ALLOWED_ROLES = [
        'Operator',
        'Flight Operator',
        'Mission Specialist',
        'Telemetry Observer',
        'Medical Coordinator'
    ];

    const ELEVATED_ROLE_RE = /\b(admin|administrator|super[\s_-]?admin|super[\s_-]?user|superuser|root|owner|sysadmin|moderator|privileged)\b/i;
    const VALID_THEMES = new Set(['light', 'dark', 'system']);
    const ALLOWED_AVATAR_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const SAFE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
    const MAX_AVATAR_BYTES = 2 * 1024 * 1024; // 2 MB raw file size cap
    const MAX_AVATAR_DIMENSION = 256;
    const MAX_STORED_DATA_URL_LEN = 420000;

    function createProfileController(deps) {
        const telemetry = deps.telemetry;
        const i18n = deps.i18n || global.MedicopterI18n;
        const onLanguageChange = deps.onLanguageChange;
        const onSettingsChange = deps.onSettingsChange;

        const tr = (key, fallback, vars) => {
            if (i18n && typeof i18n.t === 'function') return i18n.t(key, fallback, vars);
            let out = typeof fallback === 'string' ? fallback : key;
            if (vars && typeof out === 'string') {
                out = out.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
            }
            return out;
        };

        const themeMql = typeof global.matchMedia === 'function'
            ? global.matchMedia('(prefers-color-scheme: dark)')
            : null;

        let currentThemePref = 'light';
        let latestSnap = telemetry ? telemetry.getLatestTelemetry() : null;
        let draftAvatarDataUrl = null;
        let savedBaseline = null;
        let toastTimer = null;
        let highlightTimer = null;

        const deriveInitials = (name) => {
            const words = String(name || '').trim().split(/\s+/).filter(Boolean);
            if (!words.length) return 'OP';
            if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
            return (words[0][0] + words[1][0]).toUpperCase();
        };

        const sanitizeAvatarDataUrl = (val) => {
            if (typeof val !== 'string') return null;
            const trimmed = val.trim();
            if (!trimmed || trimmed.length > MAX_STORED_DATA_URL_LEN) return null;
            return SAFE_DATA_URL_RE.test(trimmed) ? trimmed : null;
        };

        const sanitizeRole = (rawRole) => {
            const clean = String(rawRole || '').trim().slice(0, 40);
            if (!clean || ELEVATED_ROLE_RE.test(clean)) return DEFAULT_PROFILE.role;
            const matched = ALLOWED_ROLES.find((r) => r.toLowerCase() === clean.toLowerCase());
            return matched || DEFAULT_PROFILE.role;
        };

        const validateDisplayName = (rawName) => {
            const clean = String(rawName || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
            if (!clean) {
                return { ok: false, value: '', error: tr('profile.personal.nameRequired', 'Display name is required.') };
            }
            if (clean.length < 2) {
                return { ok: false, value: clean, error: tr('profile.personal.nameTooShort', 'Display name must be at least 2 characters.') };
            }
            if (/[<>]/.test(clean) || /[\u0000-\u001F\u007F]/.test(clean)) {
                return { ok: false, value: clean, error: tr('profile.personal.nameInvalidChars', 'Display name contains unsupported characters.') };
            }
            return { ok: true, value: clean.slice(0, 40), error: '' };
        };

        const loadThemePreference = () => {
            try {
                const raw = global.localStorage ? global.localStorage.getItem(THEME_STORAGE_KEY) : null;
                return VALID_THEMES.has(raw) ? raw : 'light';
            } catch (_) {
                return 'light';
            }
        };

        const resolveEffectiveTheme = (pref) => {
            if (pref === 'dark') return 'dark';
            if (pref === 'light') return 'light';
            return themeMql && themeMql.matches ? 'dark' : 'light';
        };

        const syncThemeControlsUI = (pref, effective) => {
            const groupEl = document.getElementById('profile-theme-group');
            if (groupEl && typeof groupEl.querySelectorAll === 'function') {
                groupEl.querySelectorAll('[data-theme-option]').forEach((btn) => {
                    const isSelected = btn.getAttribute('data-theme-option') === pref;
                    btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
                });
            }
            const hintEl = document.getElementById('profile-theme-hint');
            if (hintEl) {
                const effTxt = effective === 'dark'
                    ? tr('profile.theme.dark', 'Dark')
                    : tr('profile.theme.light', 'Light');
                hintEl.textContent = pref === 'system'
                    ? tr('profile.theme.hintSystem', 'Follows operating system theme (currently {{effective}}).', { effective: effTxt })
                    : pref === 'dark'
                        ? tr('profile.theme.hintDark', 'Always uses Dark appearance.')
                        : tr('profile.theme.hintLight', 'Always uses Light appearance.');
            }
        };

        const applyThemePreference = (pref, { persist = true } = {}) => {
            const cleanPref = VALID_THEMES.has(pref) ? pref : 'light';
            currentThemePref = cleanPref;
            const effective = resolveEffectiveTheme(cleanPref);
            if (persist) {
                try {
                    if (global.localStorage) {
                        global.localStorage.setItem(THEME_STORAGE_KEY, cleanPref);
                    }
                } catch (_) { }
            }
            const root = document && document.documentElement;
            let switching = false;
            if (root && typeof root.setAttribute === 'function') {
                const prevEff = root.getAttribute('data-theme');
                switching = Boolean(prevEff && prevEff !== effective && root.classList);
                if (switching) root.classList.add('theme-switching');
                root.setAttribute('data-theme-preference', cleanPref);
                root.setAttribute('data-theme', effective);
            }
            syncThemeControlsUI(cleanPref, effective);
            updateOverviewSummary();
            if (switching && root) {
                void root.offsetWidth;
                root.classList.remove('theme-switching');
            }
        };

        const syncLanguageControlsUI = (lang) => {
            const langGroup = document.getElementById('profile-lang-group');
            if (langGroup && typeof langGroup.querySelectorAll === 'function') {
                langGroup.querySelectorAll('[data-lang-option]').forEach((btn) => {
                    const isSelected = btn.getAttribute('data-lang-option') === lang;
                    btn.setAttribute('aria-checked', isSelected ? 'true' : 'false');
                });
            }
            const hintEl = document.getElementById('profile-lang-hint');
            if (hintEl) {
                hintEl.textContent = lang === 'hi'
                    ? tr('profile.lang.hintHi', 'इंटरफ़ेस भाषा: हिन्दी')
                    : tr('profile.lang.hintEn', 'Interface language: English');
            }
            updateOverviewSummary();
        };

        const loadOperatorProfile = () => {
            try {
                const raw = global.localStorage ? global.localStorage.getItem(PROFILE_STORAGE_KEY) : null;
                if (!raw) return { ...DEFAULT_PROFILE };
                const parsed = JSON.parse(raw);
                const nameCheck = validateDisplayName(parsed && parsed.displayName);
                return {
                    displayName: nameCheck.ok ? nameCheck.value : DEFAULT_PROFILE.displayName,
                    role: sanitizeRole(parsed && parsed.role),
                    avatarDataUrl: sanitizeAvatarDataUrl(parsed && parsed.avatarDataUrl),
                    lastSavedAt: typeof (parsed && parsed.lastSavedAt) === 'string' && parsed.lastSavedAt ? parsed.lastSavedAt : null
                };
            } catch (_) {
                return { ...DEFAULT_PROFILE };
            }
        };

        const saveOperatorProfile = (prof) => {
            try {
                if (global.localStorage) {
                    global.localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(prof));
                }
                return { ok: true };
            } catch (_) {
                return { ok: false, error: tr('profile.avatar.storageFull', 'Could not save photo: browser local storage limit reached.') };
            }
        };

        const getBackendAssignedRole = (snap) => {
            if (snap && snap.operatorAuthenticated && typeof snap.operatorRole === 'string' && snap.operatorRole.trim()) {
                return snap.operatorRole.trim().slice(0, 40);
            }
            return null;
        };

        const renderAvatarInto = (imgEl, initialsEl, containerEl, avatarDataUrl, displayName) => {
            const initials = deriveInitials(displayName);
            if (initialsEl) initialsEl.textContent = initials;
            if (imgEl && avatarDataUrl) {
                imgEl.src = avatarDataUrl;
                imgEl.alt = displayName;
                imgEl.classList.remove('hidden');
                if (initialsEl) initialsEl.classList.add('hidden');
                if (containerEl) containerEl.classList.remove('bg-[#2563EB]');
            } else {
                if (imgEl) {
                    imgEl.removeAttribute('src');
                    imgEl.classList.add('hidden');
                }
                if (initialsEl) initialsEl.classList.remove('hidden');
                if (containerEl) containerEl.classList.add('bg-[#2563EB]');
            }
        };

        const renderSidebarProfile = (prof) => {
            const avEl = document.getElementById('profile-avatar');
            const avImg = document.getElementById('profile-avatar-img');
            const avTxt = document.getElementById('profile-avatar-initials');
            const nmEl = document.getElementById('profile-name');
            const rlEl = document.getElementById('profile-role');
            const effectiveRole = getBackendAssignedRole(latestSnap) || prof.role;
            renderAvatarInto(avImg, avTxt, avEl, prof.avatarDataUrl, prof.displayName);
            if (nmEl) nmEl.textContent = prof.displayName;
            if (rlEl) rlEl.textContent = effectiveRole;
        };

        const getRealDashboardPrefs = () => {
            const s = telemetry ? telemetry.getSettings() : {};
            return {
                mapDefaultLayer: s.mapDefaultLayer === 'standard' ? 'standard' : 'satellite',
                followDroneDefault: s.followDroneDefault !== false,
                units: s.units === 'imperial' ? 'imperial' : 'metric',
                notifyLowBattery: s.notifyLowBattery !== false,
                notifyStale: s.notifyStale !== false
            };
        };

        const readDraftState = () => {
            const profNameIn = document.getElementById('profile-input-name');
            const profRoleIn = document.getElementById('profile-input-role');
            const mapPrefEl = document.getElementById('profile-pref-map-layer');
            const followEl = document.getElementById('profile-pref-follow');
            const unitsEl = document.getElementById('profile-pref-units');
            const battEl = document.getElementById('profile-pref-notify-batt');
            const staleEl = document.getElementById('profile-pref-notify-stale');

            const activeMap = mapPrefEl ? mapPrefEl.getAttribute('data-selected-layer') : 'satellite';
            return {
                displayName: String(profNameIn ? profNameIn.value : '').trim(),
                role: sanitizeRole(profRoleIn ? profRoleIn.value : DEFAULT_PROFILE.role),
                avatarDataUrl: draftAvatarDataUrl || null,
                prefs: {
                    mapDefaultLayer: activeMap === 'standard' ? 'standard' : 'satellite',
                    followDroneDefault: Boolean(followEl && followEl.checked),
                    units: unitsEl && unitsEl.value === 'imperial' ? 'imperial' : 'metric',
                    notifyLowBattery: Boolean(battEl && battEl.checked),
                    notifyStale: Boolean(staleEl && staleEl.checked)
                }
            };
        };

        const isDirty = () => {
            if (!savedBaseline) return false;
            const d = readDraftState();
            if (d.displayName !== savedBaseline.displayName) return true;
            if (d.role !== savedBaseline.role) return true;
            if ((d.avatarDataUrl || '') !== (savedBaseline.avatarDataUrl || '')) return true;
            const bp = savedBaseline.prefs;
            return (
                d.prefs.mapDefaultLayer !== bp.mapDefaultLayer ||
                d.prefs.followDroneDefault !== bp.followDroneDefault ||
                d.prefs.units !== bp.units ||
                d.prefs.notifyLowBattery !== bp.notifyLowBattery ||
                d.prefs.notifyStale !== bp.notifyStale
            );
        };

        const syncDirtyIndicator = () => {
            const dirtyBadge = document.getElementById('profile-dirty-indicator');
            const dirty = isDirty();
            if (dirtyBadge) dirtyBadge.classList.toggle('hidden', !dirty);
            if (!dirty) {
                const warnBar = document.getElementById('profile-unsaved-warning');
                if (warnBar) warnBar.classList.add('hidden');
            }
        };

        const updateOverviewSummary = () => {
            const summaryEl = document.getElementById('profile-overview-summary');
            if (!summaryEl) return;
            const station = (telemetry && telemetry.getSettings().droneId) || 'MEDICOPTER-01';
            const effTheme = currentThemePref === 'dark'
                ? tr('profile.theme.dark', 'Dark')
                : currentThemePref === 'system'
                    ? tr('profile.theme.system', 'System default')
                    : tr('profile.theme.light', 'Light');
            const lang = i18n ? i18n.getLanguage() : 'en';
            const langTxt = lang === 'hi' ? tr('profile.lang.hi', 'हिन्दी (Hindi)') : tr('profile.lang.en', 'English');
            summaryEl.textContent = tr('profile.overview.summary', 'Station {{station}} · {{theme}} theme · {{lang}}', {
                station,
                theme: effTheme,
                lang: langTxt
            });
        };

        const updateConnectionStatus = (snap) => {
            latestSnap = snap || latestSnap;
            const s = latestSnap;
            const dot = document.getElementById('profile-overview-status-dot');
            const badge = document.getElementById('profile-overview-conn-badge');
            const badgeDot = document.getElementById('profile-overview-conn-dot');
            const badgeText = document.getElementById('profile-overview-conn-text');
            if (!dot && !badge) return;

            let stateKind = 'offline';
            if (s && s.connectionState === 'connected_valid') {
                stateKind = 'online';
            } else if (
                s && (
                    s.backendConnected ||
                    s.wsConnected ||
                    s.connectionState === 'ws_connected_no_telemetry' ||
                    s.connectionState === 'connecting' ||
                    s.connectionState === 'reconnecting' ||
                    s.connectionState === 'stale'
                )
            ) {
                stateKind = 'standby';
            }

            if (dot) {
                dot.className = stateKind === 'online'
                    ? 'w-3.5 h-3.5 rounded-full bg-[#16A34A] border-2 border-white absolute bottom-0 right-0'
                    : stateKind === 'standby'
                        ? 'w-3.5 h-3.5 rounded-full bg-[#D97706] border-2 border-white absolute bottom-0 right-0'
                        : 'w-3.5 h-3.5 rounded-full bg-[#DC2626] border-2 border-white absolute bottom-0 right-0';
            }
            if (badge && badgeText && badgeDot) {
                if (stateKind === 'online') {
                    badge.className = 'mc-badge inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#BBF7D0]';
                    badgeText.textContent = tr('profile.overview.online', 'Online');
                } else if (stateKind === 'standby') {
                    badge.className = 'mc-badge inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A]';
                    badgeText.textContent = tr('profile.overview.standby', 'Standby');
                } else {
                    badge.className = 'mc-badge inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]';
                    badgeText.textContent = tr('profile.overview.offline', 'Offline');
                }
            }
            syncRoleLockState();
            updateOverviewSummary();
        };

        const syncRoleLockState = () => {
            const profRoleIn = document.getElementById('profile-input-role');
            const badge = document.getElementById('profile-role-source-badge');
            const note = document.getElementById('profile-role-note');
            const backendRole = getBackendAssignedRole(latestSnap);
            if (!profRoleIn) return;
            if (backendRole) {
                let hasOpt = Array.from(profRoleIn.options).some((o) => o.value === backendRole);
                if (!hasOpt) {
                    const opt = document.createElement('option');
                    opt.value = backendRole;
                    opt.textContent = backendRole;
                    profRoleIn.appendChild(opt);
                }
                profRoleIn.value = backendRole;
                profRoleIn.disabled = true;
                if (badge) {
                    badge.textContent = tr('profile.personal.backendBadge', 'Backend auth (read-only)');
                    badge.className = 'mc-badge px-2 py-0.5 rounded-[6px] font-medium bg-[#EFF6FF] text-[#2563EB] border border-[#BFDBFE]';
                }
                if (note) note.textContent = tr('profile.personal.roleBackendReadOnly', 'Role assigned by backend authentication (read-only).');
            } else {
                profRoleIn.disabled = false;
                if (badge) {
                    badge.textContent = tr('profile.personal.localBadge', 'Local profile');
                    badge.className = 'mc-badge px-2 py-0.5 rounded-[6px] font-medium bg-[#F8FAFC] text-[#64748B] border border-[#E2E8F0]';
                }
                if (note) note.textContent = tr('profile.personal.roleNote', 'Standard ground station operator role. Elevated administrative roles require backend authorization.');
            }
        };

        const syncAvatarActionButtons = () => {
            const uploadBtnText = document.getElementById('profile-avatar-upload-text');
            const removeBtn = document.getElementById('profile-avatar-remove-btn');
            const hasPhoto = Boolean(draftAvatarDataUrl);
            if (uploadBtnText) {
                uploadBtnText.textContent = hasPhoto
                    ? tr('profile.overview.replacePhoto', 'Replace photo')
                    : tr('profile.overview.uploadPhoto', 'Upload photo');
            }
            if (removeBtn) removeBtn.classList.toggle('hidden', !hasPhoto);
        };

        const syncProfileModalPreview = () => {
            const profNameIn = document.getElementById('profile-input-name');
            const profRoleIn = document.getElementById('profile-input-role');
            const rawNm = String(profNameIn ? profNameIn.value : '');
            const nm = rawNm.trim() || DEFAULT_PROFILE.displayName;
            const rl = getBackendAssignedRole(latestSnap) || sanitizeRole(profRoleIn ? profRoleIn.value : DEFAULT_PROFILE.role);

            const pAvWrap = document.getElementById('profile-modal-avatar');
            const pAvImg = document.getElementById('profile-modal-avatar-img');
            const pAvTxt = document.getElementById('profile-modal-avatar-initials');
            const pNm = document.getElementById('profile-modal-preview-name');
            const pRl = document.getElementById('profile-modal-preview-role');
            const countEl = document.getElementById('profile-name-count');

            renderAvatarInto(pAvImg, pAvTxt, pAvWrap, draftAvatarDataUrl, nm);
            if (pNm) pNm.textContent = nm;
            if (pRl) pRl.textContent = rl;
            if (countEl) countEl.textContent = `${rawNm.trim().length}/40`;
            syncAvatarActionButtons();
            syncDirtyIndicator();
        };

        const setNameError = (msg) => {
            const inp = document.getElementById('profile-input-name');
            const err = document.getElementById('profile-name-error');
            if (inp) inp.setAttribute('aria-invalid', msg ? 'true' : 'false');
            if (err) {
                err.textContent = msg || '';
                err.classList.toggle('hidden', !msg);
            }
        };

        const setAvatarError = (msg) => {
            const err = document.getElementById('profile-avatar-error');
            if (err) {
                err.textContent = msg || '';
                err.classList.toggle('hidden', !msg);
            }
        };

        const setPrefMapLayerUI = (layer) => {
            const wrap = document.getElementById('profile-pref-map-layer');
            const satBtn = document.getElementById('profile-pref-map-sat');
            const stdBtn = document.getElementById('profile-pref-map-std');
            const clean = layer === 'standard' ? 'standard' : 'satellite';
            if (wrap) wrap.setAttribute('data-selected-layer', clean);
            if (satBtn) satBtn.setAttribute('aria-pressed', clean === 'satellite' ? 'true' : 'false');
            if (stdBtn) stdBtn.setAttribute('aria-pressed', clean === 'standard' ? 'true' : 'false');
        };

        const syncLastSavedDisplay = (isoTs) => {
            const el = document.getElementById('profile-last-saved-value');
            if (!el) return;
            if (!isoTs) {
                el.textContent = tr('profile.local.neverSaved', 'Not saved yet in this browser');
                return;
            }
            try {
                const d = new Date(isoTs);
                if (Number.isNaN(d.getTime())) {
                    el.textContent = tr('profile.local.neverSaved', 'Not saved yet in this browser');
                    return;
                }
                const langTag = i18n && i18n.getLanguage() === 'hi' ? 'hi-IN' : 'en-IN';
                el.textContent = d.toLocaleString(langTag, {
                    dateStyle: 'medium',
                    timeStyle: 'short'
                });
            } catch (_) {
                el.textContent = isoTs;
            }
        };

        const hydrateModalFromSaved = () => {
            const prof = loadOperatorProfile();
            const prefs = getRealDashboardPrefs();
            draftAvatarDataUrl = prof.avatarDataUrl;
            savedBaseline = {
                displayName: prof.displayName,
                role: prof.role,
                avatarDataUrl: prof.avatarDataUrl,
                prefs: { ...prefs }
            };

            const profNameIn = document.getElementById('profile-input-name');
            const profRoleIn = document.getElementById('profile-input-role');
            const followEl = document.getElementById('profile-pref-follow');
            const unitsEl = document.getElementById('profile-pref-units');
            const battEl = document.getElementById('profile-pref-notify-batt');
            const staleEl = document.getElementById('profile-pref-notify-stale');

            if (profNameIn) profNameIn.value = prof.displayName;
            if (profRoleIn) profRoleIn.value = prof.role;
            setPrefMapLayerUI(prefs.mapDefaultLayer);
            if (followEl) followEl.checked = prefs.followDroneDefault;
            if (unitsEl) unitsEl.value = prefs.units;
            if (battEl) battEl.checked = prefs.notifyLowBattery;
            if (staleEl) staleEl.checked = prefs.notifyStale;

            setNameError('');
            setAvatarError('');
            const fb = document.getElementById('profile-save-feedback');
            if (fb) fb.textContent = '';
            const warnBar = document.getElementById('profile-unsaved-warning');
            if (warnBar) warnBar.classList.add('hidden');
            const resetConfirm = document.getElementById('profile-reset-confirm');
            if (resetConfirm) resetConfirm.classList.add('hidden');

            syncRoleLockState();
            syncLastSavedDisplay(prof.lastSavedAt);
            applyThemePreference(loadThemePreference(), { persist: false });
            if (i18n) syncLanguageControlsUI(i18n.getLanguage());
            updateConnectionStatus(latestSnap);
            syncProfileModalPreview();
        };

        const hideToast = () => {
            const toast = document.getElementById('profile-saved-toast');
            if (toast) toast.classList.add('hidden');
            if (toastTimer) {
                clearTimeout(toastTimer);
                toastTimer = null;
            }
        };

        const showToast = (msg) => {
            const toast = document.getElementById('profile-saved-toast');
            const toastTxt = document.getElementById('profile-saved-toast-text');
            if (!toast || !toastTxt) return;
            toastTxt.textContent = msg;
            toast.classList.remove('hidden');
            if (toastTimer) clearTimeout(toastTimer);
            toastTimer = setTimeout(hideToast, 3000);
        };

        const readAndProcessAvatarFile = (file) => {
            return new Promise((resolve) => {
                if (!file) return resolve({ ok: false, error: '' });
                const mime = String(file.type || '').toLowerCase();
                if (!ALLOWED_AVATAR_MIMES.has(mime)) {
                    return resolve({
                        ok: false,
                        error: tr('profile.avatar.invalidType', 'Unsupported file type. Choose a PNG, JPG, WebP, or GIF image.')
                    });
                }
                if (!file.size || file.size > MAX_AVATAR_BYTES) {
                    return resolve({
                        ok: false,
                        error: tr('profile.avatar.tooLarge', 'Image file is too large. Maximum allowed size is 2 MB.')
                    });
                }
                const reader = new FileReader();
                reader.onerror = () => resolve({
                    ok: false,
                    error: tr('profile.avatar.loadFailed', 'Could not read this image file. Try another image.')
                });
                reader.onload = () => {
                    const rawDataUrl = typeof reader.result === 'string' ? reader.result : '';
                    if (!SAFE_DATA_URL_RE.test(rawDataUrl)) {
                        return resolve({
                            ok: false,
                            error: tr('profile.avatar.invalidType', 'Unsupported file type. Choose a PNG, JPG, WebP, or GIF image.')
                        });
                    }
                    const img = new Image();
                    img.onerror = () => resolve({
                        ok: false,
                        error: tr('profile.avatar.loadFailed', 'Could not read this image file. Try another image.')
                    });
                    img.onload = () => {
                        if (!img.naturalWidth || !img.naturalHeight) {
                            return resolve({
                                ok: false,
                                error: tr('profile.avatar.loadFailed', 'Could not read this image file. Try another image.')
                            });
                        }
                        const needsResize = (
                            Math.max(img.naturalWidth, img.naturalHeight) > MAX_AVATAR_DIMENSION ||
                            rawDataUrl.length > MAX_STORED_DATA_URL_LEN
                        );
                        if (!needsResize) {
                            return resolve({ ok: true, dataUrl: rawDataUrl });
                        }
                        try {
                            const scale = Math.min(1, MAX_AVATAR_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight));
                            const w = Math.max(1, Math.round(img.naturalWidth * scale));
                            const h = Math.max(1, Math.round(img.naturalHeight * scale));
                            const canvas = document.createElement('canvas');
                            canvas.width = w;
                            canvas.height = h;
                            const ctx = canvas.getContext('2d');
                            if (!ctx) return resolve({ ok: false, error: tr('profile.avatar.loadFailed', 'Could not read this image file. Try another image.') });
                            ctx.drawImage(img, 0, 0, w, h);
                            const outMime = mime === 'image/png' ? 'image/png' : 'image/jpeg';
                            const compressed = outMime === 'image/jpeg'
                                ? canvas.toDataURL('image/jpeg', 0.86)
                                : canvas.toDataURL('image/png');
                            if (!SAFE_DATA_URL_RE.test(compressed) || compressed.length > MAX_STORED_DATA_URL_LEN) {
                                return resolve({
                                    ok: false,
                                    error: tr('profile.avatar.tooLarge', 'Image file is too large. Maximum allowed size is 2 MB.')
                                });
                            }
                            return resolve({ ok: true, dataUrl: compressed });
                        } catch (_) {
                            return resolve({ ok: false, error: tr('profile.avatar.loadFailed', 'Could not read this image file. Try another image.') });
                        }
                    };
                    img.src = rawDataUrl;
                };
                reader.readAsDataURL(file);
            });
        };

        const openModal = () => {
            const modal = document.getElementById('profile-modal');
            if (!modal) return;
            hideToast();
            hydrateModalFromSaved();
            modal.classList.remove('hidden');
        };

        const forceCloseModal = () => {
            const modal = document.getElementById('profile-modal');
            if (!modal) return;
            const warnBar = document.getElementById('profile-unsaved-warning');
            if (warnBar) warnBar.classList.add('hidden');
            modal.classList.add('hidden');
        };

        const requestCloseModal = () => {
            const modal = document.getElementById('profile-modal');
            if (!modal || modal.classList.contains('hidden')) return;
            if (!isDirty()) {
                forceCloseModal();
                return;
            }
            const warnBar = document.getElementById('profile-unsaved-warning');
            if (warnBar) warnBar.classList.remove('hidden');
        };

        const bindEvents = () => {
            const profileModal = document.getElementById('profile-modal');
            const profileCardBtn = document.getElementById('profile-card-btn');
            const profileForm = document.getElementById('profile-form');
            const profNameIn = document.getElementById('profile-input-name');
            const profRoleIn = document.getElementById('profile-input-role');
            const closeProfBtn = document.getElementById('close-profile-modal-btn');
            const cancelProfBtn = document.getElementById('cancel-profile-modal-btn');
            const editBtn = document.getElementById('profile-edit-btn');
            const personalCard = document.getElementById('profile-section-personal');

            const avatarInput = document.getElementById('profile-avatar-input');
            const avatarUploadBtn = document.getElementById('profile-avatar-upload-btn');
            const avatarRemoveBtn = document.getElementById('profile-avatar-remove-btn');

            const themeGroup = document.getElementById('profile-theme-group');
            const langGroup = document.getElementById('profile-lang-group');

            const mapSatBtn = document.getElementById('profile-pref-map-sat');
            const mapStdBtn = document.getElementById('profile-pref-map-std');
            const followEl = document.getElementById('profile-pref-follow');
            const unitsEl = document.getElementById('profile-pref-units');
            const battEl = document.getElementById('profile-pref-notify-batt');
            const staleEl = document.getElementById('profile-pref-notify-stale');

            const discardCloseBtn = document.getElementById('profile-discard-close-btn');
            const keepEditingBtn = document.getElementById('profile-keep-editing-btn');

            const resetBtn = document.getElementById('profile-reset-btn');
            const resetConfirmBox = document.getElementById('profile-reset-confirm');
            const resetConfirmBtn = document.getElementById('profile-reset-confirm-btn');
            const resetCancelBtn = document.getElementById('profile-reset-cancel-btn');

            if (profileCardBtn) profileCardBtn.addEventListener('click', openModal);
            if (closeProfBtn) closeProfBtn.addEventListener('click', requestCloseModal);
            if (cancelProfBtn) {
                cancelProfBtn.addEventListener('click', () => {
                    hydrateModalFromSaved();
                    forceCloseModal();
                });
            }
            if (profileModal) {
                profileModal.addEventListener('click', (e) => {
                    if (e.target === profileModal) requestCloseModal();
                });
            }
            if (discardCloseBtn) {
                discardCloseBtn.addEventListener('click', () => {
                    hydrateModalFromSaved();
                    forceCloseModal();
                });
            }
            if (keepEditingBtn) {
                keepEditingBtn.addEventListener('click', () => {
                    const warnBar = document.getElementById('profile-unsaved-warning');
                    if (warnBar) warnBar.classList.add('hidden');
                });
            }

            if (editBtn && profNameIn) {
                editBtn.addEventListener('click', () => {
                    if (personalCard) {
                        personalCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        personalCard.classList.add('profile-section-card--highlight');
                        if (highlightTimer) clearTimeout(highlightTimer);
                        highlightTimer = setTimeout(() => {
                            personalCard.classList.remove('profile-section-card--highlight');
                        }, 1100);
                    }
                    profNameIn.focus();
                    if (typeof profNameIn.select === 'function') profNameIn.select();
                });
            }

            if (profNameIn) {
                profNameIn.addEventListener('input', () => {
                    const chk = validateDisplayName(profNameIn.value);
                    setNameError(chk.ok ? '' : chk.error);
                    syncProfileModalPreview();
                });
            }
            if (profRoleIn) {
                profRoleIn.addEventListener('change', syncProfileModalPreview);
                profRoleIn.addEventListener('input', syncProfileModalPreview);
            }

            if (avatarUploadBtn && avatarInput) {
                avatarUploadBtn.addEventListener('click', () => avatarInput.click());
                avatarInput.addEventListener('change', async () => {
                    const file = avatarInput.files && avatarInput.files[0];
                    avatarInput.value = '';
                    if (!file) return;
                    setAvatarError('');
                    const result = await readAndProcessAvatarFile(file);
                    if (!result.ok) {
                        setAvatarError(result.error);
                        return;
                    }
                    draftAvatarDataUrl = result.dataUrl;
                    syncProfileModalPreview();
                });
            }
            if (avatarRemoveBtn) {
                avatarRemoveBtn.addEventListener('click', () => {
                    setAvatarError('');
                    draftAvatarDataUrl = null;
                    syncProfileModalPreview();
                });
            }

            if (themeGroup) {
                themeGroup.querySelectorAll('[data-theme-option]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        applyThemePreference(btn.getAttribute('data-theme-option'), { persist: true });
                    });
                });
            }
            if (langGroup) {
                langGroup.querySelectorAll('[data-lang-option]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const opt = btn.getAttribute('data-lang-option');
                        if (typeof onLanguageChange === 'function') {
                            onLanguageChange(opt, { persist: true });
                        } else if (i18n) {
                            i18n.setLanguage(opt, { persist: true });
                            syncLanguageControlsUI(i18n.getLanguage());
                        }
                    });
                });
            }

            if (mapSatBtn) {
                mapSatBtn.addEventListener('click', () => {
                    setPrefMapLayerUI('satellite');
                    syncDirtyIndicator();
                });
            }
            if (mapStdBtn) {
                mapStdBtn.addEventListener('click', () => {
                    setPrefMapLayerUI('standard');
                    syncDirtyIndicator();
                });
            }
            [followEl, unitsEl, battEl, staleEl].forEach((el) => {
                if (el) el.addEventListener('change', syncDirtyIndicator);
            });

            if (resetBtn && resetConfirmBox) {
                resetBtn.addEventListener('click', () => {
                    resetConfirmBox.classList.remove('hidden');
                });
            }
            if (resetCancelBtn && resetConfirmBox) {
                resetCancelBtn.addEventListener('click', () => {
                    resetConfirmBox.classList.add('hidden');
                });
            }
            if (resetConfirmBtn) {
                resetConfirmBtn.addEventListener('click', () => {
                    const resetProf = { ...DEFAULT_PROFILE };
                    try {
                        if (global.localStorage) {
                            global.localStorage.removeItem(PROFILE_STORAGE_KEY);
                        }
                    } catch (_) { }
                    applyThemePreference('light', { persist: true });
                    if (typeof onLanguageChange === 'function') {
                        onLanguageChange('en', { persist: true });
                    }
                    if (telemetry) {
                        const prevSettings = telemetry.getSettings();
                        telemetry.saveSettings({ ...DEFAULT_PREFS });
                        if (typeof onSettingsChange === 'function') {
                            onSettingsChange(prevSettings, telemetry.getSettings());
                        }
                    }
                    renderSidebarProfile(resetProf);
                    hydrateModalFromSaved();
                    const fb = document.getElementById('profile-save-feedback');
                    if (fb) {
                        fb.className = 'mc-supporting-text mc-status-text font-medium text-[#2563EB]';
                        fb.textContent = tr('profile.local.resetDone', 'Local preferences reset to defaults.');
                    }
                });
            }

            if (profileForm) {
                profileForm.addEventListener('submit', (e) => {
                    e.preventDefault();
                    const nameCheck = validateDisplayName(profNameIn ? profNameIn.value : '');
                    const fb = document.getElementById('profile-save-feedback');
                    if (!nameCheck.ok) {
                        setNameError(nameCheck.error);
                        if (fb) {
                            fb.className = 'mc-supporting-text mc-status-text font-medium text-[#DC2626]';
                            fb.textContent = tr('profile.saveFailed', 'Fix validation errors before saving.');
                        }
                        if (profNameIn) profNameIn.focus();
                        return;
                    }

                    setNameError('');
                    setAvatarError('');
                    const nowIso = new Date().toISOString();
                    const nextProfile = {
                        displayName: nameCheck.value,
                        role: sanitizeRole(profRoleIn ? profRoleIn.value : DEFAULT_PROFILE.role),
                        avatarDataUrl: sanitizeAvatarDataUrl(draftAvatarDataUrl),
                        lastSavedAt: nowIso
                    };
                    const storeRes = saveOperatorProfile(nextProfile);
                    if (!storeRes.ok) {
                        setAvatarError(storeRes.error);
                        if (fb) {
                            fb.className = 'mc-supporting-text mc-status-text font-medium text-[#DC2626]';
                            fb.textContent = storeRes.error;
                        }
                        return;
                    }

                    const draft = readDraftState();
                    if (telemetry) {
                        const prevSettings = telemetry.getSettings();
                        const prefsChanged = savedBaseline && (
                            draft.prefs.mapDefaultLayer !== savedBaseline.prefs.mapDefaultLayer ||
                            draft.prefs.followDroneDefault !== savedBaseline.prefs.followDroneDefault ||
                            draft.prefs.units !== savedBaseline.prefs.units ||
                            draft.prefs.notifyLowBattery !== savedBaseline.prefs.notifyLowBattery ||
                            draft.prefs.notifyStale !== savedBaseline.prefs.notifyStale
                        );
                        if (prefsChanged) {
                            telemetry.saveSettings({ ...draft.prefs });
                            if (typeof onSettingsChange === 'function') {
                                onSettingsChange(prevSettings, telemetry.getSettings());
                            }
                        }
                    }

                    applyThemePreference(currentThemePref, { persist: true });
                    renderSidebarProfile(nextProfile);
                    savedBaseline = {
                        displayName: nextProfile.displayName,
                        role: nextProfile.role,
                        avatarDataUrl: nextProfile.avatarDataUrl,
                        prefs: { ...draft.prefs }
                    };
                    syncLastSavedDisplay(nowIso);
                    syncProfileModalPreview();

                    if (fb) {
                        fb.className = 'mc-supporting-text mc-status-text font-medium text-[#16A34A]';
                        fb.textContent = tr('profile.saved', 'Profile saved.');
                    }
                    forceCloseModal();
                    showToast(tr('profile.saved', 'Profile saved.'));
                });
            }

            if (themeMql) {
                const onSystemThemeChange = () => {
                    if (currentThemePref === 'system') {
                        applyThemePreference('system', { persist: false });
                    }
                };
                if (typeof themeMql.addEventListener === 'function') {
                    themeMql.addEventListener('change', onSystemThemeChange);
                } else if (typeof themeMql.addListener === 'function') {
                    themeMql.addListener(onSystemThemeChange);
                }
            }
        };

        const init = () => {
            currentThemePref = loadThemePreference();
            applyThemePreference(currentThemePref, { persist: false });
            if (i18n) {
                syncLanguageControlsUI(i18n.getLanguage());
            }
            const prof = loadOperatorProfile();
            renderSidebarProfile(prof);
            updateConnectionStatus(latestSnap);
            bindEvents();
        };

        return {
            init,
            applyThemePreference,
            loadThemePreference,
            resolveEffectiveTheme,
            syncThemeControlsUI,
            syncLanguageControlsUI,
            getThemePreference: () => currentThemePref,
            updateConnectionStatus,
            syncTranslations: () => {
                syncThemeControlsUI(currentThemePref, resolveEffectiveTheme(currentThemePref));
                if (i18n) syncLanguageControlsUI(i18n.getLanguage());
                const prof = loadOperatorProfile();
                renderSidebarProfile(prof);
                syncRoleLockState();
                syncLastSavedDisplay(prof.lastSavedAt);
                updateConnectionStatus(latestSnap);
                syncAvatarActionButtons();
            },
            requestCloseModal,
            forceCloseModal
        };
    }

    global.MedicopterProfile = {
        createProfileController,
        ALLOWED_ROLES: [...ALLOWED_ROLES],
        DEFAULT_PROFILE: { ...DEFAULT_PROFILE }
    };
})(window);
