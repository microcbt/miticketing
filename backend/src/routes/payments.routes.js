import express from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { asyncHandler } from '../utils/http.js';
import {
  cancelCheckoutHandler,
  initializePaymentHandler,
  myRefundsHandler,
  paymentCancelSchema,
  paymentIdParamSchema,
  paymentInitializeSchema,
  paymentReferenceVerifySchema,
  paymentStatusHandler,
  paymentVerifySchema,
  providerNameParamSchema,
  reconcilePaymentHandler,
  reconcileRefundHandler,
  refundIdParamSchema,
  refundPaymentHandler,
  refundReconcileSchema,
  refundTicketHandler,
  ticketIdParamSchema,
  verifyPaymentHandler,
  verifyReferenceHandler,
  webhookHandler,
} from '../controllers/payments.controller.js';

const router = express.Router();

// Static/specific /payments/* routes MUST be registered BEFORE /payments/:paymentId
router.get('/payments/refunds/me', requireAuth, asyncHandler(myRefundsHandler));
router.post(
  '/payments/refunds/:refundId/reconcile',
  requireAuth,
  validate({ params: refundIdParamSchema, body: refundReconcileSchema }),
  asyncHandler(reconcileRefundHandler)
);
router.post(
  '/payments/initialize',
  requireAuth,
  validate({ body: paymentInitializeSchema }),
  asyncHandler(initializePaymentHandler)
);
router.post(
  '/payments/verify-reference',
  requireAuth,
  validate({ body: paymentReferenceVerifySchema }),
  asyncHandler(verifyReferenceHandler)
);
router.post(
  '/payments/cancel',
  requireAuth,
  validate({ body: paymentCancelSchema }),
  asyncHandler(cancelCheckoutHandler)
);
router.post(
  '/payments/verify',
  requireAuth,
  validate({ body: paymentVerifySchema }),
  asyncHandler(verifyPaymentHandler)
);
router.post(
  '/payments/tickets/:ticketId/refund',
  requireAuth,
  validate({ params: ticketIdParamSchema }),
  asyncHandler(refundTicketHandler)
);
router.post(
  '/payments/webhooks/:providerName',
  validate({ params: providerNameParamSchema }),
  asyncHandler(webhookHandler)
);

// Parameterized /payments/:paymentId routes
router.get(
  '/payments/:paymentId',
  requireAuth,
  validate({ params: paymentIdParamSchema }),
  asyncHandler(paymentStatusHandler)
);
router.post(
  '/payments/:paymentId/refund',
  requireAuth,
  validate({ params: paymentIdParamSchema }),
  asyncHandler(refundPaymentHandler)
);
router.post(
  '/payments/:paymentId/reconcile',
  requireAuth,
  validate({ params: paymentIdParamSchema }),
  asyncHandler(reconcilePaymentHandler)
);

export default router;
