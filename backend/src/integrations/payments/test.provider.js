import { fromMinorUnits, toMinorUnits } from '../../utils/decimal.js';

export class PaymentProviderError extends RuntimeErrorCompat() {}

function RuntimeErrorCompat() {
  return class extends Error {
    constructor(kind, message, { httpStatus = null } = {}) {
      super(message);
      this.name = 'PaymentProviderError';
      this.kind = kind;
      this.safeMessage = String(message || '').slice(0, 300);
      this.httpStatus = httpStatus;
    }
  };
}

export class TestPaymentProvider {
  constructor() {
    this.name = 'test';
  }

  async initialize(reference, _amount, _currency, _email) {
    return {
      provider_reference: reference,
      checkout_url: `https://payments.test/${reference}`,
    };
  }

  async verify(providerReference) {
    const status = String(providerReference || '').startsWith('success-') ? 'success' : 'failed';
    return {
      provider_reference: providerReference,
      amount: '100.00',
      currency: 'NGN',
      status,
      successful: status === 'success',
    };
  }

  verifyWebhook(rawBody, signature) {
    if (signature !== 'test-signature') {
      throw new Error('Invalid webhook signature');
    }
    const text = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
    return JSON.parse(text);
  }

  async refund(providerReference, amount) {
    return {
      status: 'success',
      reference: providerReference,
      amount: fromMinorUnits(toMinorUnits(amount)),
    };
  }
}
