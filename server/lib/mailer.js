// Mailer — sends the passwordless login codes over Gmail SMTP.
//
// Uses a single lazily-created nodemailer transport (same lazy-singleton shape
// as the pg pool in server/providers/supabase.js). Authenticates as the Gmail
// (Google Workspace) account in config with an app password.
//
// When email isn't configured (no GMAIL_APP_PASSWORD), we don't hard-fail — the
// code is logged to the console so local/dev work needs no real SMTP creds,
// matching the app's "a missing credential degrades, never breaks" convention.

import nodemailer from 'nodemailer';
import { config, hasSource } from '../config.js';

let transport = null;

function getTransport() {
  if (!hasSource('email')) {
    throw new Error('email is not configured (GMAIL_USER / GMAIL_APP_PASSWORD)');
  }
  if (!transport) {
    transport = nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: config.email.gmailUser,
        pass: config.email.gmailAppPassword,
      },
    });
  }
  return transport;
}

/**
 * Email a sign-in code to `email`. Resolves once sent (or once logged, in the
 * dev fallback). Throws only if a configured transport fails to send.
 */
export async function sendLoginCode(email, code) {
  if (!hasSource('email')) {
    // Dev fallback: no SMTP creds — surface the code locally instead of sending.
    console.log(`[mailer] email not configured — login code for ${email}: ${code}`);
    return;
  }

  const from = `MAG Metrics <${config.email.gmailUser}>`;
  await getTransport().sendMail({
    from,
    to: email,
    subject: `${code} is your MAG Metrics sign-in code`,
    text:
      `Your MAG Metrics sign-in code is ${code}\n\n` +
      `It is valid for 10 minutes. If you didn't request it, you can ignore this email.`,
    html:
      `<p>Your MAG Metrics sign-in code is:</p>` +
      `<p style="font-size:28px;font-weight:700;letter-spacing:4px;margin:12px 0">${code}</p>` +
      `<p style="color:#666">It is valid for 10 minutes. If you didn't request it, you can ignore this email.</p>`,
  });
}

const TICKET_TYPE_LABELS = {
  issue: 'Issue',
  feedback: 'Feedback',
  build_feedback: 'Build feedback',
  build_request: 'Build request',
  check_in: 'Team check-in',
  other: 'Other',
};

const TICKET_STATUS_LABELS = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

const TICKET_PRIO_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

function escHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatFieldVal(field, val) {
  if (field === 'status') return TICKET_STATUS_LABELS[val] || val || '—';
  if (field === 'priority') return TICKET_PRIO_LABELS[val] || val || '—';
  return val ? String(val) : 'Unassigned';
}

/**
 * Notify a ticket / check-in requester by email whenever an admin updates the
 * ticket (status change, resolved, priority/assignee/notes change) or adds a
 * comment.
 *
 * Returns `{ sent: true }` when emailed, or `{ sent: false, reason }` when
 * skipped (missing requester email or email not configured locally).
 */
