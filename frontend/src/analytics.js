import posthog from 'posthog-js';

const apiKey = (import.meta.env.VITE_POSTHOG_KEY || '').trim();
const apiHost = (import.meta.env.VITE_POSTHOG_HOST || 'https://us.i.posthog.com').trim();

export const ANALYTICS_EVENTS = Object.freeze({
  ORGANISER_REGISTERED: 'organiser_registered',
  EVENT_CREATED: 'event_created',
  TICKET_PURCHASED: 'ticket_purchased',
  TICKET_CANCELLED: 'ticket_cancelled',
  PARTICIPANT_CHECKED_IN: 'participant_checked_in',
  EVENT_COMPLETED: 'event_completed',
  CERTIFICATE_ISSUED: 'certificate_issued',
  CONTRIBUTION_RECORDED: 'contribution_recorded',
});

let initialised = false;

export function initAnalytics() {
  if (initialised || !apiKey) return;
  initialised = true;
  posthog.init(apiKey, {
    api_host: apiHost,
    capture_pageview: false,
    capture_pageleave: false,
    persistence: 'localStorage+cookie',
  });
}

export function identifyAnalytics(user) {
  if (!initialised || !user?.id) return;
  posthog.identify(String(user.id), {
    email: user.email ?? undefined,
    username: user.username ?? undefined,
    display_name: user.display_name ?? undefined,
    role: user.role ?? undefined,
  });
}

export function resetAnalytics() {
  if (!initialised) return;
  posthog.reset();
}

export function trackAnalyticsEvent(event, properties = {}) {
  if (!initialised) return;
  posthog.capture(event, properties);
}

export function trackAnalyticsPageView(path) {
  if (!initialised) return;
  posthog.capture('$pageview', { $current_url: window.location.href, path });
}
