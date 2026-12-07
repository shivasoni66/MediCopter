#ifndef CONFIG_H
#define CONFIG_H

// ============================================================================
// MEDICOPTER ESP32 DevKit V1 Wireless Telemetry Bridge Configuration
// ============================================================================

// Transport Mode Selection
// - BRIDGE_MODE_CLOUD (1): Outbound TLS WebSocket client -> wss://<BACKEND_HOST>:443/device (Render production)
// - BRIDGE_MODE_LOCAL (2): Local WebSocket server on port 8765 (optional LAN dev mode)
#ifndef BRIDGE_MODE_CLOUD
#define BRIDGE_MODE_CLOUD       1
#endif
#ifndef BRIDGE_MODE_LOCAL
#define BRIDGE_MODE_LOCAL       2
#endif

#ifndef BRIDGE_MODE
#define BRIDGE_MODE             BRIDGE_MODE_CLOUD
#endif

// Optional confirmed LiPo cell count (e.g. 3 or 4). Set to 0 if unconfirmed (enforces >= 6.0V multi-cell floor).
#ifndef BATTERY_CELL_COUNT
#define BATTERY_CELL_COUNT      0
#endif

// Pixhawk 2.4.8 Motor Output Channel Mapping (MAVLink SERVO_OUTPUT_RAW)
// ArduCopter default quadcopter maps M1-M4 (SERVOn_FUNCTION = 33..36) to MAIN OUT 1-4 (port 0).
// AUX outputs (channels 9-16) arrive with port > 0 and must not overwrite motor PWM state.
#ifndef MOTOR_SERVO_PORT
#define MOTOR_SERVO_PORT        0
#endif
#ifndef MOTOR_CHANNEL_COUNT
#define MOTOR_CHANNEL_COUNT     4
#endif
#ifndef PWM_VALID_MIN_US
#define PWM_VALID_MIN_US        800
#endif
#ifndef PWM_VALID_MAX_US
#define PWM_VALID_MAX_US        2200
#endif

// FlySky FS-i6S RC Input Detection (MAVLink RC_CHANNELS)
#ifndef RC_MIN_ACTIVE_CHANNELS
#define RC_MIN_ACTIVE_CHANNELS  4
#endif
#ifndef RC_PWM_MIN_US
#define RC_PWM_MIN_US           800
#endif
#ifndef RC_PWM_MAX_US
#define RC_PWM_MAX_US           2200
#endif

// USB Serial Debug Console
#define USB_DEBUG_BAUD          115200

// Pixhawk 2.4.8 TELEM2 <-> ESP32 UART2 Wiring (DO NOT MODIFY)
// Pixhawk TX -> ESP32 GPIO16 (RX2)
// Pixhawk RX -> ESP32 GPIO17 (TX2)
// Pixhawk GND -> ESP32 GND
#define PIXHAWK_UART_BAUD       57600
#define PIXHAWK_RX_PIN          16
#define PIXHAWK_TX_PIN          17

// IR Medicine Payload Detection Sensor (Optional / Disabled Until Physically Wired)
// - Keeps GPIO16/GPIO17 (Pixhawk TELEM2 UART2) untouched.
// - Recommends GPIO33 (ADC1_CH5, non-strapping, safe while Wi-Fi STA is active)
//   and optional GPIO25 for hardware connector/3.3V presence sensing.
// - Never feed 5V directly into ESP32 GPIO; use 3.3V logic or a 10k/20k divider.
#define IR_MODE_DISABLED            0
#define IR_MODE_DIGITAL_WITH_SENSE  1
#define IR_MODE_ANALOG_WINDOW       2
#define IR_MODE_DIGITAL_EXPLICIT    3

#ifndef IR_SENSOR_ENABLED
#define IR_SENSOR_ENABLED           0
#endif
#ifndef IR_SENSOR_MODE
#define IR_SENSOR_MODE              IR_MODE_DIGITAL_WITH_SENSE
#endif
#ifndef IR_SENSOR_PIN
#define IR_SENSOR_PIN               33
#endif
#ifndef IR_SENSE_PIN
#define IR_SENSE_PIN                25
#endif
#ifndef IR_SENSE_ACTIVE_LOW
#define IR_SENSE_ACTIVE_LOW         0
#endif
#ifndef IR_ACTIVE_LOW
#define IR_ACTIVE_LOW               1
#endif
#ifndef IR_USE_INTERNAL_PULLUP
#define IR_USE_INTERNAL_PULLUP      0
#endif
#ifndef IR_DEBOUNCE_MS
#define IR_DEBOUNCE_MS              200
#endif
#ifndef IR_SAMPLE_INTERVAL_MS
#define IR_SAMPLE_INTERVAL_MS       50
#endif
#ifndef IR_KEEPALIVE_MS
#define IR_KEEPALIVE_MS             2000
#endif
#ifndef IR_ADC_VALID_MIN_MV
#define IR_ADC_VALID_MIN_MV         150
#endif
#ifndef IR_ADC_VALID_MAX_MV
#define IR_ADC_VALID_MAX_MV         3150
#endif
#ifndef IR_ADC_PRESENT_MV
#define IR_ADC_PRESENT_MV           1400
#endif
#ifndef IR_ADC_HYSTERESIS_MV
#define IR_ADC_HYSTERESIS_MV        120
#endif

// Local Development WebSocket Server Port (BRIDGE_MODE_LOCAL only)
#define WS_SERVER_PORT          8765

// Cloud Backend Fallbacks (override actual values in gitignored secrets.h)
#ifndef DEVICE_ID
#define DEVICE_ID               "MEDICOPTER-01"
#endif

#ifndef DEVICE_TOKEN
#define DEVICE_TOKEN            ""
#endif

#ifndef BACKEND_WS_HOST
#define BACKEND_WS_HOST         "YOUR_BACKEND.onrender.com"
#endif

#ifndef BACKEND_WS_PORT
#define BACKEND_WS_PORT         443
#endif

#ifndef BACKEND_WS_PATH
#define BACKEND_WS_PATH         "/device"
#endif

#ifndef BACKEND_USE_TLS
#define BACKEND_USE_TLS         1
#endif

// Telemetry Broadcast & Timing (milliseconds)
#define TELEMETRY_INTERVAL_MS   500     // 2 Hz broadcast rate
#define STALE_MAVLINK_MS        3500    // Mark MAVLink stale if no valid packet in 3.5s
#define SERIAL_DIAG_INTERVAL_MS 5000    // USB serial diagnostic summary every 5s

// Wi-Fi & Cloud WebSocket Non-Blocking Reconnection Backoff
#define WIFI_RETRY_BASE_MS      1000    // Start Wi-Fi retry at 1s
#define WIFI_RETRY_MAX_MS       30000   // Cap Wi-Fi backoff at 30s
#define WS_RETRY_BASE_MS        2000    // Start WSS reconnect at 2s
#define WS_RETRY_MAX_MS         30000   // Cap WSS backoff at 30s

// Hardware Watchdog Timeout (seconds)
#define WDT_TIMEOUT_SEC         15

// MAVLink Parser Channel
#define MAVLINK_COMM_CHANNEL    MAVLINK_COMM_0

enum IrMedicineStatus {
    IR_STATUS_UNKNOWN = 0,
    IR_STATUS_PRESENT = 1,
    IR_STATUS_ABSENT  = 2
};

#endif // CONFIG_H
