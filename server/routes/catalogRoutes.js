import { Router } from 'express';
import {
  getCatalog,
  listProducts,
  getProduct,
  listCategories,
  createProduct,
  updateProduct,
  deleteProduct,
  reorderProducts,
  createCategory,
  updateCategory,
  deleteCategory,
  reorderCategories,
} from '../controllers/catalogController.js';
import { protect, requireRole } from '../middleware/auth.js';

const router = Router();

/* ── public reads: the storefront hydrates from these ── */
router.get('/', getCatalog);
router.get('/products', listProducts);
router.get('/products/:id', getProduct);
router.get('/categories', listCategories);

/* ── admin writes ──
   The literal /reorder routes are declared before /:id so that "reorder" is
   never read as an identifier. */
router.post('/products/reorder', protect, requireRole('admin'), reorderProducts);
router.post('/products', protect, requireRole('admin'), createProduct);
router.patch('/products/:id', protect, requireRole('admin'), updateProduct);
router.delete('/products/:id', protect, requireRole('admin'), deleteProduct);

router.post('/categories/reorder', protect, requireRole('admin'), reorderCategories);
router.post('/categories', protect, requireRole('admin'), createCategory);
router.patch('/categories/:id', protect, requireRole('admin'), updateCategory);
router.delete('/categories/:id', protect, requireRole('admin'), deleteCategory);

export default router;
