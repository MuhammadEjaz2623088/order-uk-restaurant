import { Router } from 'express';
import {
  getSettings,
  getAdminSettings,
  updateSettings,
  resetSettings,
} from '../controllers/settingsController.js';
import { protect, requireRole } from '../middleware/auth.js';

const router = Router();

/**
 * Public: the storefront has to know the delivery fee, tax rate and site name
 * to render an honest total before anyone signs in. The public shape is a
 * projection — see toPublic() in the controller — and carries no internals.
 */
router.get('/', getSettings);

/* The full document, including bookkeeping, is for the dashboard only. */
router.get('/admin', protect, requireRole('admin'), getAdminSettings);
router.patch('/admin', protect, requireRole('admin'), updateSettings);
router.post('/admin/reset', protect, requireRole('admin'), resetSettings);

export default router;
