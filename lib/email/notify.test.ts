import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const {
  logBookingNotify,
  resolveDeliveryRecipient,
  sendBookingNotification,
  sendInquiryAcknowledgement,
} = await import('./notify');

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

describe('resolveDeliveryRecipient', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('passes through on non-staging branches and ignores override', () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'feat/resend-booking');
    vi.stubEnv('RESEND_DELIVERY_OVERRIDE', 'owner-test@example.com');
    expect(resolveDeliveryRecipient('visitor@example.com')).toEqual({
      to: 'visitor@example.com',
      redirected: false,
    });
  });

  it('blocks staging sends when override is missing', () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging/d2a');
    vi.stubEnv('RESEND_DELIVERY_OVERRIDE', '');
    expect(resolveDeliveryRecipient('visitor@example.com')).toBeNull();
  });

  it('redirects all staging recipients to the override inbox', () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging/d2a');
    vi.stubEnv('RESEND_DELIVERY_OVERRIDE', 'owner-test@example.com');
    expect(resolveDeliveryRecipient('visitor@example.com')).toEqual({
      to: 'owner-test@example.com',
      redirected: true,
    });
  });
});

describe('booking email templates', () => {
  beforeEach(() => {
    vi.stubEnv('RESEND_API_KEY', 're_test_key');
    vi.stubEnv('RESEND_FROM', 'Divine Timing <bookings@mail.divinetiming.world>');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'feat/resend-booking');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('owner alert includes admin deep link and reply-to without promising availability', async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await sendBookingNotification('owner@example.com', {
      name: 'Lex QA',
      email: 'visitor@example.com',
      message: 'Test message body',
      budget_range: 'Under $5,000',
      inquiry_id: 'inq-123',
      admin_url: 'https://divinetiming.world/admin/booking-inquiries?status=new#inquiry-inq-123',
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const body = JSON.parse(bodies[0]!);
    expect(body.subject).toMatch(/^New booking inquiry:/);
    expect(body.reply_to).toBe('visitor@example.com');
    expect(body.html).toContain('Open in admin');
    expect(body.html).toContain('#inquiry-inq-123');
    expect(body.html).toContain('Under $5,000');
    expect(body.html).not.toMatch(/confirmed|available|accepted/i);
  });

  it('visitor acknowledgement is branded and does not promise availability', async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await sendInquiryAcknowledgement('visitor@example.com', 'Lex QA');

    const body = JSON.parse(bodies[0]!);
    expect(body.subject).toContain('DIVINE:TIMING');
    expect(body.html).toContain('DIVINE:TIMING');
    expect(body.html).toMatch(/not a booking confirmation|not a promise of availability/i);
  });

  it('blocks staging delivery without RESEND_DELIVERY_OVERRIDE', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging/d2a');
    vi.stubEnv('RESEND_DELIVERY_OVERRIDE', '');
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const ok = await sendInquiryAcknowledgement('visitor@example.com', 'Lex QA');
    expect(ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    const line = String(spy.mock.calls[0]?.[0]);
    expect(JSON.parse(line).outcome).toBe('blocked_staging_no_override');
  });

  it('redirects staging delivery to the override inbox', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'staging/d2a');
    vi.stubEnv('RESEND_DELIVERY_OVERRIDE', 'owner-test@example.com');
    const bodies: string[] = [];
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      return new Response('{}', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    await sendInquiryAcknowledgement('visitor@example.com', 'Lex QA');
    const body = JSON.parse(bodies[0]!);
    expect(body.to).toEqual(['owner-test@example.com']);
    const line = String(spy.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      outcome: 'sent',
      redirected: true,
    });
    expect(line).not.toMatch(/owner-test@example\.com|visitor@example\.com/);
  });
});
