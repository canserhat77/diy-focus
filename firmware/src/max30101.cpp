#include "max30101.h"
#include <Wire.h>

namespace {
constexpr uint8_t ADDR = 0x57;
constexpr uint8_t R_WR = 0x04, R_OVF = 0x05, R_RD = 0x06, R_DATA = 0x07, R_FIFO = 0x08,
                  R_MODE = 0x09, R_SPO2 = 0x0A, R_RED = 0x0C, R_IR = 0x0D, R_PART = 0xFF;
}

bool Max30101::write(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

bool Max30101::readReg(uint8_t reg, uint8_t& value) {
  Wire.beginTransmission(ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(ADDR, (uint8_t)1) != 1) return false;
  value = Wire.read();
  return true;
}

bool Max30101::begin() {
  uint8_t id = 0, mode = 0x40;
  if (!readReg(R_PART, id) || id != 0x15) return false;
  if (!write(R_MODE, 0x40)) return false;  // reset; the bit clears itself
  const uint32_t t0 = millis();
  while (millis() - t0 < 100) {
    delay(2);
    if (readReg(R_MODE, mode) && !(mode & 0x40)) break;
  }
  if (mode & 0x40) return false;
  return write(R_FIFO, 0x30)     // average 2 -> 50 Hz, FIFO rollover on
      && write(R_SPO2, 0x67)     // 16384 nA range, 100 Hz, 411 us
      && setCurrent(0x10, 0x10)
      && stop();
}

bool Max30101::start() { return write(R_MODE, 0x03) && clearFifo(); }  // SpO2 mode: red + IR
bool Max30101::stop() { return write(R_MODE, 0x80); }                  // shutdown, LEDs off
bool Max30101::setCurrent(uint8_t red, uint8_t ir) { return write(R_RED, red) && write(R_IR, ir); }
bool Max30101::clearFifo() { return write(R_WR, 0) && write(R_OVF, 0) && write(R_RD, 0); }

int Max30101::read(Sample* out, int max, int& lost) {
  uint8_t wr, rd, ovf;
  lost = 0;
  if (!readReg(R_WR, wr) || !readReg(R_OVF, ovf) || !readReg(R_RD, rd)) return -1;
  int n = (wr - rd) & 31;
  if (ovf) { lost = ovf; n = 32; }
  if (n > max) n = max;
  for (int i = 0; i < n; i++) {
    Wire.beginTransmission(ADDR);
    Wire.write(R_DATA);
    if (Wire.endTransmission(false) != 0 || Wire.requestFrom(ADDR, (uint8_t)6) != 6) return -1;
    uint8_t b[6];
    for (auto& x : b) x = Wire.read();
    out[i].red = ((uint32_t)b[0] << 16 | b[1] << 8 | b[2]) & 0x3FFFF;
    out[i].ir = ((uint32_t)b[3] << 16 | b[4] << 8 | b[5]) & 0x3FFFF;
  }
  return n;
}
