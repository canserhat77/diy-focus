#pragma once
// Olimex ESP32-C3-DevKit-Lipo rev C pins, from Olimex's schematic.
constexpr int PIN_SDA = 7;
constexpr int PIN_SCL = 3;
constexpr int PIN_LED = 8;
constexpr int PIN_BUTTON = 9;   // also the boot strap pin: don't hold it during power-up
constexpr int PIN_BATTERY = 5;
constexpr bool LED_ACTIVE_HIGH = false;  // LED1 is wired 3.3V -> LED -> GPIO8, so LOW = on

// Set true only after closing solder jumpers BAT_PWR_E1 and BAT_SENS_E1.
constexpr bool BATTERY_SENSE = false;

constexpr char DEVICE_NAME[] = "DIY-Focus";
