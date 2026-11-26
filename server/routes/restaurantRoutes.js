import { Router } from 'express';
import {
  listRestaurants,
  listCuisines,
  listFeatured,
  checkSector,
  getRestaurant,
  getMenu,
  getMenuByCategory,
  getMenuItem,
  updateRestaurant,
  createRestaurant,
  deleteRestaurant,
  setItemAvailability,
} from '../controllers/restaurantController.js';
import { protect, requireRole } from '../middleware/auth.js';

const router = Router();

/* Static segments must be declared before /:idOrSlug or they get swallowed. */
router.get('/cuisines', listCuisines);
router.get('/featured', listFeatured);
  router.get('/check-sector/:sector', checkSector);

router.route('/').get(listRestaurants);

router.get('/:idOrSlug', getRestaurant);
router.get('/:id/menu', getMenu);
router.get('/:id/menu/:category', getMenuByCategory);
router.get('/:id/menu-item/:itemId', getMenuItem);

/* Creating and deleting a restaurant is platform-level: a restaurant account
   must not be able to conjure a competitor, or remove one. */
router.post('/', protect, requireRole('admin'), createRestaurant);
router.delete('/:id', protect, requireRole('admin'), deleteRestaurant);

router.patch('/:id', protect, requireRole('admin', 'restaurant'), updateRestaurant);
router.patch(
  '/:id/items/:itemId/availability',
  protect,
  requireRole('admin', 'restaurant'),
  setItemAvailability
);

export default router;
