import { Router } from 'express';
import { SupplierController } from '../controllers/supplier.controller';
import { authenticateJWT } from '../middleware/auth.middleware';

const router = Router();
router.use(authenticateJWT);
router.get('/', SupplierController.list);
router.get('/next-code', SupplierController.getNextCode);
router.get('/payments', SupplierController.listPayments);
router.post('/', SupplierController.create);
router.put('/:id', SupplierController.update);
router.get('/:id', SupplierController.get);
router.get('/:id/entries', SupplierController.entries);
router.post('/:id/collections', SupplierController.collection);
router.post('/:id/payments', SupplierController.payment);
router.post('/:id/advance', SupplierController.giveAdvance);
router.delete('/collections/:collectionId', SupplierController.deleteCollection);
export default router;