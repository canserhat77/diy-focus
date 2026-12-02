#pragma once
#include <Arduino.h>

struct Sample { uint32_t red, ir; };

// Red + IR only, 50 samples/s (100 Hz averaged by 2), 18 bit. Polled: the Qwiic cable has no INT wire.
class Max30101 {
 public:
  bool begin();
  bool start();
  bool stop();
  bool setCurrent(uint8_t red, uint8_t ir);  // 0.2 mA per step
  bool clearFifo();
  // Returns samples read, or -1 on an I2C error. `lost` receives FIFO overflow count.
  int read(Sample* out, int max, int& lost);

 private:
  bool write(uint8_t reg, uint8_t value);
  bool readReg(uint8_t reg, uint8_t& value);
};
