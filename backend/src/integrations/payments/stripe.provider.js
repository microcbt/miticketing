import crypto from 'node:crypto';
import { fromMinorUnits, toMinorUnits } from '../../utils/decimal.js';
import { timingSafeEqualStr } from '../../utils/crypto.js';
import { PaymentProviderError } from './test.provider.js';

export class StripeProvider {
  constructor(secretKey, webhookSecret = null) {
    if (!secretKey) {
      throw new Error('Stripe secret key is required');
    }
    this.name = 'stripe';
    this.secretKey = secretKey;
    this.webhookSecret = webhookSecret;
  }

  get headers() {
    return {
      Authorization: `Bearer ${this.secretKey}`,
    };
  }

  async initialize(reference, amount, currency, email) {
    const form = new URLSearchParams({
      mode: 'payment',
      client_reference_id: reference,
      customer_email: email,
      'line_items[0][price_data][currency]': String(currency).toLowerCase(),
      'line_items[0][price_data][product_data][name]': 'MiTicketing ticket',
      'line_items[0][price_data][unit_amount]': String(Number(toMinorUnits(amount))),
      'line_items[0][quantity]': '1',
      success_url: 'https://tickvendor.com/payment/success',
      cancel_url: 'https://tickvendor.com/payment/cancel',
    });

    const response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        ...this.headers,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new PaymentProviderError('provider_rejection', 'Stripe rejected initialization', {
        httpStatus: response.status,
      });
    }
    const data = await response.json();
    return {
      provider_reference: data.id,
      checkout_url: data.url,
    };
  }

  async verify(providerReference) {
    const response = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(providerReference)}`,
      {
        method: 'GET',
        headers: this.headers,
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!response.ok) {
      throw new PaymentProviderError('provider_rejection', 'Stripe verification failed', {
        httpStatus: response.status,
      });
    }
    const data = await response.json();
    const status = data.payment_status === 'paid' ? 'success' : String(data.payment_status || '');
    return {
      provider_reference: String(data.id || ''),
      amount: fromMinorUnits(BigInt(Math.round(Number(data.amount_total || 0)))),
      currency: String(data.currency || '').toUpperCase(),
      status,
      successful: status === 'success',
    };
  }

  verifyWebhook(rawBody, signature) {
    if (!this.webhookSecret || !signature) {
      throw new Error('Stripe webhook secret and signature are required');
    }
    const idx = String(signature).indexOf(',v1=');
    if (idx === -1) {
      throw new Error('Invalid Stripe webhook signature');
    }
    const timestampPart = String(signature).slice(0, idx);
    const provided = String(signature).slice(idx + 4);
    if (!timestampPart.startsWith('t=') || !provided) {
      throw new Error('Invalid Stripe webhook signature');
    }
    const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
    const signedPayload = Buffer.concat([Buffer.from(`${timestampPart.slice(2)}.`, 'utf8'), bodyBuf]);
    const expected = crypto
      .createHmac('sha256', this.webhookSecret)
      .update(signedPayload)
      .digest('hex');
    if (!timingSafeEqualStr(expected, provided)) {
      throw new Error('Invalid Stripe webhook signature');
    }
    const event = JSON.parse(bodyBuf.toString('utf8'));
    const data = event?.data?.object || {};
    return {
      event: event?.type,
      provider_reference: data.id,
    };
  }
}
