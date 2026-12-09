/** Fixed-window rate limiter kept in memory. Fine for one server process. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private timer: NodeJS.Timeout;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {
    this.timer = setInterval(() => this.sweep(), Math.max(windowMs, 30_000));
    this.timer.unref();
  }

  /** Records one hit. Returns false when the key is over its limit. */
  take(key: string): boolean {
    const now = Date.now();
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return true;
    }
    if (entry.count >= this.limit) return false;
    entry.count++;
    return true;
  }

  private sweep() {
    const now = Date.now();
    for (const [key, entry] of this.hits) if (entry.resetAt <= now) this.hits.delete(key);
  }

  dispose() {
    clearInterval(this.timer);
  }
}

/** Counts only failures (e.g. wrong codes), so the real owner isn't locked out by using the app a lot. */
export class FailureLimiter {
  private fails = new Map<string, { count: number; resetAt: number }>();
  private timer: NodeJS.Timeout;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.fails) if (entry.resetAt <= now) this.fails.delete(key);
    }, Math.max(windowMs, 30_000));
    this.timer.unref();
  }

  blocked(key: string): boolean {
    const entry = this.fails.get(key);
    if (!entry) return false;
    if (entry.resetAt <= Date.now()) {
      this.fails.delete(key);
      return false;
    }
    return entry.count >= this.limit;
  }

  /** Forgets earlier failures (after a successful sign-in). */
  reset(key: string) {
    this.fails.delete(key);
  }

  /**
   * Takes back one failure. Attempts are counted before they are checked (so a burst of parallel guesses
   * cannot slip past the limit), and a correct answer gives its own attempt back.
   */
  forgive(key: string) {
    const entry = this.fails.get(key);
    if (!entry) return;
    if (entry.count <= 1) this.fails.delete(key);
    else entry.count--;
  }

  fail(key: string) {
    const now = Date.now();
    const entry = this.fails.get(key);
    if (!entry || entry.resetAt <= now) this.fails.set(key, { count: 1, resetAt: now + this.windowMs });
    else entry.count++;
  }
}
