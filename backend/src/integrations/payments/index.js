import { env } from '../../config/env.js';
import { HttpError } from '../../utils/http.js';
import { FlutterwaveProvider } from './flutterwave.provider.js';
import { PaystackProvider } from './paystack.provider.js';
import { StripeProvider } from './stripe.provider.js';
import { PaymentProviderError, TestPaymentProvider } from './test.provider.js';

const testProvider = new TestPaymentProvider();

export function getPaymentProvider(config = env) {
  if (config.paymentProvider === 'test' || config.environment === 'development' || config.environment === 'test') {
    return testProvider;
  }
  if (config.paymentProvider === 'paystack') {
    return new PaystackProvider(
      config.paystackSecretKey || '',
      config.paystackWebhookSecret || null,
      config.frontendUrl || config.canonicalUrl
    );
  }
  if (config.paymentProvider === 'flutterwave') {
    return new FlutterwaveProvider(
      config.flutterwaveSecretKey || '',
      config.flutterwaveWebhookSecret || ''
    );
  }
  if (config.paymentProvider === 'stripe') {
    return new StripeProvider(
      config.stripeSecretKey || '',
      config.stripeWebhookSecret || null,
      config.frontendUrl || config.canonicalUrl
    );
  }
  throw new HttpError(503, 'Payment provider is not configured');
}

export {
  FlutterwaveProvider,
  PaystackProvider,
  PaymentProviderError,
  StripeProvider,
  TestPaymentProvider,
};
