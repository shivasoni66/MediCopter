/**
 * Page 5: Hardware Status Renderer (Clean Component Health & Operator Readiness Cards)
 */
(function (global) {
    'use strict';

    function renderHardwarePage(snap) {
        const { escapeHtml, formatLocalTime, t, translateStatus } = global.MedicopterUIHelpers;
        const grid = document.getElementById('hw-cards-grid');
        if (!grid) return;

        grid.innerHTML = snap.hardwareComponents
            .map((c) => {
                const isOk = c.status === 'Connected' && !c.warning;
                const isNeutral = (c.status === 'Not Reported' || c.status === 'Unavailable' || c.status === 'Camera Not Connected') && !c.warning;
                const isCrit = c.status === 'Invalid' || c.status === 'Disconnected';
                const isWarn = !isCrit && (Boolean(c.warning) || c.status === 'Unverified' || c.status === 'Stale' || c.status === 'Waiting for Data' || c.status === 'No Fix');
                const dotCls = isOk ? 'bg-[#16A34A]' : isNeutral ? 'bg-[#64748B]' : isWarn ? 'bg-[#D97706]' : 'bg-[#DC2626]';
                const badgeCls = isOk
                    ? 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
                    : isNeutral
                        ? 'mc-pill-neutral'
                        : isWarn
                            ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                            : 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]';

                const statusLabel = translateStatus(c.status) || c.status;
                const description = c.summaryKey
                    ? t(c.summaryKey, c.summaryVars || {}, c.diagnostic)
                    : (c.diagnostic || '');
                const warningText = c.warningKey
                    ? t(c.warningKey, c.summaryVars || {}, c.warning)
                    : c.warning;
                const lastLocal = formatLocalTime(c.lastUpdateMs, c.lastUpdate || 'N/A');

                return `<div class="mc-card mc-card-pad flex flex-col justify-between gap-3 h-full min-w-0">
                    <div class="space-y-2.5">
                        <div class="flex items-start justify-between gap-2">
                            <h3 class="mc-card-title leading-snug break-words min-w-0">${escapeHtml(c.name)}</h3>
                            <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[6px] border text-[12px] font-medium shrink-0 whitespace-nowrap ${badgeCls}">
                                <span class="w-1.5 h-1.5 rounded-full ${dotCls} shrink-0"></span>${escapeHtml(statusLabel)}
                            </span>
                        </div>
                        <p class="text-[13px] leading-relaxed" style="color: var(--text-secondary)">${escapeHtml(description)}</p>
                        ${warningText ? `<div class="text-[12px] font-medium text-[#D97706] bg-[#FFFBEB] border border-[#FDE68A] rounded-[6px] px-2.5 py-1.5 leading-snug">${escapeHtml(warningText)}</div>` : ''}
                    </div>
                    <div class="text-[12px] mc-mono-num pt-2.5 mc-border-t" style="color: var(--text-muted)">${escapeHtml(t('hw.updatedAt', { time: lastLocal }, `Updated ${lastLocal}`))}</div>
                </div>`;
            })
            .join('');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderHardwarePage = renderHardwarePage;
})(window);
