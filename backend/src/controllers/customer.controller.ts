import { Response, NextFunction } from 'express';
import { CustomerService } from '../services/customer.service';
import { ApiResponse } from '../utils/apiResponse';
import { AuthenticatedRequest } from '../middleware/auth.middleware';
import { DashboardController } from './dashboard.controller';

export class CustomerController {
  /**
   * POST /api/customers
   */
  static async createCustomer(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const result = await CustomerService.createCustomer(req.body);

      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }


  /**
   * GET /api/customers/summary — global stats for summary cards
   * Optional query: scope=ledger → Khata Ledger cards only
   */
  static async getSummary(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
      const fromDate = typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined;
      const toDate = typeof req.query.toDate === 'string' ? req.query.toDate : undefined;
      const result = await CustomerService.getCustomersSummary(scope, fromDate, toDate);
      return ApiResponse.success(res, 'Customer summary fetched successfully', result.data, 200);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/customers/collected-breakdown
   * Query: fromDate, toDate — returns per-customer payment totals for the period.
   */
  static async getCollectedBreakdown(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const fromDate = typeof req.query.fromDate === 'string' ? req.query.fromDate : undefined;
      const toDate = typeof req.query.toDate === 'string' ? req.query.toDate : undefined;
      const result = await CustomerService.getCollectedBreakdown(fromDate, toDate);
      return ApiResponse.success(res, 'Collected breakdown fetched', result.data, 200);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/customers
   * Query: search, dues, duesStatus, customerType, status, fromDate, toDate
   */
  static async listCustomers(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const { status, customerType, search, dues, duesStatus, fromDate, toDate } = req.query;
      const duesFlag =
        typeof dues === 'string' &&
        ['true', '1', 'yes'].includes(dues.toLowerCase());

      const result = await CustomerService.listCustomers({
        status: status as string | undefined,
        customerType: customerType as string | undefined,
        search: search as string | undefined,
        dues: duesFlag,
        duesStatus: duesStatus as string | undefined,
        fromDate: typeof fromDate === 'string' ? fromDate : undefined,
        toDate: typeof toDate === 'string' ? toDate : undefined
      });

      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, 'Customers fetched successfully', result.data, 200);
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/customers/:id — soft delete (inactive)
   */
  static async deleteCustomer(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const result = await CustomerService.deleteCustomer(id);
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }


  /**
   * GET /api/customers/:id
   */
  static async getCustomer(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const result = await CustomerService.getCustomerById(id);
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, 'Customer fetched successfully', result.data, 200);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PUT /api/customers/:id
   */
  static async updateCustomer(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const result = await CustomerService.updateCustomer(id, req.body);
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }


  /**
   * PATCH /api/customers/:id/status
   * Body: { status: "active" | "inactive" }
   */
  static async updateStatus(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const { status } = req.body;
      if (!status) {
        return ApiResponse.error(res, 'status is required.', 400);
      }

      const result = await CustomerService.updateCustomerStatus(id, status);
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }


  /**
   * GET /api/customers/:id/dues
   */
  static async getDues(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const result = await CustomerService.getCustomerDues(id);
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, 'Customer dues fetched successfully', result.data, 200);
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/customers/:id/settle-all
   * Body: { paymentMethod: "cash" | "online" }
   * Clears ALL pending/partial sales for the customer.
   */
  static async settleAll(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const { paymentMethod, amount, discount } = req.body;
      const result = await CustomerService.settleAllDues(id, paymentMethod, amount, discount);

      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      DashboardController.clearCache();
      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }


  /**
   * POST /api/customers/:id/advance
   * Body: { paymentMethod: "cash" | "online", amount: number, notes?: string }
   */
  static async receiveAdvance(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const { paymentMethod, amount, notes } = req.body;
      const result = await CustomerService.receiveAdvance(
        id,
        paymentMethod,
        Number(amount),
        notes,
        req.user?.userId
      );

      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      DashboardController.clearCache();
      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/customers/:id/payment-reminder
   * Body: { paymentReminder: boolean }
   */
  static async updatePaymentReminder(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const id = Number(req.params.id);
      if (!id || Number.isNaN(id)) {
        return ApiResponse.error(res, 'Invalid customer id.', 400);
      }

      const { paymentReminder } = req.body;
      const result = await CustomerService.updatePaymentReminder(id, Boolean(paymentReminder));
      if (!result.success) {
        return ApiResponse.error(res, result.message!, result.statusCode);
      }

      return ApiResponse.success(res, result.message!, result.data, result.statusCode);
    } catch (error) {
      next(error);
    }
  }
}
