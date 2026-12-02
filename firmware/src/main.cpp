#include <Arduino.h>
#include <NimBLEDevice.h>
#include <Wire.h>
#include <atomic>
#include <esp_system.h>
#include "config.h"
#include "max30101.h"
#include "protocol.h"

static Max30101 sensor;
static NimBLECharacteristic *dataChar, *statusChar;

// BLE callbacks run in another task: they only set these, loop() does the work.
static std::atomic<bool> connected{false};
static std::atomic<int> pending{-1};
// A reloaded or closed page can leave the link open (the computer keeps it), so the board would
// never advertise again. The app writes at least every few seconds; silence ends the link.
constexpr uint32_t SILENCE_MS = 15000;
static std::atomic<uint32_t> lastWrite{0};
static std::atomic<uint16_t> connHandle{0};
static std::atomic<bool> calRequest{false};
static std::atomic<int> perPacket{SAMPLES_MIN};
// Diagnostics, reported in the status: why the board last started, and why the last link ended.
static uint8_t resetReason = 0;
static std::atomic<uint16_t> lastDisconnect{0};
static uint16_t sendFails = 0;

static bool sensorOk = false, running = false;
static uint8_t redPA = 0x10, irPA = 0x10;
static uint32_t sampleIndex = 0;

// Automatic LED gain. Runs only on request and is then frozen: changing gain
// during a session would look like a blood-flow change.
static bool calibrating = false;
static int calIter, calSkip, calCount;
static uint64_t calRed, calIr;
constexpr uint32_t CAL_TARGET = 150000, CONTACT_MIN = 40000, SATURATED = 255000;
constexpr int PA_MIN = 2, PA_MAX = 0x7F;  // max about 25 mA

static uint8_t packet[6 + 6 * SAMPLES_MAX];
static int packed = 0, packCap = SAMPLES_MIN;

static uint16_t batteryMv() {
  return BATTERY_SENSE ? analogReadMilliVolts(PIN_BATTERY) * 2 : 0;  // 470k/470k divider
}

static void sendStatus() {
  const uint16_t mv = batteryMv();
  const uint16_t ld = lastDisconnect;
  const uint32_t up = millis() / 1000;
  uint8_t s[16] = {PROTOCOL_VERSION, sensorOk, running, redPA, irPA, (uint8_t)mv, (uint8_t)(mv >> 8),
                   resetReason, (uint8_t)ld, (uint8_t)(ld >> 8), (uint8_t)sendFails, (uint8_t)(sendFails >> 8),
                   (uint8_t)up, (uint8_t)(up >> 8), (uint8_t)(up >> 16), (uint8_t)(up >> 24)};
  statusChar->setValue(s, sizeof s);
  if (connected) statusChar->notify();
}

static void beginSensor() {
  sensorOk = sensor.begin();
  Serial.println(sensorOk ? "MAX30101 found" : "MAX30101 not found: check SDA=7 SCL=3 3V3 GND");
}

static void stopSensor() {
  if (sensorOk) sensor.stop();
  running = calibrating = false;
  packed = 0;
}

static void startSensor() {
  if (!sensorOk) beginSensor();
  if (!sensorOk) return;
  running = sensor.setCurrent(redPA, irPA) && sensor.start();
  sensorOk = running;
  packed = 0;
}

constexpr int CAL_N = 10;  // 0.2 s of samples per step
static void calReset() { calSkip = 12; calCount = 0; calRed = calIr = 0; }

static void startCalibration() {
  if (!running) return;
  redPA = irPA = 0x10;
  sensor.setCurrent(redPA, irPA);
  calibrating = true;
  calIter = 0;
  calReset();
}

static uint8_t scalePA(uint8_t pa, uint32_t value) {
  const long next = lroundf(pa * (float)CAL_TARGET / max<uint32_t>(value, 500));
  return constrain(next, PA_MIN, PA_MAX);
}

static void calibrateStep(const Sample& s) {
  if (calSkip > 0) { calSkip--; return; }
  calRed += s.red;
  calIr += s.ir;
  if (++calCount < CAL_N) return;
  const uint8_t r = scalePA(redPA, calRed / CAL_N), i = scalePA(irPA, calIr / CAL_N);
  const bool done = (abs(r - redPA) <= max(1, redPA / 12) && abs(i - irPA) <= max(1, irPA / 12)) || ++calIter >= 8;
  if (done) {
    calibrating = false;
    Serial.printf("Calibrated: red %u, ir %u\n", redPA, irPA);
    sendStatus();
    return;
  }
  redPA = r;
  irPA = i;
  sensor.setCurrent(redPA, irPA);
  calReset();
}

static void handleSample(const Sample& s) {
  if (packed == 0) {
    packCap = perPacket;
    for (int k = 0; k < 4; k++) packet[k] = sampleIndex >> (8 * k);
    packet[4] = FLAG_CONTACT;  // cleared below unless every sample has contact
  }
  if (s.red < CONTACT_MIN || s.ir < CONTACT_MIN) packet[4] &= ~FLAG_CONTACT;
  if (s.red > SATURATED || s.ir > SATURATED) packet[4] |= FLAG_SATURATED;
  if (digitalRead(PIN_BUTTON) == LOW) packet[4] |= FLAG_BUTTON;
  if (calibrating) {
    packet[4] |= FLAG_CALIBRATING;
    calibrateStep(s);
  }
  uint8_t* p = packet + 6 + 6 * packed;
  for (int k = 0; k < 3; k++) {
    p[k] = s.red >> (8 * k);
    p[3 + k] = s.ir >> (8 * k);
  }
  sampleIndex++;
  if (++packed == packCap) {
    packet[5] = packed;
    dataChar->setValue(packet, 6 + 6 * packed);
    if (!dataChar->notify() && sendFails < 65535) sendFails++;
    packed = 0;
  }
}

