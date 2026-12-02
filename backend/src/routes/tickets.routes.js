import express from 'express';
import { optionalAuth, requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';
import {
  cancelTicketHandler,
  checkInHandler,
  checkOutHandler,
  claimTransferHandler,
  createEntitlementHandler,
  createOrderHandler,
  createTicketTypeHandler,
  deleteTicketTypeHandler,
  entitlementCreateSchema,
  entitlementParamsSchema,
  entitlementUpdateSchema,
  eventIdParamSchema,
  eventTicketParamsSchema,
  listEntitlementsHandler,
  listRedemptionsHandler,
  listTicketTypesHandler,
  myTicketsHandler,
  optionalAttendanceCheckInBodySchema,
  attendanceCheckInBodySchema,
  orderCreateSchema,
  previewTransferHandler,
  redeemEntitlementHandler,
  redemptionValidateSchema,
  startTransferHandler,
  stopTransferHandler,
  ticketDetailHandler,
  ticketDetailQuerySchema,
  ticketEntitlementParamsSchema,
  ticketIdParamSchema,
  ticketTypeCreateSchema,
  ticketTypeParamsSchema,
  ticketTypeUpdateSchema,
  ticketValidationSchema,
  transferCreateSchema,
  transferTokenParamSchema,
  updateEntitlementHandler,
  updateTicketTypeHandler,
  validateRedemptionHandler,
  validateTicketHandler,
} from '../controllers/tickets.controller.js';

const router = express.Router();

// Event ticket types
router.get(
  '/events/:eventId/ticket-types',
  optionalAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(listTicketTypesHandler)
);
router.post(
  '/events/:eventId/ticket-types',
  requireAuth,
  validate({ params: eventIdParamSchema, body: ticketTypeCreateSchema }),
  asyncHandler(createTicketTypeHandler)
);
router.patch(
  '/events/:eventId/ticket-types/:ticketTypeId',
  requireAuth,
  validate({ params: ticketTypeParamsSchema, body: ticketTypeUpdateSchema }),
  asyncHandler(updateTicketTypeHandler)
);
router.delete(
  '/events/:eventId/ticket-types/:ticketTypeId',
  requireAuth,
  validate({ params: ticketTypeParamsSchema }),
  asyncHandler(deleteTicketTypeHandler)
);

// Event orders
router.post(
  '/events/:eventId/orders',
  requireAuth,
  validate({ params: eventIdParamSchema, body: orderCreateSchema }),
  asyncHandler(createOrderHandler)
);

// Event ticket admission & self check-in/out
router.post(
  '/events/:eventId/tickets/validate',
  requireAuth,
  validate({ params: eventIdParamSchema, body: ticketValidationSchema }),
  asyncHandler(validateTicketHandler)
);
router.post(
  '/events/:eventId/tickets/:ticketId/check-in',
  requireAuth,
  validate({ params: eventTicketParamsSchema, body: attendanceCheckInBodySchema }),
  asyncHandler(checkInHandler)
);
router.post(
  '/events/:eventId/tickets/:ticketId/check-out',
  requireAuth,
  validate({ params: eventTicketParamsSchema, body: optionalAttendanceCheckInBodySchema }),
  asyncHandler(checkOutHandler)
);

// Event entitlements & redemptions (static /validate before parameterized routes)
router.get(
  '/events/:eventId/entitlements',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(listEntitlementsHandler)
);
router.post(
  '/events/:eventId/entitlements',
  requireAuth,
  validate({ params: eventIdParamSchema, body: entitlementCreateSchema }),
  asyncHandler(createEntitlementHandler)
);
router.patch(
  '/events/:eventId/entitlements/:entitlementId',
  requireAuth,
  validate({ params: entitlementParamsSchema, body: entitlementUpdateSchema }),
  asyncHandler(updateEntitlementHandler)
);
router.post(
  '/events/:eventId/redemptions/validate',
  requireAuth,
  validate({ params: eventIdParamSchema, body: redemptionValidateSchema }),
  asyncHandler(validateRedemptionHandler)
);
router.get(
  '/events/:eventId/redemptions',
  requireAuth,
  validate({ params: eventIdParamSchema }),
  asyncHandler(listRedemptionsHandler)
);

// Static /tickets/* routes MUST come BEFORE /tickets/:ticketId
router.get('/tickets/me', requireAuth, asyncHandler(myTicketsHandler));
router.get(
  '/tickets/transfers/:token',
  validate({ params: transferTokenParamSchema }),
  asyncHandler(previewTransferHandler)
);
router.post(
  '/tickets/transfers/:token/claim',
  requireAuth,
  validate({ params: transferTokenParamSchema }),
  asyncHandler(claimTransferHandler)
);

// Parameterized /tickets/:ticketId routes
router.get(
  '/tickets/:ticketId',
  requireAuth,
  validate({ params: ticketIdParamSchema, query: ticketDetailQuerySchema }),
  asyncHandler(ticketDetailHandler)
);
router.post(
  '/tickets/:ticketId/transfers',
  requireAuth,
  validate({ params: ticketIdParamSchema, body: transferCreateSchema }),
  asyncHandler(startTransferHandler)
);
router.delete(
  '/tickets/:ticketId/transfers',
  requireAuth,
  validate({ params: ticketIdParamSchema }),
  asyncHandler(stopTransferHandler)
);
router.post(
  '/tickets/:ticketId/cancel',
  requireAuth,
  validate({ params: ticketIdParamSchema }),
  asyncHandler(cancelTicketHandler)
);
router.post(
  '/tickets/:ticketId/entitlements/:entitlementId/redemption',
  requireAuth,
  validate({ params: ticketEntitlementParamsSchema, body: optionalAttendanceCheckInBodySchema }),
  asyncHandler(redeemEntitlementHandler)
);

export default router;
