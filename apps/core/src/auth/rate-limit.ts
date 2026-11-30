// Limite de tentativas de login por IP + usuário, em memória (um processo só).
export class LoginRateLimiter {
  private readonly attempts = new Map<string, { count: number; firstAt: number }>()

  constructor(
    private readonly max = 5,
    private readonly windowMs = 15 * 60 * 1000,
  ) {}

  isBlocked(key: string, now = Date.now()): boolean {
    const entry = this.attempts.get(key)
    if (!entry) return false
    if (now - entry.firstAt > this.windowMs) {
      this.attempts.delete(key)
      return false
    }
    return entry.count >= this.max
  }

  fail(key: string, now = Date.now()) {
    // Chaves novas a cada tentativa (nome de usuário trocado) não crescem a memória para sempre.
    if (this.attempts.size > 5000) {
      for (const [k, e] of this.attempts) if (now - e.firstAt > this.windowMs) this.attempts.delete(k)
      if (this.attempts.size > 5000) this.attempts.clear()
    }
    const entry = this.attempts.get(key)
    if (!entry || now - entry.firstAt > this.windowMs) this.attempts.set(key, { count: 1, firstAt: now })
    else entry.count++
  }

  reset(key: string) {
    this.attempts.delete(key)
  }
}
