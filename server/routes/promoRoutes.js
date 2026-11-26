import { Router } from 'express';
import { validatePromo, listPromos } from '../controllers/promoController.js';

const router = Router();

/* Both are public: the storefront shows the promo bar before anyone signs in.
   The discount is always recomputed server-side from the priced basket, so
   nothing here can be used to change what an order costs. */
router.get('/', listPromos);
router.post('/validate', validatePromo);

export default router;
