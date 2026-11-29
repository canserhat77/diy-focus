#pragma once
#include <stdint.h>
// Keep in sync with web/js/protocol.js. All integers little-endian.
#define UUID_SERVICE "7d1e0001-5c3a-4b8e-9f21-6a0c4d5e1b70"
#define UUID_DATA    "7d1e0002-5c3a-4b8e-9f21-6a0c4d5e1b70"  // notify
#define UUID_CONTROL "7d1e0003-5c3a-4b8e-9f21-6a0c4d5e1b70"  // write
#define UUID_STATUS  "7d1e0004-5c3a-4b8e-9f21-6a0c4d5e1b70"  // read + notify

constexpr uint8_t SAMPLES_PER_PACKET = 2;
// Data: u32 index of first sample (25 Hz), u8 flags, u8 count, then per sample u24 red, u24 ir.
// 18 bytes, so it fits the default BLE MTU.
constexpr uint8_t FLAG_CONTACT = 1, FLAG_SATURATED = 2, FLAG_CALIBRATING = 4, FLAG_BUTTON = 8;

// Control: u8 command.
constexpr uint8_t CMD_STOP = 0, CMD_START = 1, CMD_CALIBRATE = 2;

// Status: u8 version, u8 sensorOk, u8 running, u8 redPA, u8 irPA, u16 batteryMv (0 = unknown).
constexpr uint8_t PROTOCOL_VERSION = 1;
