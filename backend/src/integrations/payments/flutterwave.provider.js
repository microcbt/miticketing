import { fromMinorUnits, toMinorUnits } from '../../utils/decimal.js';
import { timingSafeEqualStr } from '../../utils/crypto.js';
import { PaymentProviderError } from './test.provider.js';

export class FlutterwaveProvider {
  constructor(secretKey, webhookSecret) {
    if (!secretKey || !webhookSecret) {
      throw new Error('Flutterwave credentials are required');
    }
    this.name = 'flutterwave';
    this.secretKey = secretKey;
    this.webhookSecret = webhookSecret;
  }

  get headers() {
    return {
      Authorization: `Bearer ${this.secretKey}`,
      'Content-Type': 'application/json',
    };
  }

  async initialize(reference, amount, currency, email) {
    const response = await fetch('https://api.flutterwave.com/v3/payments', {
      method: 'POST',
      headers: this.headers,
      body: JSON.stringify({
        tx_ref: reference,
        amount: fromMinorUnits(toMinorUnits(amount)),
        currency,
        customer: { email },
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      throw new PaymentProviderError('provider_rejection', 'Flutterwave rejected initialization', {
        httpStatus: response.status,
      });
    }
    const payload = await response.json();
    return {
      provider_reference: reference,
      checkout_url: payload?.data?.link,
    };
  }

  async verify(providerReference) {
    const response = await fetch(
      `https://api.flutterwave.com/v3/transactions/verify_by_reference?tx_ref=${encodeURIComponent(
        providerReference
      )}`,
      {
        method: 'GET',
        headers: this.headers,
        signal: AbortSignal.timeout(15000),
      }
    );
    if (!response.ok) {
      throw new PaymentProviderError('provider_rejection', 'Flutterwave verification failed', {
        httpStatus: response.status,
      });
    }
    const payload = await response.json();
    const data = payload?.data || {};
    const status = data.status === 'successful' ? 'success' : String(data.status || '');
    return {
      provider_reference: String(data.tx_ref || ''),
      amount: fromMinorUnits(toMinorUnits(data.amount ?? 0)),
      currency: String(data.currency || ''),
      status,
      successful: status === 'success',
    };
  }

  verifyWebhook(rawBody, signature) {
    if (!signature || !timingSafeEqualStr(signature, this.webhookSecret)) {
      throw new Error('Invalid Flutterwave webhook signature');
    }
    const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
    const event = JSON.parse(text);
    const data = event?.data || {};
    return {
      event: event?.event,
      provider_reference: data.tx_ref,
    };
  }
}
