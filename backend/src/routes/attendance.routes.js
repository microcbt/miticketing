import express from 'express';
import {
  attendanceCheckIn,
  attendanceCheckInSchema,
  attendanceConfigSchema,
  attendanceIdParamSchema,
  attendanceReviewSchema,
  attendanceRoster,
  communityEventParamSchema,
  eventIdParamSchema,
  getAttendanceConfig,
  listReview,
  listReviewQuerySchema,
  organizerAttendanceReview,
  organizerAttendanceSchema,
  peerCandidates,
  peerConfirmation,
  peerConfirmationSchema,
  qrAttendance,
  qrAttendanceSchema,
  resolveReview,
  rosterQuerySchema,
  updateAttendanceConfig,
} from '../controllers/attendance.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

// Static attendance sub-routes MUST precede /:attendanceId routes
router.post(
  '/events/:eventId/attendance/check-in',
  requireAuth,
  validate({ params: eventIdParamSchema, body: attendanceCheckInSchema }),
  asyncHandler(attendanceCheckIn)
);

router.post(
  '/events/:eventId/attendance/peer-confirmations',
  requireAuth,
  validate({ params: eventIdParamSchema, body: peerConfirmationSchema }),
  asyncHandler(peerConfirmation)
);

router.get(
  '/events/:eventId/attendance/peer-candidates',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(peerCandidates)
);

router.post(
  '/events/:eventId/attendance/qr-verify',
  requireAuth,
  validate({ params: eventIdParamSchema, body: qrAttendanceSchema }),
  asyncHandler(qrAttendance)
);

router.get(
  '/events/:eventId/attendance/review',
  requireAuth,
  validate({ params: eventIdParamSchema, query: listReviewQuerySchema }),
  asyncHandler(listReview)
);

router.get(
  '/events/:eventId/attendance/roster',
  requireAuth,
  validate({ params: eventIdParamSchema, query: rosterQuerySchema }),
  asyncHandler(attendanceRoster)
);

// Parameterized /:attendanceId routes
router.post(
  '/events/:eventId/attendance/:attendanceId/organizer-review',
  requireAuth,
  validate({ params: attendanceIdParamSchema, body: organizerAttendanceSchema }),
  asyncHandler(organizerAttendanceReview)
);

router.post(
  '/events/:eventId/attendance/:attendanceId/review',
  requireAuth,
  validate({ params: attendanceIdParamSchema, body: attendanceReviewSchema }),
  asyncHandler(resolveReview)
);

// Attendance configuration routes
router.get(
  '/communities/:communityId/events/:eventId/attendance-config',
  requireAuth,
  validate({ params: communityEventParamSchema }),
  asyncHandler(getAttendanceConfig)
);

router.patch(
  '/communities/:communityId/events/:eventId/attendance-config',
  requireAuth,
  validate({ params: communityEventParamSchema, body: attendanceConfigSchema }),
  asyncHandler(updateAttendanceConfig)
);

export default router;
