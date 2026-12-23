import { Response, NextFunction } from 'express';
import { SaleService } from '../services/sale.service';
import { ApiResponse } from '../utils/apiResponse';
import { AuthenticatedRequest } from '../middleware/auth.middleware';
import { DashboardController } from './dashboard.controller';
import { prisma } from '../config/database';

export class SaleController {
  /**
   * POST /api/sales — Create walk_in | split | ledger sale
   */
  static async createSale(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const result = await SaleService.createSale(req.body, req.user?.userId);

      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      DashboardController.clearCache();

      const createdSale = result.data as any;
      if (createdSale?.customerId && (createdSale.saleType === 'ledger_monthly' || createdSale.saleType === 'ledger_daily')) {
        const firstItem = createdSale.items?.[0];
        await prisma.activityLog.create({
          data: {
            user: (req.user as any)?.username || (req.user as any)?.name || 'Admin',
            userRole: req.user?.role || 'USER',
            action: 'ADDED',
            module: 'MILK_LEDGER',
            entityId: String(createdSale.customerId),
            description: JSON.stringify({
              saleId: createdSale.id,
              date: new Date(createdSale.createdAt || Date.now()).toISOString().slice(0, 10),
              product: firstItem?.itemName || 'Milk',
              oldQty: Number(firstItem?.quantity ?? 0),
              oldRate: Number(firstItem?.unitPrice ?? 0),
              oldAmount: Number(createdSale.totalAmount ?? 0),
              newQty: Number(firstItem?.quantity ?? 0),
              newRate: Number(firstItem?.unitPrice ?? 0),
              newAmount: Number(createdSale.totalAmount ?? 0),
            }),
            status: 'SUCCESS',
          },
        }).catch(() => {});
      }

      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/sales — List sales with optional filters
   */
  static async listSales(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const {
        saleType,
        status,
        customerId,
        phone,
        fromDate,
        toDate,
        dateFrom,
        dateTo,
        includeAnalytics,
        page,
        limit
      } = req.query;

      const withAnalytics = includeAnalytics === 'true';

      const result = await SaleService.listSales(
        {
          saleType: saleType as string | undefined,
          status: status as string | undefined,
          customerId: customerId ? Number(customerId) : undefined,
          phone: phone as string | undefined,
          fromDate: fromDate as string | undefined,
          toDate: toDate as string | undefined,
          dateFrom: dateFrom as string | undefined,
          dateTo: dateTo as string | undefined,
          page: page ? Number(page) : undefined,
          limit: limit !== undefined ? Number(limit) : undefined
        },
        withAnalytics
      );

      return ApiResponse.success(
        res,
        withAnalytics ? 'Sales report fetched successfully' : 'Sales fetched successfully',
        result.data,
        200
      );
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/sales/:id — Single sale with items + payments
   */
  static async getSale(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid sale id.', 400);
      }

      const result = await SaleService.getSaleById(id);
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, 'Sale fetched successfully', result.data, 200);
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/sales/:id/settle — Settle a split sale's remaining due
   * Body: { paymentMethod: "cash" | "online" }
   */
  static async settleSale(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid sale id.', 400);
      }

      const { paymentMethod, amount } = req.body;
      const result = await SaleService.settleSplitSale(id, paymentMethod, amount);

      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      DashboardController.clearCache();
      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }

  static async updateSale(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return ApiResponse.error(res, 'Invalid sale ID', 400);
      }

