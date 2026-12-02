# DIY Focus

A forehead optical sensor with a Bluetooth biofeedback web app.

## Parts

| Part | What it is |
|---|---|
| SparkFun SEN-16474 | MAX30101 red/infrared optical sensor board |
| Olimex ESP32-C3-DevKit-Lipo | Microcontroller with BLE and LiPo charger |
| SparkFun CAB-17261 | Qwiic to female jumper cable |

| Cable wire | ESP32 board pin |
|---|---|
| Red | 3.3V (never 5V) |
| Black | GND |
| Blue (SDA) | GPIO7 |
| Yellow (SCL) | GPIO3 |

Easiest place to plug in is the black UEXT box. Hold the board with USB-C on the left
and EXT1 along the top; looking down into the box:

| | Left column (USB side, notch) | Right column (antenna side) |
|---|---|---|
| Row 1 (EXT1 side) | **3.3V: red** | **GND: black** |
| Row 2 | empty | empty |
| Row 3 (middle) | **SCL GPIO3: yellow** | **SDA GPIO7: blue** |
| Row 4 | empty | empty |
| Row 5 | empty | empty |

Battery socket BAT1, same orientation: **+ is the lower pin** (next to the word BAT1),
**- is the upper pin** (EXT1 side). Plug makers differ, so check polarity first.

Pins are for hardware revision C and are set in `firmware/src/config.h`.
Check them against the labels printed on your board.

## Firmware

**Without installing tools:** in Chrome, open https://espressif.github.io/esptool-js/, connect
the board by USB, and flash `firmware/release/diy-focus-esp32c3.bin` at address `0x0`.
On Linux your user needs serial access: `sudo usermod -aG dialout $USER`, then reboot.

**From source:**

Install [PlatformIO](https://platformio.org/install/cli) (the VS Code extension is easiest), then:

    cd firmware
    pio run -t upload
    pio device monitor

If upload can't find the board, hold the user button while plugging in USB, then retry.
The monitor should print `MAX30101 found`. On boot it may print before the monitor
attaches; the LED tells you too: fast blink = sensor fault, short blink every 2 s =
waiting for Bluetooth, solid = connected.

## Web app

    cd web
    npm start        # then open http://localhost:8080
    npm test

Needs Chrome, Edge or Chromium (Firefox and Safari have no Web Bluetooth). On Linux,
enable `chrome://flags/#enable-experimental-web-platform-features` and restart.
Don't pair the device in system settings; connect from the page. Other devices, such as
an Android phone, need the `web` folder served over https.

Session: Connect, Calibrate (sets LED brightness), choose a mode, Start.

- **Focus:** one minute to settle, then one continuous focus period. The fireflies follow
  forehead blood flow. It's a game score: tests with this sensor showed no focus response.
- **Breathing:** one minute of normal breathing, then breathing guided by the ring (default
  6 breaths/min). Each heartbeat is timed, and the app reports the **heart swing**: how much
  your heart rate rises and falls with each breath, compared with normal breathing. Slow
  breathing normally makes it larger. It's not a focus measure.
- **Focus test (blocks):** a 2-5 minute warm-up, then rest and focus blocks of 10-30 s in
  random order of length. Slow drift is removed, and the result is compared with 999 other
  random schedules (randomization test, 5% error). 50 means "same as rest". No score is
  shown if there is no clear difference.
- **Control test:** the same schedule, but just sit still. It should find no difference.

Too much movement or lost contact gives **Unreliable** results, or pauses the session.

Press **Demo** to try it without hardware.

## What it measures

Red and infrared light give relative changes in oxygenated (HbO) and deoxygenated (HbR)
blood. The app smooths out the pulse and compares HbO - HbR between focus and rest blocks.
Heartbeats are timed at the steepest rise of each pulse. The firmware samples at 50 Hz for
this, and the app averages back to 25 Hz for blood flow. Older firmware (25 or 100 Hz) still works.

The MAX30101's light source and detector are only millimetres apart, so the light stays in
the skin. Reaching the cortex, as fNIRS devices do, takes roughly 25-30 mm between them.
So the score reflects skin blood flow, which follows breathing, stress, temperature and
posture more than focus. It is not brain activity, and this is not a medical device.
