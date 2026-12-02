import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { fromMinorUnits, toMinorUnits } from '../../utils/decimal.js';
import { timingSafeEqualStr } from '../../utils/crypto.js';
import { PaymentProviderError } from './test.provider.js';

async function safeProviderMessage(response) {
  let message = null;
  try {
    const body = await response.json();
    message = body?.message ?? null;
  } catch {
    message = null;
  }
  return String(message || 'Provider request was rejected')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 300);
}

export class PaystackProvider {
  constructor(secretKey, webhookSecret = null, callbackUrl = null) {
    if (!secretKey) {
      throw new Error('Paystack secret key is required');
    }
    this.name = 'paystack';
    this.secretKey = secretKey;
    this.webhookSecret = webhookSecret || secretKey;
    this.callbackUrl = callbackUrl || env.frontendUrl || env.canonicalUrl;
  }

  get headers() {
    return {
      Authorization: `Bearer ${this.secretKey}`,
      'Content-Type': 'application/json',
    };
  }

  async initialize(reference, amount, currency, email) {
    let response;
    try {
      response = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify({
          reference,
          amount: Number(toMinorUnits(amount)),
          currency,
          email,
          callback_url: `${String(this.callbackUrl || '').replace(/\/+$/, '')}/payment/return`,
        }),
        signal: AbortSignal.timeout(15000),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
        throw new PaymentProviderError('timeout', 'Paystack request timed out');
      }
      throw new PaymentProviderError('connection', 'Could not connect to Paystack');
    }

    if (!response.ok) {
      const msg = await safeProviderMessage(response);
      throw new PaymentProviderError('provider_rejection', msg, {
        httpStatus: response.status,
      });
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new PaymentProviderError('invalid_response', 'Paystack returned an invalid initialization response');
    }

    if (payload?.status === false) {
      throw new PaymentProviderError(
        'provider_rejection',
        String(payload?.message || 'Paystack rejected initialization')
      );
    }

    const data = payload?.data;
    if (
      !data ||
      typeof data.reference !== 'string' ||
      typeof data.authorization_url !== 'string'
    ) {
      throw new PaymentProviderError('invalid_response', 'Paystack returned an invalid initialization response');
    }

    return {
      provider_reference: data.reference,
      checkout_url: data.authorization_url,
    };
  }

  async refund(providerReference, amount) {
    return this.submitRefund(providerReference, amount, null);
  }

  async submitRefund(providerReference, amount, requestId = null) {
    const body = {
      transaction: providerReference,
      amount: Number(toMinorUnits(amount)),
    };
    if (requestId) {
      body.merchant_note = `miticketing-refund:${requestId}`;
    }

    const response = await fetch('https://api.paystack.co/refund', {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      const msg = await safeProviderMessage(response);
      throw new PaymentProviderError('provider_rejection', msg, {
        httpStatus: response.status,
      });
    }

    const payload = await response.json();
    const data = payload?.data || {};
    if (!data.id) {
      throw new PaymentProviderError('invalid_response', 'Provider refund identifier missing');
    }

    return {
      status: data.status || 'pending',
      reference: String(data.id),
    };
  }

  async fetchRefund(reference) {
    if (!/^\d+$/.test(String(reference || ''))) {
      throw new Error('Paystack refund identifier must be numeric');
    }
    const response = await fetch(`https://api.paystack.co/refund/${reference}`, {
      method: 'GET',
      headers: this.headers,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      const msg = await safeProviderMessage(response);
      throw new PaymentProviderError('provider_rejection', msg, {
        httpStatus: response.status,
      });
    }
    const payload = await response.json();
    const data = payload?.data || {};
    return {
      reference: String(data.id),
      status: data.status,
      amount: fromMinorUnits(BigInt(Math.round(Number(data.amount || 0)))),
      currency: data.currency,
      merchant_note: data.merchant_note ?? null,
    };
  }

  async verify(providerReference) {
    const response = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(providerReference)}`,
      {
        method: 'GET',
        headers: this.headers,
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!response.ok) {
      const msg = await safeProviderMessage(response);
      throw new PaymentProviderError('provider_rejection', msg, {
        httpStatus: response.status,
      });
    }
    const payload = await response.json();
    const data = payload?.data || {};
    const status = String(data.status || '');
    return {
      provider_reference: String(data.reference || ''),
      amount: fromMinorUnits(BigInt(Math.round(Number(data.amount || 0)))),
      currency: String(data.currency || ''),
      status,
      successful: status === 'success',
    };
  }

  verifyWebhook(rawBody, signature) {
    const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
    const expected = crypto
      .createHmac('sha512', this.webhookSecret)
      .update(bodyBuf)
      .digest('hex');
    if (!signature || !timingSafeEqualStr(expected, signature)) {
      throw new Error('Invalid Paystack webhook signature');
    }
    const event = JSON.parse(bodyBuf.toString('utf8'));
    const data = event?.data || {};
    const result = {
      event: event?.event,
      provider_reference: data.reference,
    };
    if (String(event?.event || '').startsWith('refund.')) {
      result.refund_reference = String(data.id ?? '');
      result.merchant_note = data.merchant_note ?? null;
    }
    return result;
  }
}
