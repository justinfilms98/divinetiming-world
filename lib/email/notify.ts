import 'server-only';

import { isStagingDeployBranch } from '@/lib/deploy/stagingGuard';

/**
 * Transactional email via the Resend REST API.
 *
 * Called over fetch rather than the SDK so the project gains no dependency.
 * Every function degrades to a no-op when RESEND_API_KEY is unset, matching
 * how checkout behaves without STRIPE_SECRET_KEY: a missing integration must
 * never turn a visitor's successful submission into an error.
 *
 * Staging safety: on staging/* branches, outbound mail only sends when
 * RESEND_DELIVERY_OVERRIDE is set, and every recipient is rewritten to that
 * address. Production ignores the override entirely.
 */

const RESEND_ENDPOINT = 'https://api.resend.com/emails';

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export type BookingNotifyKind = 'owner_alert' | 'visitor_ack';
export type BookingNotifyOutcome =
  | 'sent'
  | 'not_configured'
  | 'skipped_no_recipient'
  | 'blocked_staging_no_override'
  | 'provider_error'
  | 'network_error';

/**
 * Privacy-safe booking mail telemetry: no addresses, names, subjects, or bodies.
 * Safe to keep in Vercel/runtime logs.
 */
export function logBookingNotify(opts: {
  kind: BookingNotifyKind;
  outcome: BookingNotifyOutcome;
  httpStatus?: number;
  redirected?: boolean;
}): void {
  const payload: Record<string, unknown> = {
    event: 'booking_notify',
    kind: opts.kind,
    outcome: opts.outcome,
    ok: opts.outcome === 'sent',
  };
  if (opts.httpStatus != null) payload.httpStatus = opts.httpStatus;
  if (opts.redirected) payload.redirected = true;
  console.info(JSON.stringify(payload));
}

/**
 * Resolve the actual delivery address.
 * - Production / non-staging: original recipient; override ignored.
 * - Staging without RESEND_DELIVERY_OVERRIDE: block (null).
 * - Staging with override: force every send to the override inbox.
 */
export function resolveDeliveryRecipient(intendedTo: string): {
  to: string;
  redirected: boolean;
} | null {
  if (!isStagingDeployBranch()) {
    return { to: intendedTo, redirected: false };
  }
  const override = process.env.RESEND_DELIVERY_OVERRIDE?.trim();
  if (!override || !override.includes('@')) {
    return null;
  }
  return { to: override, redirected: true };
}

interface SendArgs {
  to: string;
  subject: string;
  html: string;
  replyTo?: string;
  kind: BookingNotifyKind;
}

async function send({ to, subject, html, replyTo, kind }: SendArgs): Promise<boolean> {
  if (!isEmailConfigured()) {
    logBookingNotify({ kind, outcome: 'not_configured' });
    return false;
  }

  const delivery = resolveDeliveryRecipient(to);
  if (!delivery) {
    logBookingNotify({ kind, outcome: 'blocked_staging_no_override' });
    return false;
  }

  try {
    const res = await fetch(RESEND_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM,
        to: [delivery.to],
        subject,
        html,
        ...(replyTo && { reply_to: replyTo }),
      }),
    });

    if (!res.ok) {
      // Status only — never log response bodies (may echo addresses or content).
      logBookingNotify({
        kind,
        outcome: 'provider_error',
        httpStatus: res.status,
        redirected: delivery.redirected,
      });
      await res.text().catch(() => '');
      return false;
    }
    logBookingNotify({
      kind,
      outcome: 'sent',
      httpStatus: res.status,
      redirected: delivery.redirected,
    });
    return true;
  } catch {
    logBookingNotify({ kind, outcome: 'network_error', redirected: delivery.redirected });
    return false;
  }
}

export interface BookingNotificationFields {
  name: string;
  email: string;
  organization?: string | null;
  phone?: string | null;
  event_name?: string | null;
  event_type?: string | null;
  event_date?: string | null;
  city?: string | null;
  country?: string | null;
  venue?: string | null;
  estimated_attendance?: number | null;
  budget_range?: string | null;
  how_heard?: string | null;
  message: string;
  /** Persisted inquiry id — used for the admin deep link only. */
  inquiry_id?: string | null;
  /** Absolute admin URL for this inquiry when known. */
  admin_url?: string | null;
}

const FIELD_LABELS: [keyof BookingNotificationFields, string][] = [
  ['organization', 'Company'],
  ['phone', 'Phone'],
  ['event_name', 'Event'],
  ['event_type', 'Event type'],
  ['event_date', 'Proposed date'],
  ['venue', 'Venue'],
  ['city', 'City'],
  ['country', 'Country'],
  ['estimated_attendance', 'Estimated attendance'],
  ['budget_range', 'Budget'],
  ['how_heard', 'Heard about us via'],
];