      const quantity = Number(req.body?.quantity);
      const rate = Number(req.body?.rate);
      if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(rate) || rate < 0) {
        return ApiResponse.error(res, 'Valid quantity (> 0) and rate (>= 0) are required', 400);
      }

      const existing = await prisma.sale.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!existing) {
        return ApiResponse.error(res, 'Sale entry not found', 404);
      }

      const newTotal = Math.round(quantity * rate * 100) / 100;
      const paid = Number(existing.paidAmount || 0);
      const newRemaining = Math.max(0, Math.round((newTotal - paid) * 100) / 100);
      const newStatus = newRemaining <= 0 ? 'paid' : paid > 0 ? 'partial' : 'pending';

      const updated = await prisma.$transaction(async (tx) => {
        if (existing.items.length > 0) {
          await tx.saleItem.update({
            where: { id: existing.items[0].id },
            data: {
              quantity,
              unitPrice: rate,
              totalPrice: newTotal,
            },
          });
        }
        return tx.sale.update({
          where: { id },
          data: {
            totalAmount: newTotal,
            remainingBalance: newRemaining,
            status: newStatus,
          },
          include: { items: true },
        });
      });

      const oldItem = existing.items[0];
      const oldQty = oldItem ? Number(oldItem.quantity) : 0;
      const oldRate = oldItem ? Number(oldItem.unitPrice) : 0;
      const oldAmount = Number(existing.totalAmount || 0);
      const productName = oldItem?.itemName || 'Milk';

      if (existing.customerId) {
        await prisma.activityLog.create({
          data: {
            user: (req.user as any)?.username || (req.user as any)?.name || 'Admin',
            userRole: req.user?.role || 'USER',
            action: 'EDITED',
            module: 'MILK_LEDGER',
            entityId: String(existing.customerId),
            description: JSON.stringify({
              saleId: id,
              date: existing.createdAt.toISOString().slice(0, 10),
              product: productName,
              oldQty,
              oldRate,
              oldAmount,
              newQty: quantity,
              newRate: rate,
              newAmount: newTotal,
            }),
            status: 'SUCCESS',
          },
        });
      }

      DashboardController.clearCache();
      return ApiResponse.success(res, 'Sale entry updated', updated);
    } catch (error) {
      next(error);
    }
  }

  static async deleteSale(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return ApiResponse.error(res, 'Invalid sale ID', 400);
      }

      const existing = await prisma.sale.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!existing) {
        return ApiResponse.error(res, 'Sale entry not found', 404);
      }

      await prisma.$transaction(async (tx) => {
        await tx.saleItem.deleteMany({ where: { saleId: id } });
        await tx.payment.deleteMany({ where: { saleId: id } });
        await tx.sale.delete({ where: { id } });
      });

      const oldItem = existing.items[0];
      const oldQty = oldItem ? Number(oldItem.quantity) : 0;
      const oldRate = oldItem ? Number(oldItem.unitPrice) : 0;
      const oldAmount = Number(existing.totalAmount || 0);
      const productName = oldItem?.itemName || 'Milk';

      if (existing.customerId) {
        await prisma.activityLog.create({
          data: {
            user: (req.user as any)?.username || (req.user as any)?.name || 'Admin',
            userRole: req.user?.role || 'USER',
            action: 'DELETED',
            module: 'MILK_LEDGER',
            entityId: String(existing.customerId),
            description: JSON.stringify({
              saleId: id,
              date: existing.createdAt.toISOString().slice(0, 10),
              product: productName,
              oldQty,
              oldRate,
              oldAmount,
            }),
            status: 'SUCCESS',
          },
        });
      }

      DashboardController.clearCache();
      return ApiResponse.success(res, 'Sale entry deleted', { id });
    } catch (error) {
      next(error);
    }
  }

  static async getLedgerHistory(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const customerId = Number(req.params.customerId);
      if (!Number.isFinite(customerId) || customerId <= 0) {
        return ApiResponse.error(res, 'Invalid customer ID', 400);
      }

      const logs = await prisma.activityLog.findMany({
        where: {
          module: 'MILK_LEDGER',
          entityId: String(customerId),
        },
        orderBy: { timestamp: 'desc' },
        take: 100,
      });

      const history = logs.map((log) => {
        let parsed: any = {};
        try {
          parsed = JSON.parse(log.description);
        } catch {
          parsed = {};
        }
        return {
          id: String(log.id),
          action: log.action as 'EDITED' | 'DELETED',
          date: parsed.date || log.timestamp.toISOString().slice(0, 10),
          product: parsed.product || 'Milk',
          oldQty: Number(parsed.oldQty ?? 0),
          oldRate: Number(parsed.oldRate ?? 0),
          oldAmount: Number(parsed.oldAmount ?? 0),
          newQty: parsed.newQty !== undefined ? Number(parsed.newQty) : undefined,
          newRate: parsed.newRate !== undefined ? Number(parsed.newRate) : undefined,
          newAmount: parsed.newAmount !== undefined ? Number(parsed.newAmount) : undefined,
          changedBy: log.user,
          changedByRole: log.userRole,
          timestamp: log.timestamp.toISOString(),
        };
      });

      return ApiResponse.success(res, 'Ledger history fetched', history);
    } catch (error) {
      next(error);
    }
  }
}
