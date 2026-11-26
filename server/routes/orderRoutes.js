import { Router } from 'express';
import {
  quoteOrder,
  createOrder,
  listMyOrders,
  trackOrder,
  getOrder,
  updateOrderStatus,
  cancelOrder,
} from '../controllers/orderController.js';
import { protect, optionalAuth, requireRole } from '../middleware/auth.js';

const router = Router();

/* Static segments first — /track/:orderNumber and /quote must be matched
   before /:id, otherwise "track" would be read as an order id. */
router.post('/quote', optionalAuth, quoteOrder);
router.get('/track/:orderNumber', trackOrder);

router.route('/').post(optionalAuth, createOrder).get(protect, listMyOrders);

router.patch('/:id/status', protect, requireRole('admin', 'restaurant'), updateOrderStatus);
router.patch('/:id/cancel', protect, cancelOrder);
router.get('/:id', optionalAuth, getOrder);

export default router;