/**
 * Alerts the booking contact that an inquiry arrived. Returns false when email
 * is not configured or the send failed; callers should treat that as
 * non-fatal, since the inquiry is already persisted.
 */
export async function sendBookingNotification(
  to: string,
  inquiry: BookingNotificationFields
): Promise<boolean> {
  const rows = FIELD_LABELS.filter(([key]) => {
    const v = inquiry[key];
    return v !== null && v !== undefined && String(v).trim() !== '';
  })
    .map(
      ([key, label]) =>
        `<tr><td style="padding:6px 16px 6px 0;color:#5E5E5E;vertical-align:top;font-size:14px;">${label}</td><td style="padding:6px 0;color:#1C1C1C;font-size:14px;">${escapeHtml(String(inquiry[key]))}</td></tr>`
    )
    .join('');

  const subjectParts = [inquiry.event_name, inquiry.city].filter(Boolean).join(' · ');
  const subject = subjectParts
    ? `New booking inquiry: ${inquiry.name} — ${subjectParts}`
    : `New booking inquiry: ${inquiry.name}`;

  const adminUrl =
    typeof inquiry.admin_url === 'string' && inquiry.admin_url.startsWith('http')
      ? inquiry.admin_url
      : null;

  const html = `
    <div style="font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;margin:0 auto;padding:24px 16px;background:#F7F4EF;">
      <div style="background:#FFFFFF;border:1px solid #E8E1D6;border-radius:12px;padding:28px 24px;">
        <p style="font-size:11px;letter-spacing:0.18em;text-transform:uppercase;color:#C6A75E;margin:0 0 12px;">New booking inquiry</p>
        <h1 style="font-size:22px;line-height:1.25;margin:0 0 6px;color:#1C1C1C;">${escapeHtml(inquiry.name)}</h1>
        <p style="margin:0 0 20px;font-size:15px;">
          <a href="mailto:${escapeHtml(inquiry.email)}" style="color:#C6A75E;text-decoration:none;">${escapeHtml(inquiry.email)}</a>
        </p>
        ${rows ? `<table style="border-collapse:collapse;width:100%;margin:0 0 20px;">${rows}</table>` : ''}
        <div style="border-top:1px solid #E8E1D6;padding-top:16px;margin-bottom:24px;">
          <p style="font-size:12px;letter-spacing:0.12em;text-transform:uppercase;color:#5E5E5E;margin:0 0 8px;">Message</p>
          <p style="font-size:15px;line-height:1.55;color:#1C1C1C;white-space:pre-wrap;margin:0;">${escapeHtml(inquiry.message)}</p>
        </div>
        ${
          adminUrl
            ? `<p style="margin:0 0 8px;">
          <a href="${escapeHtml(adminUrl)}" style="display:inline-block;background:#C6A75E;color:#0B0B0C;text-decoration:none;font-size:14px;font-weight:600;padding:12px 18px;border-radius:999px;">Open in admin</a>
        </p>
        <p style="margin:0;font-size:12px;color:#5E5E5E;word-break:break-all;">${escapeHtml(adminUrl)}</p>`
            : ''
        }
        <p style="margin:20px 0 0;font-size:12px;color:#5E5E5E;">Reply to this email to respond directly to the sender.</p>
      </div>
    </div>
  `;

  return send({ to, subject, html, replyTo: inquiry.email, kind: 'owner_alert' });
}

/** Confirms to the sender that their inquiry landed. Best effort. */
export async function sendInquiryAcknowledgement(
  to: string,
  name: string
): Promise<boolean> {
  const html = `
    <div style="font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;margin:0 auto;padding:24px 16px;background:#0B0B0C;">
      <div style="background:#141414;border:1px solid rgba(198,167,94,0.28);border-radius:12px;padding:28px 24px;">
        <p style="font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#C6A75E;margin:0 0 16px;">DIVINE:TIMING</p>
        <p style="font-size:18px;line-height:1.4;color:#F7F4EF;margin:0 0 12px;">Thanks ${escapeHtml(name)} — we received your inquiry.</p>
        <p style="font-size:15px;line-height:1.6;color:#B8B2A8;margin:0 0 12px;">Our team reads every message and will follow up with next steps.</p>
        <p style="font-size:14px;line-height:1.55;color:#8A847C;margin:0;">This confirms receipt only. It is not a booking confirmation or a promise of availability.</p>
      </div>
      <p style="font-size:12px;color:#5E5E5E;text-align:center;margin:20px 0 0;">divinetiming.world</p>
    </div>
  `;

  return send({ to, subject: 'We received your inquiry — DIVINE:TIMING', html, kind: 'visitor_ack' });
}
