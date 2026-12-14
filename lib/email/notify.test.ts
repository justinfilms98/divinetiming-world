import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { logBookingNotify } = await import('./notify');

describe('logBookingNotify', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('emits a privacy-safe JSON line with no addresses or message content', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    logBookingNotify({ kind: 'owner_alert', outcome: 'provider_error', httpStatus: 429 });
    expect(spy).toHaveBeenCalledOnce();
    const line = String(spy.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toEqual({
      event: 'booking_notify',
      kind: 'owner_alert',
      outcome: 'provider_error',
      ok: false,
      httpStatus: 429,
    });
    expect(line).not.toMatch(/@|resend|api[_-]?key|Bearer|message|inquiry/i);
  });
});