class ServerCallbacks : public NimBLEServerCallbacks {
  void onConnect(NimBLEServer*, NimBLEConnInfo& info) override {
    connected = true;
    connHandle = info.getConnHandle();
    lastWrite = millis();
    Serial.printf("Connected: interval %.2f ms, latency %u, timeout %u ms, mtu %u\n", info.getConnInterval() * 1.25,
                  info.getConnLatency(), info.getConnTimeout() * 10, info.getMTU());
    // Don't request other connection parameters: Linux left the request unanswered and the link
    // dropped 40 s later (LL response timeout). 8 samples per packet suit the default interval.
  }
  void onConnParamsUpdate(NimBLEConnInfo& info) override {
    Serial.printf("Params: interval %.2f ms, latency %u, timeout %u ms\n", info.getConnInterval() * 1.25,
                  info.getConnLatency(), info.getConnTimeout() * 10);
  }
  void onMTUChange(uint16_t mtu, NimBLEConnInfo&) override {
    Serial.printf("MTU %u\n", mtu);
    perPacket = constrain((mtu - 3 - 6) / 6, (int)SAMPLES_MIN, (int)SAMPLES_MAX);
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo&, int reason) override {
    lastDisconnect = reason;
    Serial.printf("Disconnected: reason 0x%x\n", reason);
    connected = false;
    perPacket = SAMPLES_MIN;
    calRequest = false;
    pending = CMD_STOP;
    NimBLEDevice::startAdvertising();
  }
};

class ControlCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* c, NimBLEConnInfo&) override {
    const NimBLEAttValue v = c->getValue();
    if (v.size() < 1) return;
    lastWrite = millis();  // any command, including CMD_PING, counts
    if (v[0] == CMD_CALIBRATE) calRequest = true;
    else if (v[0] == CMD_START || v[0] == CMD_STOP) pending = v[0];
  }
};

void setup() {
  Serial.begin(115200);
  Serial.setTxTimeoutMs(0);  // never block when no USB host is listening
  resetReason = esp_reset_reason();
  Serial.printf("Reset reason %u\n", resetReason);
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  Wire.begin(PIN_SDA, PIN_SCL, 400000);
  Wire.setTimeOut(20);
  beginSensor();

  NimBLEDevice::init(DEVICE_NAME);
  NimBLEDevice::setMTU(6 + 6 * SAMPLES_MAX + 3);
  NimBLEServer* server = NimBLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());
  NimBLEService* svc = server->createService(UUID_SERVICE);
  dataChar = svc->createCharacteristic(UUID_DATA, NIMBLE_PROPERTY::NOTIFY);
  statusChar = svc->createCharacteristic(UUID_STATUS, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::NOTIFY);
  NimBLECharacteristic* ctl = svc->createCharacteristic(UUID_CONTROL, NIMBLE_PROPERTY::WRITE);
  ctl->setCallbacks(new ControlCallbacks());
  sendStatus();
  server->start();
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(true);  // a 128-bit UUID and the name don't fit in one packet
  adv->addServiceUUID(UUID_SERVICE);
  adv->setName(DEVICE_NAME);
  adv->start();
}

void loop() {
  static uint32_t lastRead = 0, lastStatus = 0;
  const uint32_t now = millis();

  if (connected && now - lastWrite > SILENCE_MS) {
    Serial.println("App silent, disconnecting");
    lastWrite = now;  // don't repeat while the link closes
    NimBLEDevice::getServer()->disconnect(connHandle);
  }
  const int cmd = pending.exchange(-1);
  if (cmd == CMD_STOP) stopSensor();
  else if (cmd == CMD_START && connected) startSensor();
  if (calRequest.exchange(false)) startCalibration();
  if (cmd >= 0) sendStatus();

  if (running && now - lastRead >= 20) {
    lastRead = now;
    Sample buf[32];
    int lost;
    const int n = sensor.read(buf, 32, lost);
    if (n < 0) {
      stopSensor();
      sensorOk = false;
      Serial.println("I2C error, sensor stopped");
      sendStatus();
    } else {
      if (lost) packed = 0;
      sampleIndex += lost;  // the app sees the jump and treats it as a gap
      for (int i = 0; i < n; i++) handleSample(buf[i]);
    }
  }
  if (now - lastStatus >= 5000) {
    lastStatus = now;
    static uint32_t lastIndex = 0;
    if (running) Serial.printf("t=%lus samples/s %.1f per packet %d send fails %u heap %u\n", now / 1000,
                               (sampleIndex - lastIndex) / 5.0f, (int)perPacket, sendFails, ESP.getFreeHeap());
    lastIndex = sampleIndex;
    sendStatus();
  }
  // Solid while connected, short blink while advertising, fast blink on sensor fault.
  const bool on = !sensorOk ? (now / 120) % 2 : connected ? true : now % 2000 < 80;
  digitalWrite(PIN_LED, on == LED_ACTIVE_HIGH ? HIGH : LOW);
  delay(2);
}
