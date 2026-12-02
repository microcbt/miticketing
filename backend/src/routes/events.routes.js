import express from 'express';
import {
  assignEventStaff,
  bookmarkEvent,
  bookmarksMineQuerySchema,
  bookmarkStatus,
  categoriesQuerySchema,
  createEventHandler,
  deleteCoverImage,
  deleteEventHandler,
  eventCreateSchema,
  eventIdParamSchema,
  eventUpdateSchema,
  getEvent,
  getEventAnalytics,
  getNigeriaLocations,
  listEventCategories,
  listEvents,
  listEventsQuerySchema,
  listEventStaff,
  listNearbyEvents,
  localCover,
  localMediaQuerySchema,
  myStaffEvents,
  nearbyQuerySchema,
  publishEventHandler,
  removeBookmark,
  revokeEventStaff,
  savedEvents,
  staffAssignSchema,
  staffParamsSchema,
  unpublishEventHandler,
  updateEventHandler,
  uploadCoverImage,
} from '../controllers/events.controller.js';
import { optionalAuth, requireAuth } from '../middleware/auth.middleware.js';
import { uploadSingleMemory } from '../middleware/upload.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';

const router = express.Router();

// Static / specific routes MUST precede parameterized /:eventId routes
router.get(
  '/events/media/local',
  validate({ query: localMediaQuerySchema }),
  asyncHandler(localCover)
);

router.get('/events/locations/nigeria', asyncHandler(getNigeriaLocations));

router.get(
  '/events/categories',
  validate({ query: categoriesQuerySchema }),
  asyncHandler(listEventCategories)
);

router.get(
  '/events/nearby',
  optionalAuth,
  validate({ query: nearbyQuerySchema }),
  asyncHandler(listNearbyEvents)
);

router.get(
  '/events/bookmarks/mine',
  requireAuth,
  validate({ query: bookmarksMineQuerySchema }),
  asyncHandler(savedEvents)
);

router.get('/events/staff/mine', requireAuth, asyncHandler(myStaffEvents));

// Collection routes
router.get(
  '/events',
  optionalAuth,
  validate({ query: listEventsQuerySchema }),
  asyncHandler(listEvents)
);

router.post(
  '/events',
  requireAuth,
  validate({ body: eventCreateSchema }),
  asyncHandler(createEventHandler)
);

// Parameterized /:eventId routes
router.get(
  '/events/:eventId',
  optionalAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(getEvent)
);

router.patch(
  '/events/:eventId',
  requireAuth,
  validate({ params: eventIdParamSchema, body: eventUpdateSchema }),
  asyncHandler(updateEventHandler)
);

router.delete(
  '/events/:eventId',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(deleteEventHandler)
);

router.post(
  '/events/:eventId/publish',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(publishEventHandler)
);

router.delete(
  '/events/:eventId/publish',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(unpublishEventHandler)
);

router.get(
  '/events/:eventId/analytics',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(getEventAnalytics)
);

router.post(
  '/events/:eventId/cover-image',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  uploadSingleMemory.fields([
    { name: 'upload', maxCount: 1 },
    { name: 'file', maxCount: 1 },
  ]),
  asyncHandler(uploadCoverImage)
);

router.delete(
  '/events/:eventId/cover-image',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(deleteCoverImage)
);

router.put(
  '/events/:eventId/bookmark',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(bookmarkEvent)
);

router.get(
  '/events/:eventId/bookmark',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(bookmarkStatus)
);

router.delete(
  '/events/:eventId/bookmark',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(removeBookmark)
);

router.get(
  '/events/:eventId/staff',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(listEventStaff)
);

router.post(
  '/events/:eventId/staff',
  requireAuth,
  validate({ params: eventIdParamSchema, body: staffAssignSchema }),
  asyncHandler(assignEventStaff)
);

router.delete(
  '/events/:eventId/staff/:staffId',
  requireAuth,
  validate({ params: staffParamsSchema }),
  asyncHandler(revokeEventStaff)
);

export default router;
