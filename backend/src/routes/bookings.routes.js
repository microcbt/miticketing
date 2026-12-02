import express from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';
import {
  eventBookingParamsSchema,
  eventBookingsQuerySchema,
  eventIdParamSchema,
  getOrderDetailHandler,
  listEventBookingsHandler,
  listMyOrdersHandler,
  myOrdersQuerySchema,
  orderIdParamSchema,
  updateEventBookingHandler,
  updateEventBookingSchema,
} from '../controllers/bookings.controller.js';

const router = express.Router();

// Static /orders/me and /reservations/me MUST be registered BEFORE /orders/:orderId
router.get(
  '/orders/me',
  requireAuth,
  validate({ query: myOrdersQuerySchema }),
  asyncHandler(listMyOrdersHandler)
);
router.get(
  '/reservations/me',
  requireAuth,
  validate({ query: myOrdersQuerySchema }),
  asyncHandler(listMyOrdersHandler)
);
router.get(
  '/orders/:orderId',
  requireAuth,
  validate({ params: orderIdParamSchema }),
  asyncHandler(getOrderDetailHandler)
);

// Event organiser bookings & aggregates
router.get(
  '/events/:eventId/bookings',
  requireAuth,
  validate({ params: eventIdParamSchema, query: eventBookingsQuerySchema }),
  asyncHandler(listEventBookingsHandler)
);
router.patch(
  '/events/:eventId/bookings/:orderId',
  requireAuth,
  validate({ params: eventBookingParamsSchema, body: updateEventBookingSchema }),
  asyncHandler(updateEventBookingHandler)
);

export default router;
