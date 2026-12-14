import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createFakeDb, fakeSupabase, type FakeDb } from '@/test/fakeSupabase';

const service = vi.hoisted(() => ({ client: null as ReturnType<typeof fakeSupabase> | null }));
const mail = vi.hoisted(() => ({
  sendBookingNotification: vi.fn(async () => false),
  sendInquiryAcknowledgement: vi.fn(async () => false),
  logBookingNotify: vi.fn(),
}));

vi.mock('@/lib/supabase/service', () => ({
  getServiceClient: vi.fn(() => service.client),
}));
vi.mock('@/lib/email/notify', () => ({
  sendBookingNotification: mail.sendBookingNotification,
  sendInquiryAcknowledgement: mail.sendInquiryAcknowledgement,
  logBookingNotify: mail.logBookingNotify,
}));

const { POST } = await import('./route');

let db: FakeDb;

function post(body: unknown) {
  return POST(
    new NextRequest('http://localhost/api/booking', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    })
  );
}

const valid = {
  name: 'QA Booker',
  email: 'qa.booker@example.com',
  message: 'Staging booking regression — do not contact.',
};

beforeEach(() => {
  db = createFakeDb({
    booking_inquiries: [],
    site_settings: [{ id: 1, booking_email: 'bookings@example.com' }],
  });
  service.client = fakeSupabase(db);
  mail.sendBookingNotification.mockClear().mockResolvedValue(false);
  mail.sendInquiryAcknowledgement.mockClear().mockResolvedValue(false);
  mail.logBookingNotify.mockClear();
});

describe('POST /api/booking', () => {
  it('rejects missing required fields', async () => {
    const res = await post({ name: 'Only name' });
    expect(res.status).toBe(400);
    expect(db.tables.booking_inquiries).toHaveLength(0);
  });

  it('rejects an invalid email', async () => {
    const res = await post({ ...valid, email: 'not-an-email' });
    expect(res.status).toBe(400);
    expect(db.tables.booking_inquiries).toHaveLength(0);
  });

  it('honeypot website submissions pretend success and write nothing', async () => {
    const res = await post({ ...valid, website: 'https://spam.example' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(db.tables.booking_inquiries).toHaveLength(0);
    expect(mail.sendBookingNotification).not.toHaveBeenCalled();
    expect(mail.sendInquiryAcknowledgement).not.toHaveBeenCalled();
  });

  it('persists the inquiry and still returns success when email delivery fails', async () => {
    mail.sendBookingNotification.mockResolvedValue(false);
    mail.sendInquiryAcknowledgement.mockResolvedValue(false);

    const res = await post({
      ...valid,
      company: 'Tour Co',
      eventType: 'Festival',
      city: 'Lisbon',
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(db.tables.booking_inquiries).toHaveLength(1);
    expect(db.tables.booking_inquiries[0]).toMatchObject({
      name: 'QA Booker',
      email: 'qa.booker@example.com',
      organization: 'Tour Co',
      event_type: 'Festival',
      city: 'Lisbon',
    });
    expect(mail.sendBookingNotification).toHaveBeenCalledOnce();
    const notifyArgs = mail.sendBookingNotification.mock.calls[0] as unknown[];
    expect(notifyArgs[0]).toBe('bookings@example.com');
    expect(notifyArgs[1]).toMatchObject({
      name: 'QA Booker',
      inquiry_id: expect.any(String),
      admin_url: expect.stringMatching(/\/admin\/booking-inquiries\?status=new#inquiry-/),
    });
    expect(mail.sendInquiryAcknowledgement).toHaveBeenCalledOnce();
  });

  it('logs skipped_no_recipient when booking_email is unset, without failing the save', async () => {
    db.tables.site_settings = [{ id: 1, booking_email: null }];
    const res = await post(valid);
    expect(res.status).toBe(200);
    expect(db.tables.booking_inquiries).toHaveLength(1);
    expect(mail.sendBookingNotification).not.toHaveBeenCalled();
    expect(mail.logBookingNotify).toHaveBeenCalledWith({
      kind: 'owner_alert',
      outcome: 'skipped_no_recipient',
    });
    expect(mail.sendInquiryAcknowledgement).toHaveBeenCalledOnce();
  });

  it('rate-limits the same email after three inquiries in an hour', async () => {
    const now = new Date().toISOString();
    db.tables.booking_inquiries = [
      { id: '1', email: 'qa.booker@example.com', created_at: now },
      { id: '2', email: 'qa.booker@example.com', created_at: now },
      { id: '3', email: 'qa.booker@example.com', created_at: now },
    ];
    const res = await post(valid);
    expect(res.status).toBe(429);
    expect(db.tables.booking_inquiries).toHaveLength(3);
    expect(mail.sendBookingNotification).not.toHaveBeenCalled();
  });
});
