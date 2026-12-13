/** Email content. Plain text plus a simple HTML version; every inserted value is escaped. */

export interface MailMessage {
    to: string;
    subject: string;
    text: string;
    html: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function layout(title: string, paragraphs: string[], action: { label: string; url: string }, footer: string): string {
    return `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Segoe UI,Arial,sans-serif;color:#1f2933">
<table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
<tr><td>
<h1 style="font-size:20px;margin:0 0 16px">${esc(title)}</h1>
${paragraphs.map(p => `<p style="font-size:15px;line-height:1.5;margin:0 0 12px">${esc(p)}</p>`).join('\n')}
<p style="margin:24px 0"><a href="${esc(action.url)}" style="background:#1870dc;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">${esc(action.label)}</a></p>
<p style="font-size:13px;color:#616e7c;line-height:1.5;margin:0 0 8px">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${esc(action.url)}</span></p>
<p style="font-size:13px;color:#616e7c;line-height:1.5;margin:16px 0 0">${esc(footer)}</p>
</td></tr></table>
</body></html>`;
}

export function inviteMail(to: string, fullName: string, link: string, validHours: number): MailMessage {
    const intro = `Hello ${fullName},`;
    const body = 'You have been invited to the PLUG EV management portal. Set your password to activate your account.';
    const expiry = `This link works once and expires in ${validHours} hours.`;
    const footer = 'If you did not expect this invitation, you can ignore this email.';
    return {
        to,
        subject: 'You have been invited to PLUG EV',
        text: [intro, '', body, '', link, '', expiry, footer].join('\n'),
        html: layout('Welcome to PLUG EV', [intro, body, expiry], { label: 'Set your password', url: link }, footer),
    };
}

export function passwordResetMail(to: string, link: string, validMinutes: number): MailMessage {
    const body = 'Someone asked to reset the password of your PLUG EV account.';
    const expiry = `This link works once and expires in ${validMinutes} minutes.`;
    const footer = 'If it was not you, ignore this email: your password stays the same.';
    return {
        to,
        subject: 'Reset your PLUG EV password',
        text: [body, '', link, '', expiry, footer].join('\n'),
        html: layout('Reset your password', [body, expiry], { label: 'Choose a new password', url: link }, footer),
    };
}

export interface AlertMailItem {
    title: string;
    body: string;
    /** The charger's page in the portal. */
    link: string;
}

/** Charger alerts for one admin; alerts raised together (a site losing power) come as one email. */
export function chargerAlertsMail(to: string, fullName: string, items: AlertMailItem[], portalUrl: string): MailMessage {
    const one = items.length === 1;
    const subject = one ? `PLUG EV: ${items[0].title}` : `PLUG EV: ${items.length} charger alerts`;
    const intro = `Hello ${fullName},`;
    const lines = items.map(i => `${i.title}. ${i.body}`);
    const footer = 'You get these emails because you manage these chargers. You can turn them off under My Profile in the portal; the alerts stay in the portal.';
    const action = one ? { label: 'Open the charger', url: items[0].link } : { label: 'Open PLUG EV', url: portalUrl };
    return {
        to,
        subject,
        text: [intro, '', ...items.flatMap(i => [`${i.title}`, i.body, i.link, '']), footer].join('\n'),
        html: layout(one ? items[0].title : `${items.length} charger alerts`, [intro, ...lines], action, footer),
    };
}

export interface TicketMailItem {
    number: number;
    title: string;
    priority: string;
    /** Station, and charger if any. */
    where: string;
    assignedBy: string;
    link: string;
}

/** A maintenance ticket was assigned to the recipient (FR SUP 002). */
export function ticketAssignedMail(to: string, fullName: string, t: TicketMailItem): MailMessage {
    const subject = `PLUG EV: ticket T-${t.number} assigned to you`;
    const intro = `Hello ${fullName},`;
    const body = `${t.assignedBy} assigned you maintenance ticket T-${t.number}: ${t.title}.`;
    const details = `Where: ${t.where}. Priority: ${t.priority}.`;
    const footer = 'You get this email because a maintenance ticket was assigned to you in the PLUG EV portal.';
    return {
        to,
        subject,
        text: [intro, '', body, details, '', t.link, '', footer].join('\n'),
        html: layout(`Ticket T-${t.number} assigned to you`, [intro, body, details], { label: 'Open the ticket', url: t.link }, footer),
    };
}
