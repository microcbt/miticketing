import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';

export function verificationUrl(token, config = env) {
  const baseUrl = (config.frontendUrl || config.canonicalUrl).replace(/\/+$/, '');
  return `${baseUrl}/verify-email?token=${encodeURIComponent(token)}`;
}

export const EMAIL_FOOTER_TEXT =
  '\n\n--\nMiTicketing — Micro Impacts Ticketing\nEvery Ripple Counts.';
export const EMAIL_FOOTER_HTML =
  '<hr /><p style="color:#60776f;font-size:12px">MiTicketing — Micro Impacts Ticketing<br />Every Ripple Counts.</p>';

export function verificationEmailContent(token, config = env) {
  const url = verificationUrl(token, config);
  const text =
    'Welcome to MiTicketing.\n\n' +
    'Verify your email address by opening this secure link:\n' +
    `${url}\n\n` +
    'This link expires in 24 hours and can only be used once.' +
    EMAIL_FOOTER_TEXT;
  const html =
    '<p>Welcome to MiTicketing.</p>' +
    '<p>Verify your email address to finish creating your account.</p>' +
    `<p><a href="${url}">Verify your email address</a></p>` +
    '<p>This link expires in 24 hours and can only be used once.</p>' +
    EMAIL_FOOTER_HTML;
  return { text, html };
}

export function tokenEmailContent(subject, token, config = env) {
  if (subject !== 'Reset your MiTicketing password') {
    return verificationEmailContent(token, config);
  }
  const baseUrl = (config.frontendUrl || config.canonicalUrl).replace(/\/+$/, '');
  const url = `${baseUrl}/reset-password#token=${encodeURIComponent(token)}`;
  const text =
    'Reset your MiTicketing password by opening this secure link:\n\n' +
    url +
    '\n\nThis link expires in 1 hour and can be used once. ' +
    'If you did not request this, ignore this email. Your password has not changed.' +
    EMAIL_FOOTER_TEXT;
  const html =
    `<p>Reset your MiTicketing password: <a href="${url}">Choose a new password</a>.</p>` +
    '<p>This link expires in 1 hour and can be used once. If you did not request it, ignore this email.</p>' +
    EMAIL_FOOTER_HTML;
  return { text, html };
}

export class InMemoryEmailSender {
  constructor(config = env) {
    this.messages = [];
    this.config = config;
  }

  async send(recipient, subject, body) {
    this.messages.push({ recipient, subject, body, token: null });
  }

  async sendToken(recipient, subject, token) {
    const { text } = tokenEmailContent(subject, token, this.config);
    this.messages.push({ recipient, subject, body: text, token });
  }

  clear() {
    this.messages.length = 0;
  }
}

export function formatPlainEmailBody(body) {
  return body ? `${body}${EMAIL_FOOTER_TEXT}` : EMAIL_FOOTER_TEXT.trimStart();
}

async function postJsonEmail(url, headers, payload, { providerName, errorCode, fetchImpl = fetch }) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    const err = new Error(`${providerName} email delivery failed with status ${response.status}`);
    err.code = errorCode;
    err.responseCode = response.status;
    throw err;
  }
}

export class SMTPEmailSender {
  constructor({ host, port = 587, username = null, password = null, fromAddress, config = env }) {
    this.host = host;
    this.port = port;
    this.username = username;
    this.password = password;
    this.fromAddress = fromAddress;
    this.config = config;
    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure: port === 465,
      requireTLS: port !== 465,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      ...(username ? { auth: { user: username, pass: password || '' } } : {}),
    });
  }

  async send(recipient, subject, body) {
    await this.transporter.sendMail({
      from: this.fromAddress,
      to: recipient,
      subject,
      text: formatPlainEmailBody(body),
    });
  }

  async sendToken(recipient, subject, token) {
    const { text, html } = tokenEmailContent(subject, token, this.config);
    await this.transporter.sendMail({
      from: this.fromAddress,
      to: recipient,
      subject,
      text,
      html,
    });
  }
}

export class BrevoEmailSender {
  constructor({ apiKey, fromAddress, senderName = null, config = env, fetchImpl = fetch }) {
    this.apiKey = apiKey;
    this.fromAddress = fromAddress;
    this.senderName = senderName || config.appName || 'MiTicketing';
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async _deliver(recipient, subject, { text, html = null }) {
    const payload = {
      sender: { name: this.senderName, email: this.fromAddress },
      to: [{ email: recipient }],
      subject,
      textContent: text,
      ...(html ? { htmlContent: html } : {}),
    };
    await postJsonEmail(
      'https://api.brevo.com/v3/smtp/email',
      { 'api-key': this.apiKey, Accept: 'application/json' },
      payload,
      { providerName: 'Brevo', errorCode: 'BREVO_HTTP_ERROR', fetchImpl: this.fetchImpl }
    );
  }

  async send(recipient, subject, body) {
    await this._deliver(recipient, subject, { text: formatPlainEmailBody(body) });
  }

  async sendToken(recipient, subject, token) {
    const { text, html } = tokenEmailContent(subject, token, this.config);
    await this._deliver(recipient, subject, { text, html });
  }
}

export class ResendEmailSender {
  constructor({ apiKey, fromAddress, config = env, fetchImpl = fetch }) {
    this.apiKey = apiKey;
    this.fromAddress = fromAddress;
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async _deliver(recipient, subject, { text, html = null }) {
    const payload = {
      from: this.fromAddress,
      to: [recipient],
      subject,
      text,
      ...(html ? { html } : {}),
    };
    await postJsonEmail(
      'https://api.resend.com/emails',
      { Authorization: `Bearer ${this.apiKey}` },
      payload,
      { providerName: 'Resend', errorCode: 'RESEND_HTTP_ERROR', fetchImpl: this.fetchImpl }
    );
  }

  async send(recipient, subject, body) {
    await this._deliver(recipient, subject, { text: formatPlainEmailBody(body) });
  }

  async sendToken(recipient, subject, token) {
    const { text, html } = tokenEmailContent(subject, token, this.config);
    await this._deliver(recipient, subject, { text, html });
  }
}

const defaultEmailSender = new InMemoryEmailSender(env);

export function getEmailSender(config = env) {
  const fromAddress = config.emailFromAddress || config.smtpFromAddress;
  if (config.emailProvider === 'smtp') {
    if (!config.smtpHost || !config.smtpFromAddress) {
      throw new Error('SMTP email provider is not configured');
    }
    return new SMTPEmailSender({
      host: config.smtpHost,
      port: config.smtpPort,
      username: config.smtpUsername,
      password: config.smtpPassword,
      fromAddress: config.smtpFromAddress,
      config,
    });
  }
  if (config.emailProvider === 'brevo') {
    if (!config.brevoApiKey || !fromAddress) {
      throw new Error('Brevo email provider is not configured');
    }
    return new BrevoEmailSender({
      apiKey: config.brevoApiKey,
      fromAddress,
      senderName: config.appName,
      config,
    });
  }
  if (config.emailProvider === 'resend') {
    if (!config.resendApiKey || !fromAddress) {
      throw new Error('Resend email provider is not configured');
    }
    return new ResendEmailSender({
      apiKey: config.resendApiKey,
      fromAddress,
      config,
    });
  }
  if (config.emailProvider === 'memory') {
    return defaultEmailSender;
  }
  throw new Error(`Unsupported email provider: ${config.emailProvider}`);
}
