import { Router } from 'express';
import {
  register,
  login,
  logout,
  getMe,
  updateMe,
  changePassword,
} from '../controllers/authController.js';
import { protect } from '../middleware/auth.js';

const router = Router();

/* Public */
router.post('/register', register);
router.post('/login', login);
router.post('/logout', logout);

/* Authenticated */
router.get('/me', protect, getMe);
router.patch('/me', protect, updateMe);
router.post('/change-password', protect, changePassword);

export default router;
