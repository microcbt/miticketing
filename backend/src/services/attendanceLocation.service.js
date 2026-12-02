import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const phi1 = toRad(lat1);
  const phi2 = toRad(lat2);
  const dphi = toRad(Number(lat2) - Number(lat1));
  const dlambda = toRad(Number(lon2) - Number(lon1));
  const a =
    Math.sin(dphi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dlambda / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(a));
}

export function locationEvidence(event, payload) {
  if (
    !payload ||
    payload.latitude === null ||
    payload.latitude === undefined ||
    payload.longitude === null ||
    payload.longitude === undefined
  ) {
    return null;
  }

  const venueLat = event?.venue?.latitude ?? event?.venue_latitude ?? null;
  const venueLon = event?.venue?.longitude ?? event?.venue_longitude ?? null;

  let distance = null;
  if (venueLat !== null && venueLat !== undefined && venueLon !== null && venueLon !== undefined) {
    distance = haversineMeters(payload.latitude, payload.longitude, venueLat, venueLon);
  }

  const radius =
    event?.geofence_radius_meters !== null && event?.geofence_radius_meters !== undefined
      ? Number(event.geofence_radius_meters)
      : null;
  const maxAccuracy =
    event?.geofence_max_accuracy_meters !== null && event?.geofence_max_accuracy_meters !== undefined
      ? Number(event.geofence_max_accuracy_meters)
      : 50;
  const accuracy =
    payload.accuracy_meters !== null && payload.accuracy_meters !== undefined
      ? Number(payload.accuracy_meters)
      : null;

  let outcome = 'location_recorded';
  if (Boolean(event?.geofence_enabled)) {
    if (radius === null || distance === null) {
      throw new HttpError(
        409,
        "This event's geofence is not fully configured; ask the organizer to check it"
      );
    }
    if (distance > radius) {
      outcome = 'outside_geofence';
    } else if (accuracy === null) {
      outcome = 'accuracy_missing';
    } else if (accuracy > maxAccuracy) {
      outcome = 'low_accuracy';
    } else {
      outcome = 'verified';
    }
  }

  return {
    latitude: Number(payload.latitude),
    longitude: Number(payload.longitude),
    accuracy_meters: accuracy,
    distance_meters: distance !== null ? Math.round(distance * 100) / 100 : null,
    radius_meters: radius,
    max_accuracy_meters: maxAccuracy,
    venue_latitude: venueLat !== null && venueLat !== undefined ? Number(venueLat) : null,
    venue_longitude: venueLon !== null && venueLon !== undefined ? Number(venueLon) : null,
    outcome,
  };
}

export function locationGuidance(evidence) {
  const distance = Number(evidence?.distance_meters ?? 0);
  const radius = evidence?.radius_meters;
  const prefix = `Reported position: ${distance.toFixed(1)} m from the venue; allowed radius: ${radius} m. `;
  if (evidence?.outcome === 'low_accuracy' || evidence?.outcome === 'accuracy_missing') {
    const accuracy = evidence.accuracy_meters;
    const reading =
      accuracy !== null && accuracy !== undefined ? `${Number(accuracy).toFixed(1)} m` : 'not supplied';
    return (
      prefix +
      `Device-reported accuracy: ${reading}; automatic verification requires ` +
      `${evidence.max_accuracy_meters} m or better. This reading cannot verify your location, ` +
      'even if you are at the venue. Retry with precise location enabled on a GPS-capable phone, ' +
      "or ask event staff for an allowed verification method. Moving outdoors may not improve this device's reading."
    );
  }
  return (
    prefix +
    "The reported position is outside the event's permitted location. Ask event staff if the venue coordinates are incorrect."
  );
}

export async function recordLocation(
  db,
  event,
  user,
  evidence,
  { operation, commit: _commit = false } = {}
) {
  if (evidence === null || evidence === undefined) {
    return null;
  }
  return audit(db, {
    actorId: user.id,
    communityId: event.community_id,
    action: 'attendance.location_submitted',
    targetType: 'event',
    targetId: event.id,
    metadata: { ...evidence, operation },
  });
}

export default {
  haversineMeters,
  locationEvidence,
  locationGuidance,
  recordLocation,
};
