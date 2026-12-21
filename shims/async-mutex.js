/**
 * Small React-Native-safe subset of async-mutex used by GramJS.
 * GramJS TelegramBaseClient constructs `new Semaphore(1)` during client
 * initialization. Some Metro CommonJS interop builds expose the package's
 * named Semaphore export as undefined, causing an immediate TypeError before
 * Telegram can request an OTP. Keep the API shape expected by GramJS.
 */
class Semaphore {
  constructor(value = 1) {
    if (!Number.isInteger(value) || value < 0) {
      throw new TypeError('Semaphore initial value must be a non-negative integer');
    }
    this._value = value;
    this._maxValue = value;
    this._queue = [];
    this._unlockWaiters = [];
  }

  acquire(weight = 1) {
    if (!Number.isInteger(weight) || weight <= 0 || weight > this._maxValue) {
      return Promise.reject(new Error('Semaphore weight must be a positive integer not exceeding its capacity'));
    }
    if (this._queue.length === 0 && this._value >= weight) {
      const previous = this._value;
      this._value -= weight;
      return Promise.resolve([previous, this._releaseOnce(weight)]);
    }
    return new Promise((resolve, reject) => {
      this._queue.push({ weight, resolve, reject });
      this._dispatch();
    });
  }

  _releaseOnce(weight) {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.release(weight);
    };
  }

  release(weight = 1) {
    if (!Number.isInteger(weight) || weight <= 0) {
      throw new TypeError('Semaphore release weight must be a positive integer');
    }
    this._value = Math.min(this._maxValue, this._value + weight);
    this._dispatch();
    this._notifyUnlockWaiters();
  }

  _notifyUnlockWaiters() {
    if (this._queue.length !== 0) return;
    const ready = [];
    const waiting = [];
    for (const waiter of this._unlockWaiters) {
      if (this._value >= waiter.weight) ready.push(waiter);
      else waiting.push(waiter);
    }
    this._unlockWaiters = waiting;
    for (const waiter of ready) waiter.resolve();
  }

  _dispatch() {
    while (this._queue.length && this._value >= this._queue[0].weight) {
      const waiter = this._queue.shift();
      const previous = this._value;
      this._value -= waiter.weight;
      waiter.resolve([previous, this._releaseOnce(waiter.weight)]);
    }
    this._notifyUnlockWaiters();
  }

  async runExclusive(callback, weight = 1) {
    const [, release] = await this.acquire(weight);
    try {
      return await callback();
    } finally {
      release();
    }
  }

  isLocked() {
    return this._value <= 0;
  }

  getValue() {
    return this._value;
  }

  setValue(value) {
    if (!Number.isInteger(value) || value < 0) {
      throw new TypeError('Semaphore value must be a non-negative integer');
    }
    this._maxValue = value;
    this._value = value;
    this._dispatch();
    this._notifyUnlockWaiters();
  }

  waitForUnlock(weight = 1) {
    if (!Number.isInteger(weight) || weight <= 0 || weight > this._maxValue) {
      return Promise.reject(new Error('Semaphore weight must be a positive integer not exceeding its capacity'));
    }
    if (this._value >= weight && this._queue.length === 0) return Promise.resolve();
    return new Promise(resolve => {
      this._unlockWaiters.push({ weight, resolve });
    });
  }
}

const Mutex = class Mutex extends Semaphore {
  constructor() { super(1); }
  async acquire() {
    const [, release] = await super.acquire(1);
    return release;
  }
  async runExclusive(callback) { return super.runExclusive(callback, 1); }
};

module.exports = { Semaphore, Mutex };
