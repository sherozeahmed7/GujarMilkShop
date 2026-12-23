import crypto from 'crypto';
import { Request, Response } from 'express';
import { getNeonPool } from '../config/neonDb';
import { claimEventUuid, ensurePermanentReplayGuard } from '../services/neonIdempotency.service';
import { ensureNeonSchema } from '../services/neonSchemaInit.service';
import { autoHealSyncForeignKeyError, isSyncConnectionError } from '../services/schemaAutoHealer.service';

const TABLE_MAP: Record<string, string> = {
  User: 'users',
  Supplier: 'suppliers',
  InventoryProduct: 'inventory_products',
  DailyRate: 'daily_rates',
  Customer: 'customers',
  Shift: 'shifts',
  SupplierCollection: 'supplier_collections',
  SupplierPayment: 'supplier_payments',
  Sale: 'sales',
  SaleItem: 'sale_items',
  Payment: 'payments',
  Expense: 'expenses',
  ExpensePayment: 'expense_payments',
  InventoryMovement: 'inventory_movements',
  ButterGheeConversion: 'butter_ghee_conversions',
  MilkProductDailyStock: 'milk_product_daily_stocks',
  Return: 'returns',
  ReturnItem: 'return_items',
  AuditRecord: 'audit_records',
  CashPerson: 'cash_persons',
  CashbookTransaction: 'cashbook_transactions',
  ActivityLog: 'activity_logs',
  AdvanceTransaction: 'advance_transactions',
};

const ALLOWED_COLUMNS: Record<string, Set<string>> = {
  User: new Set(['name', 'email', 'password', 'role', 'status', 'assigned_screens', 'created_at', 'updated_at']),
  Supplier: new Set([
    'name', 'code', 'phone', 'default_rate', 'cow_rate', 'buffalo_rate', 'cycle_type',
    'is_active', 'guaranteed_advance', 'created_at', 'updated_at',
  ]),
  InventoryProduct: new Set([
    'code', 'name', 'description', 'category', 'unit', 'tax', 'sell_price', 'low_stock_threshold',
    'is_active', 'is_locked', 'created_at', 'updated_at',
  ]),
  DailyRate: new Set([
    'milk_rate', 'yogurt_rate', 'lassi_rate', 'butter_rate', 'ghee_rate',
    'updated_by_role', 'date', 'created_at',
  ]),
  Customer: new Set([
    'name', 'phone', 'address', 'customer_type', 'status', 'custom_milk_rate', 'custom_yogurt_rate',
    'payment_reminder', 'created_at', 'updated_at',
  ]),
  Shift: new Set([
    'shift_date', 'opened_by_uuid', 'closed_by_uuid', 'opened_at', 'closed_at',
    'opening_cash', 'opening_notes', 'expected_cash', 'counted_cash', 'difference',
    'difference_status', 'closing_notes', 'status', 'created_at', 'updated_at',
  ]),
  SupplierCollection: new Set([
    'supplier_uuid', 'date', 'shift', 'milk_type', 'quantity', 'rate', 'amount',
    'notes', 'created_by_uuid', 'created_at', 'updated_at',
  ]),
  SupplierPayment: new Set([
    'supplier_uuid', 'shift_uuid', 'date', 'amount', 'method', 'notes', 'created_by_uuid', 'created_at',
  ]),
  Sale: new Set([
    'sale_type', 'customer_uuid', 'customer_name', 'customer_phone', 'total_amount',
    'paid_amount', 'discount_amount', 'remaining_balance', 'status', 'token_number', 'created_at', 'updated_at',
  ]),
  SaleItem: new Set([
    'sale_uuid', 'item_name', 'quantity', 'unit_price', 'total_price', 'created_at',
  ]),
  Payment: new Set(['sale_uuid', 'method', 'amount', 'status', 'created_at']),
  Expense: new Set([
    'date', 'category', 'description', 'quantity', 'unit_cost', 'gross_loss',
    'sold_recovery', 'net_expense', 'amount', 'paid_amount', 'remaining', 'reason',
    'added_by', 'expense_type', 'created_at', 'updated_at',
  ]),
  ExpensePayment: new Set([
    'expense_uuid', 'shift_uuid', 'amount', 'date', 'added_by', 'created_at',
  ]),
  InventoryMovement: new Set([
    'product_uuid', 'quantity', 'movement_type', 'source', 'reference', 'unit_cost',
    'supplier_uuid', 'shift_uuid', 'user_uuid', 'date', 'created_at',
  ]),
  ButterGheeConversion: new Set([
    'date', 'butter_used', 'ghee_produced', 'notes', 'created_at',
  ]),
  MilkProductDailyStock: new Set([
    'date', 'milk_total', 'lassi_produced', 'lassi_sold', 'lassi_remaining',
    'butter_opening', 'butter_produced', 'butter_sold', 'butter_converted', 'butter_closing',
    'ghee_opening', 'ghee_produced', 'ghee_sold', 'ghee_closing', 'created_at', 'updated_at',
  ]),
  Return: new Set([
    'sale_uuid', 'bill_number', 'date', 'customer', 'return_type', 'refund_amount',
    'payment_method', 'reason', 'status', 'processed_by', 'created_at', 'updated_at',
  ]),
  ReturnItem: new Set([
    'return_uuid', 'item_id', 'name', 'return_qty', 'unit_price', 'refund_amount',
  ]),
  AuditRecord: new Set([
    'audit_date', 'executed_at', 'total_pos_bills', 'collected_receipts', 'matched',
    'missing', 'extra', 'duplicates', 'status', 'notes', 'audited_by', 'created_at',
  ]),
  CashPerson: new Set([
    'name', 'phone', 'address', 'type', 'description', 'opening_balance', 'customer_type', 'status', 'created_at', 'updated_at',
  ]),
  CashbookTransaction: new Set([
    'cash_person_uuid', 'cash_person_name', 'transaction_type', 'amount', 'description', 'date', 'created_by', 'created_at',
  ]),
  ActivityLog: new Set([
    'timestamp', 'user', 'user_role', 'action', 'module', 'description', 'entity_id', 'ip', 'status', 'created_at', 'updated_at',
  ]),
  AdvanceTransaction: new Set([
    'party_type', 'customer_uuid', 'supplier_uuid', 'transaction_type', 'amount', 'method',
    'date', 'sale_uuid', 'shift_uuid', 'notes', 'created_by_uuid', 'created_at',
  ]),
};

