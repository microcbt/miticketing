import { env } from '../../config/env.js';

export class InMemoryPushSender {
  constructor() {
    this.messages = [];
  }

  async send(userId, title, body, data = {}) {
    this.messages.push({ user_id: String(userId), title, body, data });
  }

  clear() {
    this.messages.length = 0;
  }
}

export class HTTPPushSender {
  constructor(endpoint, apiToken = null) {
    this.endpoint = endpoint;
    this.apiToken = apiToken;
  }

  async send(userId, title, body, data = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (this.apiToken) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    }
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        user_id: String(userId),
        title,
        body,
        data,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
      throw new Error(`Push delivery failed with HTTP ${response.status}`);
    }
  }
}

const defaultPushSender = new InMemoryPushSender();

export function getPushSender(config = env) {
  if (config.pushProvider === 'http') {
    if (!config.pushEndpoint) {
      throw new Error('HTTP push provider is not configured');
    }
    return new HTTPPushSender(config.pushEndpoint, config.pushApiToken);
  }
  return defaultPushSender;
}