export async function sendTicketUpdateEmail({
  ticket,
  actorName,
  actorEmail,
  changes = [],
  comment = null,
}) {
  const to = String(ticket?.submittedByEmail || '').trim();
  if (!to || !to.includes('@')) {
    return { sent: false, reason: 'no_requester_email' };
  }

  const statusChange = changes.find((c) => c.field === 'status');
  let actionPhrase = 'Updated';
  if (statusChange && statusChange.to === 'resolved') {
    actionPhrase = 'Resolved';
  } else if (statusChange) {
    actionPhrase = `Status changed to ${TICKET_STATUS_LABELS[statusChange.to] || statusChange.to}`;
  } else if (comment && changes.length === 0) {
    actionPhrase = 'New comment';
  }

  const subject = `[Ticket #${ticket.id}] ${actionPhrase}: ${ticket.title}`;
  const ticketUrl = `${config.dashboardUrl}/ticketing.html?ticket=${encodeURIComponent(ticket.id)}`;
  const firstName = String(ticket.submittedByName || '').trim().split(/\s+/)[0] || '';
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,';
  const actorLabel = actorName || actorEmail || 'An admin';
  const typeLabel = TICKET_TYPE_LABELS[ticket.ticketType] || ticket.ticketType;
  const statusLabel = TICKET_STATUS_LABELS[ticket.status] || ticket.status;
  const prioLabel = TICKET_PRIO_LABELS[ticket.priority] || ticket.priority;

  // Plain-text body
  const textLines = [
    greeting,
    '',
    `${actorLabel} updated your ${ticket.ticketType === 'check_in' ? 'check-in' : 'ticket'} #${ticket.id}: "${ticket.title}".`,
    '',
  ];
  if (changes.length) {
    textLines.push('What changed:');
    for (const c of changes) {
      if (c.field === 'adminNotes') {
        textLines.push(`- Notes: ${c.to || '(cleared)'}`);
      } else {
        textLines.push(`- ${c.label}: ${formatFieldVal(c.field, c.from)} -> ${formatFieldVal(c.field, c.to)}`);
      }
    }
    textLines.push('');
  }
  if (comment && comment.body) {
    textLines.push(`Comment from ${actorLabel}:`);
    textLines.push(comment.body);
    textLines.push('');
  }
  textLines.push(`Current status: ${statusLabel} | Priority: ${prioLabel} | Type: ${typeLabel}`);
  if (ticket.relatedBuild) textLines.push(`Related build / area: ${ticket.relatedBuild}`);
  textLines.push('', `View ticket: ${ticketUrl}`);
  const text = textLines.join('\n');

  // HTML body (matches MAG Metrics dark-header card styling)
  const changesHtml = changes.length
    ? `<div style="margin:16px 0;padding:12px 16px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
         <div style="font-size:11px;text-transform:uppercase;letter-spacing:.6px;color:#64748b;font-weight:700;margin-bottom:8px;">Updates</div>
         <ul style="margin:0;padding-left:18px;font-size:13.5px;line-height:1.6;color:#1e293b;">
           ${changes.map((c) => {
             if (c.field === 'adminNotes') {
               return `<li><strong>Notes updated:</strong> ${escHtml(c.to || '(cleared)').replace(/\n/g, '<br>')}</li>`;
             }
             return `<li><strong>${escHtml(c.label)}:</strong> <span style="color:#64748b">${escHtml(formatFieldVal(c.field, c.from))}</span> &rarr; <strong>${escHtml(formatFieldVal(c.field, c.to))}</strong></li>`;
           }).join('')}
         </ul>
       </div>`
    : '';

  const commentHtml = comment && comment.body
    ? `<div style="margin:16px 0;padding:14px 16px;background:#eff6ff;border-left:4px solid #3b6ef0;border-radius:6px;">
         <div style="font-size:12px;font-weight:700;color:#1e3a8a;margin-bottom:6px;">Comment from ${escHtml(actorLabel)}</div>
         <div style="font-size:13.5px;line-height:1.6;color:#0f172a;white-space:pre-wrap;">${escHtml(comment.body)}</div>
       </div>`
    : '';

  const statusColor =
    ticket.status === 'resolved' ? '#15803d'
      : ticket.status === 'in_progress' ? '#2b55c8'
      : ticket.status === 'closed' ? '#475569'
      : '#b9791d';

  const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>${escHtml(subject)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#ffffff;border-radius:12px;border:1px solid #cbd5e1;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.06);">
        <tr>
          <td style="background:#0f172a;padding:20px 26px;">
            <div style="font-size:11px;text-transform:uppercase;color:#94a3b8;font-weight:700;letter-spacing:1px;">MAG Metrics &middot; Ticketing</div>
            <div style="font-size:18px;font-weight:700;color:#ffffff;margin-top:4px;">Ticket #${escHtml(ticket.id)}: ${escHtml(ticket.title)}</div>
          </td>
        </tr>
        <tr>
          <td style="padding:24px 26px 10px;">
            <p style="font-size:15px;margin:0 0 12px;">${escHtml(greeting)}</p>
            <p style="font-size:14px;line-height:1.6;color:#334155;margin:0 0 14px;">
              <strong>${escHtml(actorLabel)}</strong> updated your ${ticket.ticketType === 'check_in' ? 'team check-in' : 'ticket'} on MAG Metrics.
            </p>
            ${changesHtml}
            ${commentHtml}
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;border-collapse:collapse;font-size:13px;color:#334155;">
              <tr>
                <td style="padding:6px 0;color:#64748b;width:120px;">Status</td>
                <td style="padding:6px 0;font-weight:700;color:${statusColor};">${escHtml(statusLabel)}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Type</td>
                <td style="padding:6px 0;">${escHtml(typeLabel)}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Priority</td>
                <td style="padding:6px 0;">${escHtml(prioLabel)}</td>
              </tr>
              ${ticket.relatedBuild ? `<tr><td style="padding:6px 0;color:#64748b;">Build / Area</td><td style="padding:6px 0;">${escHtml(ticket.relatedBuild)}</td></tr>` : ''}
            </table>
            <div style="margin:22px 0 14px;">
              <a href="${escHtml(ticketUrl)}" style="display:inline-block;background:#3b6ef0;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700;padding:11px 20px;border-radius:8px;">View ticket in MAG Metrics</a>
            </div>
          </td>
        </tr>
        <tr>
          <td style="padding:14px 26px 20px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
            You received this notification because you submitted Ticket #${escHtml(ticket.id)}.
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  if (!hasSource('email')) {
    console.log(`[mailer] email not configured — would send "${subject}" to ${to}\n${text}`);
    return { sent: false, reason: 'email_not_configured' };
  }

  const from = `MAG Metrics <${config.email.gmailUser}>`;
  await getTransport().sendMail({
    from,
    to,
    replyTo: actorEmail || config.email.gmailUser,
    subject,
    text,
    html,
  });
  return { sent: true };
}