function toSnake(key: string): string {
  return key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function sanitizePayload(entityType: string, rawPayload: Record<string, any>): Record<string, any> {
  const allowed = ALLOWED_COLUMNS[entityType];
  const out: Record<string, any> = {};

  for (const [key, value] of Object.entries(rawPayload)) {
    const snakeKey = key.includes('_') ? key : toSnake(key);
    if (snakeKey.endsWith('_id') && snakeKey !== 'device_id' && snakeKey !== 'local_id' && snakeKey !== 'item_id') {
      continue;
    }
    if (allowed && !allowed.has(snakeKey)) {
      continue;
    }
    out[snakeKey] = value;
  }
  return out;
}

/** 
 * Tries to find an existing entity deterministically. 
 * Resolves by Mapping Identity -> Cloud UUID -> Business Key.
 * Returns { id: string } or null.
 */
async function resolveEntity(client: any, entityType: string, cloudUuid: string, deviceId: string, localId: number, payloadObj: any): Promise<string | null> {
  const table = TABLE_MAP[entityType];

  // 1. Try mapping identity (device_id, local_id)
  const mapRes = await client.query(`SELECT id FROM ${table} WHERE device_id=$1 AND local_id=$2 FOR UPDATE`, [deviceId, localId]);
  let mappedId: string | null = null;
  if (mapRes.rowCount && mapRes.rowCount > 0) {
    mappedId = mapRes.rows[0].id;
  }

  // 2. Try incoming cloud UUID
  const uuidRes = await client.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [cloudUuid]);
  let incomingUuidId: string | null = null;
  if (uuidRes.rowCount && uuidRes.rowCount > 0) {
    incomingUuidId = uuidRes.rows[0].id;
  }

  // 3. Try Business Key
  let bkId: string | null = null;
  if (entityType === 'InventoryProduct' && payloadObj.code) {
    const bkRes = await client.query(`SELECT id FROM ${table} WHERE code=$1 FOR UPDATE`, [payloadObj.code]);
    if (bkRes.rowCount && bkRes.rowCount > 0) bkId = bkRes.rows[0].id;
  } else if (entityType === 'Supplier' && payloadObj.code) {
    const bkRes = await client.query(`SELECT id FROM ${table} WHERE code=$1 FOR UPDATE`, [payloadObj.code]);
    if (bkRes.rowCount && bkRes.rowCount > 0) bkId = bkRes.rows[0].id;
  } else if (entityType === 'User' && payloadObj.email) {
    const bkRes = await client.query(`SELECT id FROM ${table} WHERE email=$1 FOR UPDATE`, [payloadObj.email]);
    if (bkRes.rowCount && bkRes.rowCount > 0) bkId = bkRes.rows[0].id;
  } else if (entityType === 'MilkProductDailyStock' && payloadObj.date) {
    const bkRes = await client.query(`SELECT id FROM ${table} WHERE device_id=$1 AND date=$2::timestamp FOR UPDATE`, [deviceId, payloadObj.date]);
    if (bkRes.rowCount && bkRes.rowCount > 0) bkId = bkRes.rows[0].id;
  } else if (entityType === 'Customer' && payloadObj.customer_type === 'walk_in') {
    const bkRes = await client.query(
      `SELECT id FROM customers WHERE customer_type='walk_in' FOR UPDATE`
    );
    if (bkRes.rowCount && bkRes.rowCount > 0) bkId = bkRes.rows[0].id;
  }

  // Identity Conflict Check
  const foundIds = new Set([mappedId, incomingUuidId, bkId].filter(Boolean));
  if (foundIds.size > 1) {
    const hasTrueBusinessKey =
      entityType === 'InventoryProduct' ||
      entityType === 'Supplier' ||
      entityType === 'User' ||
      entityType === 'MilkProductDailyStock' ||
      (entityType === 'Customer' && payloadObj.customer_type === 'walk_in');

    if (hasTrueBusinessKey && bkId) {
      // If mappedId exists and is different from bkId, mappedId was a placeholder or duplicate.
      // Re-point child foreign keys and clean up the stale row so unique constraints are never violated.
      if (mappedId && mappedId !== bkId) {
        console.warn(`[SyncBatch] Business key reconciliation: ${entityType} mapped ID ${mappedId} differs from unique BK record ${bkId}. Re-pointing references to ${bkId}.`);
        try {
          if (entityType === 'User') {
            await client.query(`UPDATE shifts SET opened_by_uuid=$1 WHERE opened_by_uuid=$2`, [bkId, mappedId]);
            await client.query(`UPDATE shifts SET closed_by_uuid=$1 WHERE closed_by_uuid=$2`, [bkId, mappedId]);
            await client.query(`UPDATE inventory_movements SET user_uuid=$1 WHERE user_uuid=$2`, [bkId, mappedId]);
            await client.query(`UPDATE supplier_collections SET created_by_uuid=$1 WHERE created_by_uuid=$2`, [bkId, mappedId]);
            await client.query(`UPDATE supplier_payments SET created_by_uuid=$1 WHERE created_by_uuid=$2`, [bkId, mappedId]);
            await client.query(`DELETE FROM users WHERE id=$1`, [mappedId]);
          } else if (entityType === 'InventoryProduct') {
            await client.query(`UPDATE inventory_movements SET product_uuid=$1 WHERE product_uuid=$2`, [bkId, mappedId]);
            await client.query(`DELETE FROM inventory_products WHERE id=$1`, [mappedId]);
          } else if (entityType === 'Supplier') {
            await client.query(`UPDATE supplier_collections SET supplier_uuid=$1 WHERE supplier_uuid=$2`, [bkId, mappedId]);
            await client.query(`UPDATE supplier_payments SET supplier_uuid=$1 WHERE supplier_uuid=$2`, [bkId, mappedId]);
            await client.query(`UPDATE inventory_movements SET supplier_uuid=$1 WHERE supplier_uuid=$2`, [bkId, mappedId]);
            await client.query(`DELETE FROM suppliers WHERE id=$1`, [mappedId]);
          } else if (entityType === 'Customer' && payloadObj.customer_type === 'walk_in') {
            await client.query(`UPDATE sales SET customer_uuid=$1 WHERE customer_uuid=$2`, [bkId, mappedId]);
            await client.query(`DELETE FROM customers WHERE id=$1`, [mappedId]);
          }
        } catch (mergeErr: any) {
          console.warn(`[SyncBatch] Notice during ${entityType} merge:`, mergeErr.message);
        }
      }
      return bkId;
    }

    // Strict conflict: if mappedId is present and disagrees on non-BK entities, throw guard
    if (mappedId && (incomingUuidId || bkId) && mappedId !== incomingUuidId && mappedId !== bkId) {
      throw new Error(`IDENTITY CONFLICT: Mapped ID ${mappedId}, Incoming UUID ${incomingUuidId}, Business Key ID ${bkId} resolve to different records. Manual intervention required.`);
    }

    if (!mappedId && bkId && incomingUuidId && bkId !== incomingUuidId) {
      if (hasTrueBusinessKey) {
        return bkId;
      }
      throw new Error(`IDENTITY CONFLICT: Mapped ID ${mappedId}, Incoming UUID ${incomingUuidId}, Business Key ID ${bkId} resolve to different records. Manual intervention required.`);
    }
  }

  if (mappedId) return mappedId;
  if (incomingUuidId) return incomingUuidId;
  if (bkId) return bkId;

  return null;
}

