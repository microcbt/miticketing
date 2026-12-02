import { z } from 'zod';
import { parseJsonColumn } from '../config/db.js';
import { parseUtcDate } from '../utils/datetime.js';
import { HttpError } from '../utils/http.js';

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

export const physicalLocationSchema = z
  .object({
    address: z.string().max(1000).default(''),
    latitude: z.coerce.number().min(-90).max(90).nullable().optional().default(null),
    longitude: z.coerce.number().min(-180).max(180).nullable().optional().default(null),
    radius_meters: z.coerce.number().int().min(10).max(10000).nullable().optional().default(null),
    required: z.boolean().optional().default(false),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (
      val.required &&
      (val.latitude === null || val.longitude === null || val.radius_meters === null)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Required task GPS needs latitude, longitude and radius',
      });
    }
  });

export const locationEvidenceSchema = z.object({
  latitude: z.coerce.number().min(-90).max(90),
  longitude: z.coerce.number().min(-180).max(180),
  accuracy_meters: z.coerce.number().gt(0).lte(10000),
  captured_at: z.union([z.string(), z.date()]).refine(
    (v) => {
      const d = parseUtcDate(v);
      return d !== null && !Number.isNaN(d.getTime());
    },
    { message: 'Invalid captured_at timestamp' }
  ),
});

export function verifyLocation(task, evidence) {
  const taskConfig = parseJsonColumn(task.task_config, {});
  const configuration = task.task_type === 'physical' ? taskConfig?.geofence : null;
  if (!configuration || !configuration.required) {
    if (evidence !== null && evidence !== undefined) {
      throw new HttpError(422, 'This task does not request GPS evidence');
    }
    return {};
  }
  if (evidence === null || evidence === undefined) {
    throw new HttpError(422, 'This task requires a fresh location check inside its geofence');
  }

  const parsedConfig = physicalLocationSchema.safeParse(configuration);
  if (!parsedConfig.success) {
    throw new HttpError(422, parsedConfig.error.issues[0]?.message || 'Invalid geofence config');
  }
  const config = parsedConfig.data;

  const parsedPoint = locationEvidenceSchema.safeParse(evidence);
  if (!parsedPoint.success) {
    throw new HttpError(422, parsedPoint.error.issues[0]?.message || 'Invalid location evidence');
  }
  const point = parsedPoint.data;

  const capturedAt = parseUtcDate(point.captured_at);
  if (!capturedAt || Math.abs(Date.now() - capturedAt.getTime()) > 120 * 1000) {
    throw new HttpError(422, 'Location evidence expired; check your location again');
  }
  if (point.accuracy_meters > config.radius_meters) {
    throw new HttpError(422, 'Location accuracy is too low; retry with a more accurate position');
  }
  const distance = haversineMeters(
    point.latitude,
    point.longitude,
    config.latitude,
    config.longitude
  );
  if (distance > config.radius_meters) {
    throw new HttpError(422, "You are outside the task's permitted location");
  }
  return {
    verified: true,
    distance_meters: Math.round(distance),
    accuracy_meters: Math.round(point.accuracy_meters),
    verified_at: new Date().toISOString(),
  };
}
