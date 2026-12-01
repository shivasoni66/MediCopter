#ifndef CONFIG_H
#define CONFIG_H

// ============================================================================
// MEDICOPTER ESP32 DevKit V1 Wireless Telemetry Bridge Configuration
// ============================================================================

// USB Serial Debug Console
#define USB_DEBUG_BAUD          115200

// Pixhawk 2.4.8 TELEM2 <-> ESP32 UART2 Wiring
// Pixhawk TX -> ESP32 GPIO16 (RX2)
// Pixhawk RX -> ESP32 GPIO17 (TX2)
// Pixhawk GND -> ESP32 GND
#define PIXHAWK_UART_BAUD       57600
#define PIXHAWK_RX_PIN          16
#define PIXHAWK_TX_PIN          17

// WebSocket Server Configuration
// Frontend connects to: ws://<ESP32_IP>:8765/
#define WS_SERVER_PORT          8765

// Telemetry Broadcast & Timing (milliseconds)
#define TELEMETRY_INTERVAL_MS   500     // 2 Hz broadcast rate
#define STALE_MAVLINK_MS        3500    // Mark MAVLink stale if no valid packet in 3.5s
#define SERIAL_DIAG_INTERVAL_MS 5000    // USB serial diagnostic summary every 5s

// Wi-Fi Non-Blocking Reconnection Backoff
#define WIFI_RETRY_BASE_MS      1000    // Start retry at 1s
#define WIFI_RETRY_MAX_MS       30000   // Cap exponential backoff at 30s

// Hardware Watchdog Timeout (seconds)
#define WDT_TIMEOUT_SEC         10

// MAVLink Parser Limits
#define MAVLINK_COMM_CHANNEL    MAVLINK_COMM_0

#endif // CONFIG_H
