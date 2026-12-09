'use strict';

/**
 * Hardware Status Detection Verification Suite
 * Covers FlySky FS-i6S (RC channels vs RSSI separation, failsafe/loss, staleness,
 * disconnection, Wi-Fi RSSI isolation) and ESC & Motors M1-M4 (SimonK 30A PWM output
 * vs ESC RPM telemetry separation, zeroed/corrupt PWM rejection, staleness, disconnection)
 * across TelemetryService, Hardware Status DOM rendering, and EN/HI i18n.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const fixtures = require('./fixtures/hardware-packets');

const ROOT = path.resolve(__dirname, '..');

function createDashboardSandbox() {
    const hwSummary = { innerHTML: '' };
    const hwGrid = { innerHTML: '' };
    const elems = { 'hw-summary-grid': hwSummary, 'hw-cards-grid': hwGrid };
    const store = {};
    let mockNow = 1700000000000;

    class MockDate extends Date {
        constructor(...args) {
            super(args.length === 0 ? mockNow : args[0]);
        }
        static now() {
            return mockNow;
        }
    }

    const sandbox = {
        console,
        Date: MockDate,
        setTimeout: () => 0,
        clearTimeout: () => { },
        setInterval: () => 0,
        clearInterval: () => { },
        navigator: { language: 'en-US' },
        matchMedia: () => ({ matches: false, addEventListener() { } }),
        localStorage: {
            getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
            setItem(k, v) { store[k] = String(v); },
            removeItem(k) { delete store[k]; }
        },
        sessionStorage: {
            getItem() { return null; },
            setItem() { },
            removeItem() { }
        },
        document: {
            documentElement: { lang: 'en', setAttribute() { } },
            getElementById(id) { return elems[id] || null; },
            querySelectorAll() { return []; },
            querySelector() { return null; },
            addEventListener() { }
        },
        window: {
            location: { hash: '#/hardware', hostname: 'localhost' },
            addEventListener() { }
        }
    };
    sandbox.window.localStorage = sandbox.localStorage;
    sandbox.window.document = sandbox.document;
    sandbox.window.navigator = sandbox.navigator;

    vm.createContext(sandbox);
    for (const rel of [
        'dashboard/js/config.js',
        'dashboard/js/i18n.js',
        'dashboard/js/components/ui-helpers.js',
        'dashboard/js/telemetry-service.js',
        'dashboard/js/pages/hardware-page.js'
    ]) {
        const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        vm.runInContext(code, sandbox, { filename: rel });
    }

    const svc = new sandbox.window.MedicopterTelemetryService({
        settings: { apiBaseUrl: '', socketUrl: '' }
    });
    const render = () => {
        const snap = svc.getSnapshot();
        sandbox.window.MedicopterPages.renderHardwarePage(snap);
        return { snap, html: hwGrid.innerHTML, summaryHtml: hwSummary.innerHTML };
    };

    return {
        sandbox,
        svc,
        hwGrid,
        hwSummary,
        render,
        advanceClock(ms) { mockNow += ms; },
        getNow() { return mockNow; }
    };
}

function getCardHtml(fullHtml, titleText) {
    const escaped = String(titleText).replace(/&/g, '&amp;');
    const idx = fullHtml.indexOf(escaped);
    assert.ok(idx >= 0, `Expected card heading '${titleText}' in rendered HTML`);
    const sliceFromTitle = fullHtml.slice(idx);
    const nextCardIdx = sliceFromTitle.indexOf('<div class="bg-white border border-[#E2E8F0]', 10);
    return nextCardIdx > 0 ? sliceFromTitle.slice(0, nextCardIdx) : sliceFromTitle;
}

(() => {
    // -------------------------------------------------------------------------
    // PART A: FlySky FS-i6S Transmitter Scenarios (1..6)
    // -------------------------------------------------------------------------
    {
        const env = createDashboardSandbox();
        const { svc, render } = env;

        // 1. Valid RC channel inputs + missing RSSI (255 -> null) + strong Wi-Fi RSSI (-37 dBm)
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcNoRssiSimonKPwm }), true);
        let { snap, html, summaryHtml } = render();
        let rc = snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rc.status, 'RC Input Detected');
        assert.strictEqual(rc.rssiStatus, 'RSSI Unavailable');
        assert.strictEqual(snap.rssiDbm, null);
        let rcHtml = getCardHtml(html, 'FlySky FS-i6S Transmitter');
        assert.ok(rcHtml.includes('RC Input Detected'), 'FlySky badge must show RC Input Detected');
        assert.ok(rcHtml.includes('Receiving control signals from the pilot remote.'), 'FlySky must show clear student-friendly RC description');
        assert.ok(!rcHtml.includes('Installed: Yes'), 'Default card view must omit repeated Installed: Yes row');
        assert.ok(rcHtml.includes('data-hw-details="rc" class="hidden'), 'Technical details must stay collapsed until clicked');
        assert.ok(rcHtml.includes('RSSI Unavailable'), 'FlySky expandable details must show RSSI Unavailable separately');
        assert.ok(rcHtml.includes('8 ch active'), 'FlySky expandable details must show active channel count');
        // Summary strip reflects actual live counts without hardcoded numbers or false Connected inflation
        assert.ok(summaryHtml.includes('Total Components') && summaryHtml.includes('>12<'), 'Summary strip must compute actual total components');
        // 6. Never show ESP32 Wi-Fi RSSI (-37) on FlySky card
        assert.ok(!rcHtml.includes('-37') && !rc.diagnostic.includes('-37') && !rc.telemetryAvailability.includes('-37'), 'ESP32 Wi-Fi RSSI must NEVER appear on FlySky card');
        assert.ok(rcHtml.includes('bg-[#F0FDF4]'), 'RC Input Detected should render healthy green status badge');

        // 2. Valid RC channels + valid RSSI (-61 dBm)
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcWithRssiAndEscRpm }), true);
        ({ snap, html } = render());
        rc = snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rc.status, 'RC Input Detected');
        assert.strictEqual(rc.rssiStatus, 'RSSI Available');
        assert.strictEqual(snap.rssiDbm, -61);
        rcHtml = getCardHtml(html, 'FlySky FS-i6S Transmitter');
        assert.ok(rcHtml.includes('RSSI Available (-61 dBm)'), 'Valid RC RSSI must display separately');
        assert.ok(!rcHtml.includes('-38'), 'Wi-Fi RSSI (-38) must NOT leak onto FlySky card');

        // 3a. Transmitter / receiver off -> chancount=0 / rcInputLost=true
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcInputLost }), true);
        ({ snap, html } = render());
        rc = snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rc.status, 'RC Input Lost');
        assert.strictEqual(snap.rcInputValid, false);
        rcHtml = getCardHtml(html, 'FlySky FS-i6S Transmitter');
        assert.ok(rcHtml.includes('RC Input Lost'));
        assert.ok(rcHtml.includes('bg-[#FEF2F2]'), 'RC Input Lost must render critical red badge, not active green');
        assert.ok(!rcHtml.includes('RC Input Detected'));

        // 3b. Receiver sends chancount=8 with UINT16_MAX (65535) / all-zero channels
        assert.strictEqual(svc.ingestTelemetryPacket({
            ...fixtures.flySkyRcNoRssiSimonKPwm,
            rcChannels: [65535, 65535, 0, 0, 65535, 65535, 0, 0],
            rcInputValid: undefined,
            rcInputLost: undefined
        }), true);
        ({ snap } = render());
        rc = snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rc.status, 'RC Input Lost', 'All-zero / UINT16_MAX RC channels must report RC Input Lost');

        // 4. Stale RC telemetry (>5000ms while Pixhawk heartbeat remains fresh)
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcNoRssiSimonKPwm }), true);
        env.advanceClock(6200);
        // Send fresh heartbeat without RC fields
        assert.strictEqual(svc.ingestTelemetryPacket({
            timestampMs: 65000,
            armed: false,
            flightMode: 'ALT_HOLD',
            wifiRssiDbm: -37
        }), true);
        ({ snap, html } = render());
        rc = snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rc.status, 'Stale Data');
        rcHtml = getCardHtml(html, 'FlySky FS-i6S Transmitter');
        assert.ok(rcHtml.includes('Stale Data'));
        assert.ok(rcHtml.includes('bg-[#FFFBEB]'), 'Stale RC data must render amber badge');

        // 5a. Disconnected telemetry bridge
        svc.deviceWsOpen = false;
        ({ snap, html, summaryHtml } = render());
        rc = snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rc.status, 'Disconnected');
        rcHtml = getCardHtml(html, 'FlySky FS-i6S Transmitter');
        assert.ok(rcHtml.includes('No connection detected.'));
        assert.ok(summaryHtml.includes('>0<') && summaryHtml.includes('>11<'), 'Disconnected bridge must show 0 Connected and 11 Disconnected (1 Unknown camera)');

        // 5b. Connected bridge with missing RC fields (never reported)
        const envMissing = createDashboardSandbox();
        assert.strictEqual(envMissing.svc.ingestTelemetryPacket({ ...fixtures.observedBenchPoorGpsInvalidBatt }), true);
        const resMissing = envMissing.render();
        const rcMissing = resMissing.snap.hardwareComponents.find((c) => c.id === 'rc');
        assert.strictEqual(rcMissing.status, 'Unavailable');
        assert.ok(!JSON.stringify(rcMissing).includes('-39'), 'Wi-Fi RSSI -39 must never appear on missing RC card');
    }

    // -------------------------------------------------------------------------
    // PART B: ESC & Motors (M1-M4 / SimonK 30A) Scenarios (1..5)
    // -------------------------------------------------------------------------
    {
        const env = createDashboardSandbox();
        const { svc, render } = env;

        // 1. Valid fresh SERVO_OUTPUT_RAW (M1-M4) + missing ESC_TELEMETRY_1_TO_4 (rpm: null)
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcNoRssiSimonKPwm }), true);
        let { snap, html } = render();
        let esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'PWM Output Detected');
        assert.strictEqual(esc.motorPwmStatus, 'Motor PWM Output Detected');
        assert.strictEqual(esc.escRpmStatus, 'ESC RPM Telemetry Unavailable');
        assert.strictEqual(snap.rpm, null, 'Must never fabricate RPM from PWM outputs');
        assert.deepStrictEqual(Array.from(snap.motorOutputsUs), [1000, 1000, 1000, 1000]);
        let escHtml = getCardHtml(html, 'ESC & Motors (M1–M4)');
        assert.ok(escHtml.includes('PWM Output Detected'));
        assert.ok(escHtml.includes('Controls motor speed signals (RPM feedback not reported).'));
        assert.ok(escHtml.includes('Pixhawk motor output signals detected. RPM feedback is not supported or not received from the current ESC configuration.'));
        assert.ok(escHtml.includes('1000/1000/1000/1000 µs'));
        assert.ok(escHtml.includes('bg-[#EFF6FF]'), 'PWM Output Detected should use distinct info badge, not Connected green or Unavailable gray');

        // 2. Valid SERVO_OUTPUT_RAW + valid ESC_TELEMETRY_1_TO_4 RPM
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcWithRssiAndEscRpm }), true);
        ({ snap, html } = render());
        esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'Connected');
        assert.strictEqual(esc.motorPwmStatus, 'Motor PWM Output Detected');
        assert.strictEqual(esc.escRpmStatus, 'ESC RPM Telemetry Available');
        escHtml = getCardHtml(html, 'ESC & Motors (M1–M4)');
        assert.ok(escHtml.includes('4,208 RPM') || escHtml.includes('4208 RPM'));

        // 3. No SERVO_OUTPUT_RAW and no ESC_TELEMETRY
        assert.strictEqual(svc.ingestTelemetryPacket({
            ...fixtures.observedBenchPoorGpsInvalidBatt,
            servoOutputsUs: null,
            rpm: null
        }), true);
        ({ snap } = render());
        esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'Unavailable');
        assert.strictEqual(esc.motorPwmStatus, 'Motor PWM Output Unavailable');
        assert.strictEqual(esc.escRpmStatus, 'ESC RPM Telemetry Unavailable');

        // 4a. Invalid / all-zero SERVO_OUTPUT_RAW must NOT falsely show PWM Output Detected
        assert.strictEqual(svc.ingestTelemetryPacket({
            ...fixtures.flySkyRcNoRssiSimonKPwm,
            servoOutputsUs: [0, 0, 0, 0, 1500, 1500, 1500, 1500],
            motorOutputsValid: undefined,
            rpm: null
        }), true);
        ({ snap } = render());
        esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'Unavailable', 'Zeroed M1-M4 PWM must not trigger false positive PWM Output Detected');

        // 4b. Out-of-range corrupted SERVO_OUTPUT_RAW rejected -> Unavailable
        assert.strictEqual(svc.ingestTelemetryPacket({
            ...fixtures.flySkyRcNoRssiSimonKPwm,
            servoOutputsUs: [4500, 4500, 4500, 4500, 1500, 1500, 1500, 1500],
            motorOutputsValid: undefined,
            rpm: null
        }), true);
        ({ snap } = render());
        esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'Unavailable', 'Out-of-range PWM must not trigger false positive');

        // 4c. Stale SERVO_OUTPUT_RAW (>5000ms while telemetry stream continues)
        assert.strictEqual(svc.ingestTelemetryPacket({ ...fixtures.flySkyRcNoRssiSimonKPwm }), true);
        env.advanceClock(6200);
        assert.strictEqual(svc.ingestTelemetryPacket({
            timestampMs: 75000,
            armed: false,
            flightMode: 'ALT_HOLD',
            wifiRssiDbm: -37
        }), true);
        ({ snap, html } = render());
        esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'Stale Data');
        escHtml = getCardHtml(html, 'ESC & Motors (M1–M4)');
        assert.ok(escHtml.includes('Stale Data'));
        assert.ok(escHtml.includes('bg-[#FFFBEB]'));

        // 5. Disconnected
        svc.deviceWsOpen = false;
        ({ snap } = render());
        esc = snap.hardwareComponents.find((c) => c.id === 'esc');
        assert.strictEqual(esc.status, 'Disconnected');
    }

    // -------------------------------------------------------------------------
    // PART C: Backend Snapshot Path (_applyBackendSnapshot) + Hindi i18n Check
    // -------------------------------------------------------------------------
    {
        const { validateAndNormalizeTelemetry } = require(path.join(ROOT, 'backend/src/utils/telemetry-validator'));
        const { createTelemetryService } = require(path.join(ROOT, 'backend/src/services/telemetry.service'));
        const { loadConfig } = require(path.join(ROOT, 'backend/src/config/environment'));
        const EventEmitter = require('events');

        async function verifyBackendToDashboardFlow() {
            const cfg = loadConfig({ defaultDeviceId: 'MEDICOPTER-01' });
            const telemetrySvc = createTelemetryService({
                config: cfg,
                dbManager: { getStatus: () => ({ connected: false }) },
                alertService: null,
                flightService: null,
                emitter: new EventEmitter()
            });
            await telemetrySvc.markDeviceConnected('MEDICOPTER-01');
            const ingRes = await telemetrySvc.ingestPacket('MEDICOPTER-01', fixtures.flySkyRcNoRssiSimonKPwm);
            assert.strictEqual(ingRes.ok, true);

            const env = createDashboardSandbox();
            env.svc.backendConnected = true;
            env.svc.applyBackendSnapshot(ingRes.snapshot, false);
            env.sandbox.window.MedicopterI18n.setLanguage('hi', { persist: false });
            const { snap, html, summaryHtml } = env.render();

            const rc = snap.hardwareComponents.find((c) => c.id === 'rc');
            const esc = snap.hardwareComponents.find((c) => c.id === 'esc');
            assert.strictEqual(rc.status, 'RC Input Detected');
            assert.strictEqual(rc.rssiStatus, 'RSSI Unavailable');
            assert.strictEqual(esc.status, 'PWM Output Detected');
            assert.strictEqual(esc.motorPwmStatus, 'Motor PWM Output Detected');
            assert.strictEqual(esc.escRpmStatus, 'ESC RPM Telemetry Unavailable');

            assert.ok(html.includes('A. उड़ान और नेविगेशन') && html.includes('E. रिमोट कंट्रोल'), 'Hindi section headers A..E must render');
            assert.ok(summaryHtml.includes('कुल घटक') && summaryHtml.includes('कनेक्टेड'), 'Hindi summary strip must translate');

            const rcHi = getCardHtml(html, 'FlySky FS-i6S ट्रांसमीटर');
            const escHi = getCardHtml(html, 'ESC और मोटर्स (M1–M4)');
            assert.ok(rcHi.includes('RC इनपुट सक्रिय'), 'Hindi UI must translate RC Input Detected');
            assert.ok(rcHi.includes('पायलट रिमोट से नियंत्रण सिग्नल प्राप्त हो रहे हैं।'), 'Hindi UI must translate student-friendly RC description');
            assert.ok(rcHi.includes('RSSI अनुपलब्ध'), 'Hindi UI must translate RSSI unavailable in details');
            assert.ok(escHi.includes('PWM आउटपुट सक्रिय'), 'Hindi UI must translate PWM Output Detected');
            assert.ok(escHi.includes('मोटर PWM') && escHi.includes('ESC RPM'), 'Hindi UI must translate ESC sub-availability');
        }

        // Verify validateAndNormalizeTelemetry sanity directly too
        const vNorm = validateAndNormalizeTelemetry(fixtures.flySkyRcNoRssiSimonKPwm, 'MEDICOPTER-01');
        assert.strictEqual(vNorm.ok, true);
        assert.strictEqual(vNorm.normalized.rcInputValid, true);
        assert.strictEqual(vNorm.normalized.motorOutputsValid, true);
        assert.strictEqual(vNorm.normalized.rpm, null);

        verifyBackendToDashboardFlow()
            .then(() => {
                console.log('[ALL HARDWARE STATUS VERIFICATION TESTS PASSED]');
            })
            .catch((err) => {
                console.error(err);
                process.exitCode = 1;
            });
    }
})();