export const syncBatch = async (req: Request, res: Response): Promise<void> => {
  const { batchId, payloads } = req.body;

  if (batchId === undefined || !Array.isArray(payloads)) {
    res.status(400).json({ error: 'Invalid batch request payload.' });
    return;
  }

  const pool = getNeonPool();
  let client: any;
  try {
    client = await pool.connect();
  } catch (connErr: any) {
    console.warn(`[Sync API] Batch ${batchId}: Cloud DB unreachable (${connErr?.message || connErr}). Will retry automatically.`);
    res.status(503).json({
      status: 'error',
      batchId,
      error: connErr?.message || 'Cloud database unreachable',
      retryable: true,
    });
    return;
  }

  let connectionLost = false;
  const onClientError = (err: any) => {
    connectionLost = true;
    console.warn(`[Sync API] Active client connection error in batch ${batchId}:`, err?.message || err);
  };
  client.on('error', onClientError);

  const results: any[] = [];

  try {
    await ensureNeonSchema();
    await ensurePermanentReplayGuard(client);

    for (let idx = 0; idx < payloads.length; idx++) {
      const item = payloads[idx];
      const { eventUuid, cloudUuid, entityType, deviceId, localId, operation, payload } = item;

      if (connectionLost) {
        results.push({
          eventUuid,
          status: 'FAILED',
          error: 'Cloud connection lost mid-batch; will retry',
          retryable: true,
        });
        continue;
      }

      try {
        if (!eventUuid || !cloudUuid || !entityType || !deviceId || !operation) {
          throw new Error('Malformed payload item: missing required fields');
        }

        // Ensure clean transaction state for this event
        try {
          await client.query('ROLLBACK');
        } catch {}
        await client.query('BEGIN');

        // Permanent compact claim protects against duplicates even after the
        // larger idempotency_log metadata row is retention-cleaned.
        const claimed = await claimEventUuid(client, eventUuid);
        if (!claimed) {
          await client.query('COMMIT');
          results.push({ eventUuid, status: 'SYNCED', message: 'Skipped (already processed)' });
          continue;
        }

        // Replay protection is permanently handled by processed_event_keys (claimed above)

        const rawPayload = typeof payload === 'string' ? JSON.parse(payload) : payload || {};
        const payloadObj = sanitizePayload(entityType, rawPayload);

        // Provision missing required FKs safely (for CREATE, UPSERT, and UPDATE — UPDATE can fall back to INSERT if row is missing in cloud)
        if (operation === 'CREATE' || operation === 'UPSERT' || operation === 'UPDATE') {
          if (entityType === 'SaleItem' && !payloadObj.sale_uuid) throw new Error('SaleItem missing sale_uuid');
          if (entityType === 'Payment' && !payloadObj.sale_uuid) throw new Error('Payment missing sale_uuid');
          if (entityType === 'InventoryMovement') {
            if (!payloadObj.product_uuid) throw new Error('InventoryMovement missing product_uuid');

            // Auto-provision product
            let pCheck = await client.query('SELECT id FROM inventory_products WHERE id=$1', [payloadObj.product_uuid]);
            if (pCheck.rowCount === 0) {
              const productCode = rawPayload.productCode || rawPayload.name;
              const fallback = await client.query(
                `SELECT id FROM inventory_products WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 OR ($3::text IS NOT NULL AND code=$3::text) LIMIT 1`,
                [deviceId, rawPayload.productId || 1, productCode || null]
              );
              if (fallback.rowCount && fallback.rowCount > 0) {
                payloadObj.product_uuid = fallback.rows[0].id;
              } else {
                let pSuccess = false;
                for (let pTry = 0; pTry < 3 && !pSuccess; pTry++) {
                  try {
                    await client.query('SAVEPOINT prov_p');
                    const insertRes = await client.query(
                      `INSERT INTO inventory_products (id, device_id, local_id, code, name, unit, category, tax, low_stock_threshold, is_active, is_locked)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
                      [
                        payloadObj.product_uuid, deviceId, rawPayload.productId || 1,
                        productCode || `PRODUCT_${deviceId.slice(0, 4)}_${rawPayload.productId || 1}`,
                        rawPayload.productName || productCode || 'Milk', 'kg', 'Dairy', 'Exempt', 10, true, true,
                      ]
                    );
                    if (insertRes.rowCount && insertRes.rowCount > 0) payloadObj.product_uuid = insertRes.rows[0].id;
                    await client.query('RELEASE SAVEPOINT prov_p');
                    pSuccess = true;
                  } catch (e: any) {
                    await client.query('ROLLBACK TO SAVEPOINT prov_p');
                    if (e.code === '23505') {
                      // Concurrent creation caught. Resolve it.
                      const fb2 = await client.query(`SELECT id FROM inventory_products WHERE code=$1 OR (device_id=$2 AND local_id=$3) LIMIT 1`, [productCode || null, deviceId, rawPayload.productId || 1]);
                      if (fb2.rowCount && fb2.rowCount > 0) {
                        payloadObj.product_uuid = fb2.rows[0].id;
                        pSuccess = true;
                      }
                    } else throw e;
                  }
                }
              }
            }
          }

          // Auto-provision & resolve user FKs (user_uuid, opened_by_uuid, closed_by_uuid, created_by_uuid)
          const userFields = ['user_uuid', 'opened_by_uuid', 'closed_by_uuid', 'created_by_uuid'];
          for (const uField of userFields) {
            if (payloadObj[uField]) {
              try {
                let uCheck = await client.query('SELECT id FROM users WHERE id=$1', [payloadObj[uField]]);
                if (uCheck.rowCount && uCheck.rowCount > 0) {
                  payloadObj[uField] = uCheck.rows[0].id;
                  continue;
                }

                // Determine target local ID from rawPayload
                let targetLocalId: number | null = null;
                if (uField === 'opened_by_uuid') {
                  targetLocalId = Number(rawPayload.openedById ?? (typeof rawPayload.openedBy === 'number' ? rawPayload.openedBy : rawPayload.openedBy?.id) ?? rawPayload.userId) || null;
                } else if (uField === 'closed_by_uuid') {
                  targetLocalId = Number(rawPayload.closedById ?? (typeof rawPayload.closedBy === 'number' ? rawPayload.closedBy : rawPayload.closedBy?.id)) || null;
                } else if (uField === 'created_by_uuid') {
                  targetLocalId = Number(rawPayload.createdById ?? (typeof rawPayload.createdBy === 'number' ? rawPayload.createdBy : rawPayload.createdBy?.id) ?? rawPayload.userId) || null;
                } else {
                  targetLocalId = Number(rawPayload.userId ?? (typeof rawPayload.user === 'number' ? rawPayload.user : rawPayload.user?.id)) || null;
                }

                // Try finding by device_id + local_id or local_id
                if (targetLocalId) {
                  const uFallback = await client.query(
                    'SELECT id FROM users WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1',
                    [deviceId, targetLocalId]
                  );
                  if (uFallback.rowCount && uFallback.rowCount > 0) {
                    payloadObj[uField] = uFallback.rows[0].id;
                    continue;
                  }
                }

                // Try provisioning the user in Neon
                let uSuccess = false;
                for (let uTry = 0; uTry < 3 && !uSuccess; uTry++) {
                  try {
                    await client.query('SAVEPOINT prov_u');
                    const maxLocalRes = await client.query(
                      'SELECT COALESCE(MAX(local_id), 0) + 1 AS next_id FROM users WHERE device_id=$1',
                      [deviceId]
                    );
                    const safeLocalId = targetLocalId || Number(maxLocalRes.rows[0]?.next_id) || 1;
                    const safeEmail = `placeholder_${String(payloadObj[uField]).replace(/-/g, '').slice(0, 12)}_${safeLocalId}@local.invalid`;
                    const safeName = rawPayload.userName || rawPayload.createdByName || rawPayload.openedByName || (typeof rawPayload.openedBy === 'string' ? rawPayload.openedBy : null) || `User ${safeLocalId}`;

                    const uInsertRes = await client.query(
                      `INSERT INTO users (id, device_id, local_id, name, email, password, role, status)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                       ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
                       RETURNING id`,
                      [
                        payloadObj[uField], deviceId, safeLocalId,
                        safeName, safeEmail, 'placeholder', rawPayload.userRole || 'cashier', 'active'
                      ]
                    );
                    if (uInsertRes.rowCount && uInsertRes.rowCount > 0) {
                      payloadObj[uField] = uInsertRes.rows[0].id;
                      uSuccess = true;
                    }
                    await client.query('RELEASE SAVEPOINT prov_u');
                  } catch (e: any) {
                    await client.query('ROLLBACK TO SAVEPOINT prov_u');
                    if (e.code === '23505') {
                      const fb2 = await client.query(
                        'SELECT id FROM users WHERE (device_id=$1 AND local_id=$2) OR id=$3 LIMIT 1',
                        [deviceId, targetLocalId || 1, payloadObj[uField]]
                      );
                      if (fb2.rowCount && fb2.rowCount > 0) {
                        payloadObj[uField] = fb2.rows[0].id;
                        uSuccess = true;
                      }
                    }
                  }
                }

                // Safety net: verify resolved user exists, or map to first active user in Neon
                if (!uSuccess) {
                  const checkAgain = await client.query('SELECT id FROM users WHERE id=$1', [payloadObj[uField]]);
                  if (checkAgain.rowCount === 0) {
                    const fallbackUser = await client.query("SELECT id FROM users WHERE status='active' ORDER BY created_at ASC LIMIT 1");
                    if (fallbackUser.rowCount && fallbackUser.rowCount > 0) {
                      payloadObj[uField] = fallbackUser.rows[0].id;
                    } else if (uField === 'closed_by_uuid') {
                      delete payloadObj[uField];
                    }
                  }
                }
              } catch (uErr) {
                console.warn(`[Sync] Warning resolving ${uField} for ${entityType} ${cloudUuid}:`, uErr);
                try {
                  const fallbackUser = await client.query("SELECT id FROM users ORDER BY created_at ASC LIMIT 1");
                  if (fallbackUser.rowCount && fallbackUser.rowCount > 0) {
                    payloadObj[uField] = fallbackUser.rows[0].id;
                  } else {
                    delete payloadObj[uField];
                  }
                } catch { }
              }
            }
          }

          // Auto-resolve shift_uuid — the shift may have been reconciled to a different UUID in Neon
          if (payloadObj.shift_uuid) {
            const sCheck = await client.query('SELECT id FROM shifts WHERE id=$1', [payloadObj.shift_uuid]);
            if (sCheck.rowCount === 0) {
              // Shift doesn't exist at that UUID — find it by device_id+local_id (the shift's local integer id)
              const sLocalId = rawPayload.shiftId || rawPayload.shiftLocalId || null;
              let sResolved = false;
              if (sLocalId) {
                const sFallback = await client.query(
                  'SELECT id FROM shifts WHERE device_id=$1 AND local_id=$2 LIMIT 1',
                  [deviceId, sLocalId]
                );
                if (sFallback.rowCount && sFallback.rowCount > 0) {
                  payloadObj.shift_uuid = sFallback.rows[0].id;
                  sResolved = true;
                }
              }
              if (!sResolved) {
                // Last resort: find any open shift on the same date for this device
                const shiftDate = rawPayload.date ? rawPayload.date.slice(0, 10) : null;
                if (shiftDate) {
                  const sDateFallback = await client.query(
                    `SELECT id FROM shifts WHERE shift_date=$1 ORDER BY created_at DESC LIMIT 1`,
                    [shiftDate]
                  );
                  if (sDateFallback.rowCount && sDateFallback.rowCount > 0) {
                    payloadObj.shift_uuid = sDateFallback.rows[0].id;
                    sResolved = true;
                  }
                }
              }
              if (!sResolved) {
                // Cannot resolve — clear it to avoid FK violation (movement still records product/quantity correctly)
                console.warn(`[Sync] ${entityType} ${cloudUuid}: could not resolve shift_uuid ${rawPayload.shiftUuid}, clearing it.`);
                delete payloadObj.shift_uuid;
              }
            }
          }

          // Resolve supplier_uuid FK if needed
          if (entityType === 'Supplier') {
            // Suppliers don't have supplier_uuid column; eliminate if present in payloadObj
            delete payloadObj.supplier_uuid;
          } else if (payloadObj.supplier_uuid) {
            const supCheck = await client.query('SELECT id FROM suppliers WHERE id=$1', [payloadObj.supplier_uuid]);
            if (supCheck.rowCount === 0) {
              const supLocalId = rawPayload.supplierId || rawPayload.supplierLocalId;
              const supCode = rawPayload.supplierCode || rawPayload.code;
              let supResolved = false;
              if (supLocalId) {
                const supFallback = await client.query('SELECT id FROM suppliers WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1', [deviceId, supLocalId]);
                if (supFallback.rowCount && supFallback.rowCount > 0) {
                  payloadObj.supplier_uuid = supFallback.rows[0].id;
                  supResolved = true;
                }
              }
              if (!supResolved && supCode) {
                const supCodeFallback = await client.query('SELECT id FROM suppliers WHERE code=$1 LIMIT 1', [supCode]);
                if (supCodeFallback.rowCount && supCodeFallback.rowCount > 0) {
                  payloadObj.supplier_uuid = supCodeFallback.rows[0].id;
                  supResolved = true;
                }
              }

              // If still not found in Neon, auto-provision the supplier placeholder
              if (!supResolved) {
                try {
                  await client.query('SAVEPOINT prov_sup');
                  const supName = rawPayload.supplierName || rawPayload.supplier || `Supplier ${supLocalId || 1}`;
                  const codeToUse = supCode || `SUP_${deviceId.slice(0, 4)}_${supLocalId || 1}`;
                  const provSup = await client.query(
                    `INSERT INTO suppliers (id, device_id, local_id, name, code, is_active)
                     VALUES ($1, $2, $3, $4, $5, true)
                     ON CONFLICT (id) DO NOTHING
                     RETURNING id`,
                    [payloadObj.supplier_uuid, deviceId, supLocalId || 1, supName, codeToUse]
                  );
                  if (provSup.rowCount && provSup.rowCount > 0) {
                    payloadObj.supplier_uuid = provSup.rows[0].id;
                    supResolved = true;
                  }
                  await client.query('RELEASE SAVEPOINT prov_sup');
                } catch {
                  try { await client.query('ROLLBACK TO SAVEPOINT prov_sup'); } catch {}
                  // If concurrent provision or UNIQUE (device_id, local_id) / code collided, re-query by id, local_id, code, or any supplier
                  const fbSup = await client.query(
                    `SELECT id FROM suppliers
                     WHERE id=$1
                        OR (device_id=$2 AND local_id=$3)
                        OR ($4::text IS NOT NULL AND code=$4::text)
                     LIMIT 1`,
                    [payloadObj.supplier_uuid, deviceId, supLocalId || 1, supCode || null]
                  );
                  if (fbSup.rowCount && fbSup.rowCount > 0) {
                    payloadObj.supplier_uuid = fbSup.rows[0].id;
                    supResolved = true;
                  }
                }
              }
              // Final guarantee for supplier_uuid on SupplierCollection/SupplierPayment: never leave a dangling UUID
              if (!supResolved && (entityType === 'SupplierCollection' || entityType === 'SupplierPayment')) {
                const anySup = await client.query('SELECT id FROM suppliers ORDER BY created_at ASC LIMIT 1');
                if (anySup.rowCount && anySup.rowCount > 0) {
                  payloadObj.supplier_uuid = anySup.rows[0].id;
                  supResolved = true;
                } else {
                  delete payloadObj.supplier_uuid;
                }
              }
            }
          } else {
            // If missing supplier_uuid, try resolving from rawPayload.supplierId or rawPayload.supplierCode
            const supLocalId = rawPayload.supplierId || rawPayload.supplierLocalId;
            const supCode = rawPayload.supplierCode || rawPayload.code;
            if (supLocalId) {
              const supFallback = await client.query('SELECT id FROM suppliers WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1', [deviceId, supLocalId]);
              if (supFallback.rowCount && supFallback.rowCount > 0) {
                payloadObj.supplier_uuid = supFallback.rows[0].id;
              }
            } else if (supCode) {
              const supCodeFallback = await client.query('SELECT id FROM suppliers WHERE code=$1 LIMIT 1', [supCode]);
              if (supCodeFallback.rowCount && supCodeFallback.rowCount > 0) {
                payloadObj.supplier_uuid = supCodeFallback.rows[0].id;
              }
            }

            // If still missing but this is SupplierCollection/SupplierPayment, map to primary supplier or auto-provision
            if (!payloadObj.supplier_uuid && (entityType === 'SupplierCollection' || entityType === 'SupplierPayment')) {
              const supLocalId = rawPayload.supplierId || rawPayload.supplierLocalId || rawPayload.supplier_id || 1;
              const supName = rawPayload.supplierName || rawPayload.supplier || `Supplier ${supLocalId}`;
              const supCode = rawPayload.supplierCode || rawPayload.code || `SUP_${deviceId.slice(0, 4)}_${supLocalId}`;
              
              // First try checking if any supplier exists with this local_id or code
              const supFb = await client.query('SELECT id FROM suppliers WHERE (device_id=$1 AND local_id=$2) OR code=$3 LIMIT 1', [deviceId, supLocalId, supCode]);
              if (supFb.rowCount && supFb.rowCount > 0) {
                payloadObj.supplier_uuid = supFb.rows[0].id;
              } else {
                // Otherwise query first supplier or auto-provision a new supplier record
                const firstSup = await client.query('SELECT id FROM suppliers ORDER BY created_at ASC LIMIT 1');
                if (firstSup.rowCount && firstSup.rowCount > 0) {
                  payloadObj.supplier_uuid = firstSup.rows[0].id;
                } else {
                  try {
                    await client.query('SAVEPOINT prov_sup2');
                    const newSupId = crypto.randomUUID();
                    const prov = await client.query(
                      `INSERT INTO suppliers (id, device_id, local_id, name, code, is_active)
                       VALUES ($1, $2, $3, $4, $5, true)
                       RETURNING id`,
                      [newSupId, deviceId, supLocalId, supName, supCode]
                    );
                    if (prov.rowCount && prov.rowCount > 0) {
                      payloadObj.supplier_uuid = prov.rows[0].id;
                    }
                    await client.query('RELEASE SAVEPOINT prov_sup2');
                  } catch {
                    try { await client.query('ROLLBACK TO SAVEPOINT prov_sup2'); } catch {}
                    const fallbackSup = await client.query('SELECT id FROM suppliers LIMIT 1');
                    if (fallbackSup.rowCount && fallbackSup.rowCount > 0) {
                      payloadObj.supplier_uuid = fallbackSup.rows[0].id;
                    }
                  }
                }
              }
            }
          }

          // Resolve customer_uuid FK if needed
          if (payloadObj.customer_uuid) {
            const custCheck = await client.query('SELECT id FROM customers WHERE id=$1', [payloadObj.customer_uuid]);
            if (custCheck.rowCount === 0) {
              const custLocalId = rawPayload.customerId || rawPayload.customerLocalId;
              if (custLocalId) {
                const custFallback = await client.query('SELECT id FROM customers WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1', [deviceId, custLocalId]);
                if (custFallback.rowCount && custFallback.rowCount > 0) {
                  payloadObj.customer_uuid = custFallback.rows[0].id;
                }
              }
              // If still not resolved in Neon and this is a Sale, delete nullable customer_uuid to avoid FK violation
              if (entityType === 'Sale') {
                const custFinal = await client.query('SELECT id FROM customers WHERE id=$1', [payloadObj.customer_uuid]);
                if (custFinal.rowCount === 0) {
                  delete payloadObj.customer_uuid;
                }
              }
            }
          }

          // Resolve sale_uuid FK if needed for Return
          if (entityType === 'Return' && payloadObj.sale_uuid) {
            const sCheck = await client.query('SELECT id FROM sales WHERE id=$1', [payloadObj.sale_uuid]);
            if (sCheck.rowCount === 0) {
              const saleLocalId = rawPayload.saleId || rawPayload.saleLocalId;
              let sResolved = false;
              if (saleLocalId) {
                const sFallback = await client.query('SELECT id FROM sales WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1', [deviceId, saleLocalId]);
                if (sFallback.rowCount && sFallback.rowCount > 0) {
                  payloadObj.sale_uuid = sFallback.rows[0].id;
                  sResolved = true;
                }
              }
              if (!sResolved) {
                // If sale does not exist in Neon yet, clear nullable sale_uuid so return can be recorded without FK error
                delete payloadObj.sale_uuid;
              }
            }
          }

          // Resolve return_uuid FK if needed for ReturnItem
          if (entityType === 'ReturnItem') {
            let retResolved = false;
            if (payloadObj.return_uuid) {
              const rCheck = await client.query('SELECT id FROM returns WHERE id=$1', [payloadObj.return_uuid]);
              if (rCheck.rowCount && rCheck.rowCount > 0) {
                retResolved = true;
              }
            }
            if (!retResolved) {
              const retLocalId = rawPayload.returnId || rawPayload.returnLocalId || rawPayload.local_id || 1;
              const retFb = await client.query('SELECT id FROM returns WHERE device_id=$1 AND local_id=$2 LIMIT 1', [deviceId, retLocalId]);
              if (retFb.rowCount && retFb.rowCount > 0) {
                payloadObj.return_uuid = retFb.rows[0].id;
                retResolved = true;
              } else {
                // Auto-provision placeholder return parent so child return_items can safely insert
                try {
                  await client.query('SAVEPOINT prov_ret');
                  const newRetId = payloadObj.return_uuid || crypto.randomUUID();
                  const retDate = rawPayload.date || new Date().toISOString().slice(0, 10);
                  const retCustomer = rawPayload.customer || rawPayload.customerName || 'Walk-in Customer';
                  const retType = rawPayload.returnType || 'Normal Return';
                  const provRet = await client.query(
                    `INSERT INTO returns (id, device_id, local_id, date, customer, return_type, refund_amount, processed_by, status)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'completed')
                     ON CONFLICT (id) DO NOTHING
                     RETURNING id`,
                    [newRetId, deviceId, retLocalId, retDate, retCustomer, retType, Number(rawPayload.refundAmount || rawPayload.refund_amount || 0), 'Sync Auto-Provision']
                  );
                  if (provRet.rowCount && provRet.rowCount > 0) {
                    payloadObj.return_uuid = provRet.rows[0].id;
                    retResolved = true;
                  }
                  await client.query('RELEASE SAVEPOINT prov_ret');
                } catch {
                  try { await client.query('ROLLBACK TO SAVEPOINT prov_ret'); } catch {}
                  const anyRet = await client.query('SELECT id FROM returns ORDER BY created_at DESC LIMIT 1');
                  if (anyRet.rowCount && anyRet.rowCount > 0) {
                    payloadObj.return_uuid = anyRet.rows[0].id;
                    retResolved = true;
                  }
                }
              }
            }
          }

          // Resolve expense_uuid FK if needed for ExpensePayment
          if (entityType === 'ExpensePayment') {
            let expResolved = false;
            if (payloadObj.expense_uuid) {
              const eCheck = await client.query('SELECT id FROM expenses WHERE id=$1', [payloadObj.expense_uuid]);
              if (eCheck.rowCount && eCheck.rowCount > 0) {
                expResolved = true;
              }
            }
            if (!expResolved) {
              const expLocalId = rawPayload.expenseId || rawPayload.expenseLocalId || rawPayload.local_id || 1;
              const expFb = await client.query('SELECT id FROM expenses WHERE device_id=$1 AND local_id=$2 LIMIT 1', [deviceId, expLocalId]);
              if (expFb.rowCount && expFb.rowCount > 0) {
                payloadObj.expense_uuid = expFb.rows[0].id;
                expResolved = true;
              } else {
                // Auto-provision placeholder expense parent so child expense_payments can safely insert
                try {
                  await client.query('SAVEPOINT prov_exp');
                  const newExpId = payloadObj.expense_uuid || crypto.randomUUID();
                  const expDate = rawPayload.date || new Date().toISOString().slice(0, 10);
                  const expCat = rawPayload.category || 'General';
                  const expDesc = rawPayload.description || `Auto-Provisioned Parent Expense #${expLocalId}`;
                  const expAmt = Number(rawPayload.amount || 0);
                  const provExp = await client.query(
                    `INSERT INTO expenses (id, device_id, local_id, date, category, description, amount, remaining, expense_type)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'SHOP')
                     ON CONFLICT (id) DO NOTHING
                     RETURNING id`,
                    [newExpId, deviceId, expLocalId, expDate, expCat, expDesc, expAmt, 0]
                  );
                  if (provExp.rowCount && provExp.rowCount > 0) {
                    payloadObj.expense_uuid = provExp.rows[0].id;
                    expResolved = true;
                  }
                  await client.query('RELEASE SAVEPOINT prov_exp');
                } catch {
                  try { await client.query('ROLLBACK TO SAVEPOINT prov_exp'); } catch {}
                  const anyExp = await client.query('SELECT id FROM expenses ORDER BY created_at DESC LIMIT 1');
                  if (anyExp.rowCount && anyExp.rowCount > 0) {
                    payloadObj.expense_uuid = anyExp.rows[0].id;
                    expResolved = true;
                  }
                }
              }
            }
          }

          // Resolve cash_person_uuid FK if needed
          if (payloadObj.cash_person_uuid) {
            const cpCheck = await client.query('SELECT id FROM cash_persons WHERE id=$1', [payloadObj.cash_person_uuid]);
            if (cpCheck.rowCount === 0) {
              const cpLocalId = rawPayload.cashPersonId || rawPayload.cashPersonLocalId;
              let cpResolved = false;
              if (cpLocalId) {
                const cpFallback = await client.query('SELECT id FROM cash_persons WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1', [deviceId, cpLocalId]);
                if (cpFallback.rowCount && cpFallback.rowCount > 0) {
                  payloadObj.cash_person_uuid = cpFallback.rows[0].id;
                  cpResolved = true;
                }
              }
              if (!cpResolved) {
                try {
                  await client.query('SAVEPOINT prov_cp');
                  const cpName = rawPayload.cashPersonName || rawPayload.personName || `Cash Person ${cpLocalId || 1}`;
                  const provCp = await client.query(
                    `INSERT INTO cash_persons (id, device_id, local_id, name, opening_balance, status)
                     VALUES ($1, $2, $3, $4, 0, 'Active')
                     ON CONFLICT (id) DO NOTHING
                     RETURNING id`,
                    [payloadObj.cash_person_uuid, deviceId, cpLocalId || 1, cpName]
                  );
                  if (provCp.rowCount && provCp.rowCount > 0) {
                    payloadObj.cash_person_uuid = provCp.rows[0].id;
                    cpResolved = true;
                  }
                  await client.query('RELEASE SAVEPOINT prov_cp');
                } catch {
                  try { await client.query('ROLLBACK TO SAVEPOINT prov_cp'); } catch {}
                  const anyCp = await client.query('SELECT id FROM cash_persons LIMIT 1');
                  if (anyCp.rowCount && anyCp.rowCount > 0) {
                    payloadObj.cash_person_uuid = anyCp.rows[0].id;
                    cpResolved = true;
                  }
                }
              }
            }
          } else if (entityType === 'CashbookTransaction') {
            const cpLocalId = rawPayload.cashPersonId || rawPayload.cashPersonLocalId || 1;
            const cpName = rawPayload.cashPersonName || rawPayload.personName || `Cash Person ${cpLocalId}`;
            const cpFallback = await client.query('SELECT id FROM cash_persons WHERE (device_id=$1 AND local_id=$2) OR local_id=$2 LIMIT 1', [deviceId, cpLocalId]);
            if (cpFallback.rowCount && cpFallback.rowCount > 0) {
              payloadObj.cash_person_uuid = cpFallback.rows[0].id;
            } else {
              try {
                await client.query('SAVEPOINT prov_cp2');
                const newCpId = crypto.randomUUID();
                const provCp = await client.query(
                  `INSERT INTO cash_persons (id, device_id, local_id, name, opening_balance, status)
                   VALUES ($1, $2, $3, $4, 0, 'Active')
                   RETURNING id`,
                  [newCpId, deviceId, cpLocalId, cpName]
                );
                if (provCp.rowCount && provCp.rowCount > 0) {
                  payloadObj.cash_person_uuid = provCp.rows[0].id;
                }
                await client.query('RELEASE SAVEPOINT prov_cp2');
              } catch {
                try { await client.query('ROLLBACK TO SAVEPOINT prov_cp2'); } catch {}
                const anyCp = await client.query('SELECT id FROM cash_persons LIMIT 1');
                if (anyCp.rowCount && anyCp.rowCount > 0) {
                  payloadObj.cash_person_uuid = anyCp.rows[0].id;
                }
              }
            }
          }

          if (entityType === 'SupplierCollection' && (!payloadObj.shift || !payloadObj.shift.trim())) {
            payloadObj.shift = rawPayload.shift || 'Morning';
          }
          if ((entityType === 'SupplierCollection' || entityType === 'SupplierPayment') && !payloadObj.supplier_uuid) {
            // Final safety net auto-provisioning
            try {
              await client.query('SAVEPOINT prov_sup_final');
              const fallbackId = crypto.randomUUID();
              await client.query(
                `INSERT INTO suppliers (id, device_id, local_id, name, code, is_active)
                 VALUES ($1, $2, 1, 'Default Restored Supplier', $3, true)
                 ON CONFLICT (id) DO NOTHING`,
                [fallbackId, deviceId, `SUP_${deviceId.slice(0, 4)}_RESTORED`]
              );
              payloadObj.supplier_uuid = fallbackId;
              await client.query('RELEASE SAVEPOINT prov_sup_final');
            } catch {
              try { await client.query('ROLLBACK TO SAVEPOINT prov_sup_final'); } catch {}
              const anySup = await client.query('SELECT id FROM suppliers LIMIT 1');
              if (anySup.rowCount && anySup.rowCount > 0) {
                payloadObj.supplier_uuid = anySup.rows[0].id;
              }
            }
          }
        }

        const table = TABLE_MAP[entityType];
        let resolvedUuid = cloudUuid;

        // Apply entity-specific defaults for required NOT NULL columns
        if (operation === 'CREATE' || operation === 'UPSERT') {
          if (entityType === 'InventoryProduct') {
            if (!payloadObj.category) payloadObj.category = 'Dairy';
            if (!payloadObj.unit) payloadObj.unit = 'kg';
            if (!payloadObj.tax) payloadObj.tax = 'Exempt';
            if (payloadObj.low_stock_threshold == null) payloadObj.low_stock_threshold = 0;
            if (payloadObj.is_active == null) payloadObj.is_active = true;
            if (payloadObj.is_locked == null) payloadObj.is_locked = false;
          } else if (entityType === 'Supplier') {
            if (payloadObj.default_rate == null) payloadObj.default_rate = 0;
            if (payloadObj.cow_rate == null) payloadObj.cow_rate = 0;
            if (payloadObj.buffalo_rate == null) payloadObj.buffalo_rate = 0;
            if (!payloadObj.cycle_type) payloadObj.cycle_type = 'Monthly Cycle';
            if (payloadObj.is_active == null) payloadObj.is_active = true;
            if (payloadObj.guaranteed_advance == null) payloadObj.guaranteed_advance = 0;
          } else if (entityType === 'Shift') {
            if (payloadObj.opening_cash == null) payloadObj.opening_cash = 0;
            if (payloadObj.expected_cash == null) payloadObj.expected_cash = 0;
            if (!payloadObj.status) payloadObj.status = 'Open';
          } else if (entityType === 'User') {
            if (!payloadObj.role) payloadObj.role = 'user';
            if (!payloadObj.status) payloadObj.status = 'active';
          } else if (entityType === 'CashPerson') {
            if (payloadObj.opening_balance == null) payloadObj.opening_balance = 0;
            if (!payloadObj.status) payloadObj.status = 'Active';
          }
        }

        if (operation === 'DELETE') {
          const mapRes = await client.query(`SELECT id FROM ${table} WHERE device_id=$1 AND local_id=$2 FOR UPDATE`, [deviceId, localId]);
          const targetId = (mapRes.rowCount && mapRes.rowCount > 0) ? mapRes.rows[0].id : cloudUuid;
          resolvedUuid = targetId;

          try {
            await client.query('SAVEPOINT del_sp');
            await client.query(`DELETE FROM ${table} WHERE id=$1`, [targetId]);
            await client.query('RELEASE SAVEPOINT del_sp');
          } catch (delErr: any) {
            await client.query('ROLLBACK TO SAVEPOINT del_sp');
            // 23503 = foreign_key_violation. If entity has status field (User, Customer, Supplier, InventoryProduct), soft-deactivate to preserve historical integrity.
            if (delErr.code === '23503') {
              const colsRes = await client.query(
                `SELECT column_name FROM information_schema.columns WHERE table_name=$1 AND column_name IN ('status', 'is_active')`,
                [table]
              );
              const cols = colsRes.rows.map((r: any) => r.column_name);
              if (cols.includes('status')) {
                await client.query(`UPDATE ${table} SET status='inactive', updated_at=NOW() WHERE id=$1`, [targetId]);
                console.log(`[SyncBatch] Foreign key reference exists for ${entityType} ${targetId}. Soft-deactivated to status='inactive' to preserve ledger history.`);
              } else if (cols.includes('is_active')) {
                await client.query(`UPDATE ${table} SET is_active=false, updated_at=NOW() WHERE id=$1`, [targetId]);
                console.log(`[SyncBatch] Foreign key reference exists for ${entityType} ${targetId}. Soft-deactivated to is_active=false to preserve ledger history.`);
              } else {
                throw delErr;
              }
            } else {
              throw delErr;
            }
          }
        } else {
          // Deterministic resolution loop for CREATE/UPSERT/UPDATE
          let attempt = 0;
          let opSuccess = false;
          while (attempt < 3 && !opSuccess) {
            attempt++;
            try {
              await client.query('SAVEPOINT op_sp');

              const existingId = await resolveEntity(client, entityType, cloudUuid, deviceId, localId, payloadObj);

              if (existingId) {
                // Entity exists. UPDATE it safely, preserving its true UUID.
                resolvedUuid = existingId;
                const cols = Object.keys(payloadObj).filter(k => k !== 'id' && k !== 'local_id' && k !== 'device_id');
                if (cols.length > 0) {
                  const setStr = cols.map((c, i) => `"${c}"=$${i + 2}`).join(', ');
                  await client.query(`UPDATE ${table} SET ${setStr} WHERE id=$1`, [resolvedUuid, ...cols.map(c => payloadObj[c])]);
                }
              } else {
                // Entity not found. Safe to INSERT (handles both CREATE and restored UPDATE events where row doesn't yet exist in cloud).
                payloadObj.id = cloudUuid;
                payloadObj.device_id = deviceId;
                payloadObj.local_id = localId;
                const cols = Object.keys(payloadObj);
                const placeholders = cols.map((_, i) => `$${i + 1}`).join(',');
                await client.query(`INSERT INTO ${table} (${cols.map(c => `"${c}"`).join(',')}) VALUES(${placeholders})`, cols.map(c => payloadObj[c]));
                resolvedUuid = cloudUuid;
              }

              await client.query('RELEASE SAVEPOINT op_sp');
              opSuccess = true;
            } catch (err: any) {
              await client.query('ROLLBACK TO SAVEPOINT op_sp');
              if (err.code === '23505') {
                // 23505 = unique_violation. This means a concurrent transaction inserted it right after our SELECT.
                // We loop again, which will now find the existing record and UPDATE it safely.
                if (attempt === 3) throw new Error(`Persistent unique violation after 3 retries: ${err.message}`);
                continue;
              }
              if (err.code === '23503' && attempt < 3) {
                const healed = await autoHealSyncForeignKeyError(client, entityType, payloadObj, err);
                if (healed) {
                  continue;
                }
              }
              throw err;
            }
          }
        }

        // Direct sync complete: record synced without requiring cloud_sync_events
        await client.query('COMMIT');
        results.push({ eventUuid, status: 'SYNCED', resolvedUuid });
      } catch (err: any) {
        const msg = String(err?.message || '');
        if (isSyncConnectionError(err)) {
          connectionLost = true;
        }
        if (!connectionLost) {
          try {
            await client.query('ROLLBACK');
          } catch {}
        }
        console.error(`[Sync API] Event ${eventUuid} FAILED:`, msg);
        results.push({
          eventUuid,
          status: 'FAILED',
          error: msg,
          retryable: connectionLost || isRetryableError(err),
        });
      }
    }

    res.status(200).json({ status: 'success', batchId, results });

    // Non-blocking trigger for Walk-In aggregation update on affected business date
    try {
      const { WalkInAggregationService } = await import('../services/walkInAggregation.service');
      const todayKarachi = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
      WalkInAggregationService.upsertDailySummaryForDate(todayKarachi).catch((e: any) => {
        console.warn('[SyncBatch] Async Walk-In aggregation warning:', e?.message || e);
      });
    } catch { }
  } catch (batchErr: any) {
    connectionLost = true;
    console.warn(`[Sync API] Batch ${batchId} aborted due to connection/schema error:`, batchErr?.message || batchErr);
    if (!res.headersSent) {
      res.status(503).json({
        status: 'error',
        batchId,
        error: batchErr?.message || 'Cloud sync batch failed',
        retryable: true,
      });
    }
  } finally {
    client.removeListener('error', onClientError);
    try {
      client.release(connectionLost);
    } catch {}
  }
};

function isRetryableError(err: any): boolean {
  if (err.code) {
    if (
      err.code.startsWith('08') ||
      err.code.startsWith('53') ||
      err.code === '40001' ||
      err.code === '40P01'
    ) {
      return true;
    }
    if (err.code === '23503') return true;
  }
  return false;
}
