import { Pool, PoolClient } from 'pg';
import {
  Sale,
  SaleItem,
  PaymentDetail,
  CreateSaleDto,
  SaleQueryParams,
  InventorySearchParams,
  InventoryItem,
  InventoryStats,
  InventoryFilterOptions,
  resolveDiscountAmount,
  resolveChangeGiven,
  resolveTaxAmount,
} from '../models/sales.model';
import { BaseService } from './base.service';
import { pool } from '../db';
import { BusinessError } from '../utils/errors';
import { buildProductDescription } from '../utils/product-description';
import { fetchOfferFeatureDefs } from '../utils/offer-features';

export class SalesService extends BaseService<Sale> {
  constructor() {
    super('sales');
  }

  /**
   * Inserta una venta con sus pagos y renglones.
   *
   * Extraído de `createSale` para que liquidar un apartado cree una venta real
   * (y por tanto aparezca en el historial y las estadísticas) sin duplicar
   * estos INSERT. `updateStock` es la única diferencia entre los dos casos: en
   * una venta normal el stock se descuenta aquí, pero en un apartado ya se
   * descontó al apartar, así que liquidar NO debe volver a descontarlo.
   *
   * Corre dentro de la transacción de quien la llama; no hace BEGIN ni COMMIT.
   */
  async insertSaleRecord(
    dbClient: PoolClient,
    opts: {
      clientId: number | null;
      clientName: string | null;
      userId: number;
      totalAmount: number;
      discountType?: string | null;
      discountValue?: number;
      discountAmount?: number;
      taxRate?: number;
      taxAmount?: number;
      cashReceived?: number | null;
      changeGiven?: number | null;
      paymentMethod: string;
      notes?: string | null;
      location?: string | null;
      payments: { payment_method: string; amount: number; notes?: string }[];
      items: { inventario_id: string; quantity_sold: number; unit_price: number; notes?: string }[];
      updateStock: boolean;
    }
  ): Promise<{ sale: any; insertedPayments: any[]; insertedItems: any[] }> {
    const saleResult = await dbClient.query(
      `INSERT INTO sales (client_id, client_name, user_id, total_amount, discount_type, discount_value, discount_amount, tax_rate, tax_amount, cash_received, change_given, payment_method, notes, location)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       RETURNING *`,
      [
        opts.clientId,
        opts.clientName,
        opts.userId,
        opts.totalAmount,
        opts.discountType ?? null,
        opts.discountValue ?? 0,
        opts.discountAmount ?? 0,
        opts.taxRate ?? 0,
        opts.taxAmount ?? 0,
        opts.cashReceived ?? null,
        opts.changeGiven ?? null,
        opts.paymentMethod,
        opts.notes ?? null,
        opts.location ?? 'Polanco'
      ]
    );
    const sale = saleResult.rows[0];

    const insertedPayments = [];
    for (const payment of opts.payments) {
      const paymentResult = await dbClient.query(
        `INSERT INTO payment_details (sale_id, payment_method, amount, notes)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [sale.id, payment.payment_method, payment.amount, payment.notes || null]
      );
      insertedPayments.push(paymentResult.rows[0]);
    }

    const insertedItems = [];
    for (const item of opts.items) {
      const totalPrice = item.unit_price * item.quantity_sold;
      const itemResult = await dbClient.query(
        `INSERT INTO sale_items (sale_id, inventario_id, quantity_sold, unit_price, total_price, notes)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [sale.id, item.inventario_id, item.quantity_sold, item.unit_price, totalPrice, item.notes || null]
      );
      insertedItems.push(itemResult.rows[0]);

      if (opts.updateStock) {
        await dbClient.query(
          'UPDATE inventario SET quantity = quantity - $1, updated_at = NOW() WHERE id = $2',
          [item.quantity_sold, item.inventario_id]
        );
      }
    }

    return { sale, insertedPayments, insertedItems };
  }

  async createSale(userId: number, data: CreateSaleDto): Promise<Sale> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();
      
      // Iniciar transacción
      await dbClient.query('BEGIN');
      
      // 1. Validar stock disponible para todos los items
      for (const item of data.items) {
        const stockQuery = 'SELECT quantity FROM inventario WHERE id = $1';
        const stockResult = await dbClient.query(stockQuery, [item.inventario_id]);
        
        if (stockResult.rows.length === 0) {
          throw new BusinessError(`Producto ${item.inventario_id} no encontrado en inventario`);
        }
        
        const availableQuantity = stockResult.rows[0].quantity;
        if (availableQuantity < item.quantity_sold) {
          throw new BusinessError(`Stock insuficiente para producto ${item.inventario_id}. Disponible: ${availableQuantity}, Solicitado: ${item.quantity_sold}`);
        }
      }
      
      // 2. Validar información del cliente y obtener crédito disponible
      let clientStoreCredit = 0;
      if (data.client_id && data.client_name) {
        // Si ambos están presentes, verificar que el cliente existe
        const clientQuery = 'SELECT id, name, store_credit FROM clients WHERE id = $1';
        const clientResult = await dbClient.query(clientQuery, [data.client_id]);
        
        if (clientResult.rows.length === 0) {
          throw new BusinessError('El cliente especificado no existe');
        }
        clientStoreCredit = parseFloat(clientResult.rows[0].store_credit) || 0;
      } else if (data.client_id) {
        // Solo client_id, verificar que existe y obtener crédito
        const clientQuery = 'SELECT id, store_credit FROM clients WHERE id = $1';
        const clientResult = await dbClient.query(clientQuery, [data.client_id]);
        
        if (clientResult.rows.length === 0) {
          throw new BusinessError('El cliente especificado no existe');
        }
        clientStoreCredit = parseFloat(clientResult.rows[0].store_credit) || 0;
      } else if (!data.client_name) {
        throw new BusinessError('Debe especificar client_id o client_name');
      }
      
      // 3. Calcular subtotal, descuento y total neto; validar payment_details
      const subtotal = data.items.reduce((sum, item) => sum + (item.unit_price * item.quantity_sold), 0);
      const discountAmount = resolveDiscountAmount(subtotal, data.discount_type, data.discount_value);
      // El IVA se calcula sobre lo que de verdad se cobra, o sea ya neto de
      // descuento, y se SUMA: los precios de los artículos no lo traen. Solo
      // cuando la cajera marcó la casilla; si no, va en cero y todo queda igual.
      const baseGravable = Math.round((subtotal - discountAmount) * 100) / 100;
      const { taxRate, taxAmount } = resolveTaxAmount(baseGravable, data.apply_tax, data.tax_rate);
      const totalAmount = Math.round((baseGravable + taxAmount) * 100) / 100;

      // Validar que payment_details esté presente y no esté vacío
      if (!data.payment_details || data.payment_details.length === 0) {
        throw new BusinessError('Debe especificar al menos un método de pago');
      }

      // Validar que la suma de los payment_details sea igual al total (neto de descuento)
      const paymentTotal = data.payment_details.reduce((sum, payment) => sum + payment.amount, 0);
      if (Math.abs(paymentTotal - totalAmount) > 0.01) { // Tolerancia de 1 centavo para errores de redondeo
        throw new BusinessError(`El total de los pagos (${paymentTotal}) no coincide con el total de la venta (${totalAmount})`);
      }
      
      // Validar crédito en tienda si se está usando
      const creditPayments = data.payment_details.filter(p => p.payment_method === 'credito_tienda');
      if (creditPayments.length > 0) {
        // Solo clientes registrados pueden usar crédito
        if (!data.client_id) {
          throw new BusinessError('Solo clientes registrados pueden usar crédito en tienda');
        }
        
        // Validar que no se use más crédito del disponible
        const totalCreditUsed = creditPayments.reduce((sum, payment) => sum + payment.amount, 0);
        if (totalCreditUsed > clientStoreCredit) {
          throw new BusinessError(`Crédito insuficiente. Disponible: $${clientStoreCredit.toFixed(2)}, Solicitado: $${totalCreditUsed.toFixed(2)}`);
        }
      }
      
      // 4. Crear la venta (mantenemos payment_method para compatibilidad hacia atrás)
      const primaryPaymentMethod = data.payment_details.length === 1 
        ? data.payment_details[0].payment_method 
        : 'mixto';

      // Efectivo recibido y cambio: el cambio se calcula contra lo cobrado EN
      // EFECTIVO, no contra el total de la venta (en un pago mixto de $200
      // tarjeta + $300 efectivo con un billete de $500, el cambio es $200).
      const cashCharged = data.payment_details
        .filter(p => p.payment_method === 'efectivo')
        .reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
      const changeGiven = resolveChangeGiven(data.cash_received, cashCharged);
      // Solo se persiste el recibido cuando realmente hubo cobro en efectivo:
      // si no, el dato no significa nada y el ticket no debe imprimirlo.
      const cashReceived = changeGiven === null
        ? null
        : Math.round((Number(data.cash_received) || 0) * 100) / 100;

      const { sale, insertedPayments, insertedItems } = await this.insertSaleRecord(dbClient, {
        clientId: data.client_id || null,
        clientName: data.client_name || null,
        userId,
        totalAmount,
        discountType: discountAmount > 0 ? (data.discount_type || null) : null,
        discountValue: discountAmount > 0 ? (Number(data.discount_value) || 0) : 0,
        discountAmount,
        taxRate,
        taxAmount,
        cashReceived,
        changeGiven,
        paymentMethod: primaryPaymentMethod,
        notes: data.notes || null,
        location: 'Polanco', // location por defecto
        payments: data.payment_details,
        items: data.items,
        updateStock: true
      });
      
      // 7. Actualizar crédito del cliente si se usó crédito en tienda
      if (creditPayments.length > 0 && data.client_id) {
        const totalCreditUsed = creditPayments.reduce((sum, payment) => sum + payment.amount, 0);
        const updateCreditQuery = `
          UPDATE clients 
          SET store_credit = store_credit - $1, updated_at = NOW()
          WHERE id = $2
        `;
        
        await dbClient.query(updateCreditQuery, [totalCreditUsed, data.client_id]);
      }
      
      // Confirmar transacción
      await dbClient.query('COMMIT');
      
      // Retornar venta completa con items y payment_details
      return {
        ...sale,
        items: insertedItems,
        payment_details: insertedPayments
      };
      
    } catch (error) {
      // Rollback en caso de error
      if (dbClient) {
        await dbClient.query('ROLLBACK');
      }
      throw error;
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }

  async getSale(id: number): Promise<Sale | null> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();
      
      // Consultar la venta con información del cliente
      const saleQuery = `
        SELECT 
          s.*,
          c.name as client_registered_name,
          c.phone as client_phone,
          c.email as client_email
        FROM sales s
        LEFT JOIN clients c ON s.client_id = c.id
        WHERE s.id = $1
      `;
      
      const saleResult = await dbClient.query(saleQuery, [id]);
      
      if (saleResult.rows.length === 0) {
        return null;
      }
      
      const saleRow = saleResult.rows[0];
      
      // Consultar los items de la venta con información del producto
      const itemsQuery = `
        SELECT 
          si.*,
          vi.category_id,
          vi.subcategory_id,
          vi.brand_id,
          vi.status,
          vi.features,
          vi.final_sale_price,
          c.name as category_name,
          s.name as subcategory_name,
          s.is_clothing as is_clothing,
          b.name as brand_name,
          i.quantity as available_quantity,
          oi.product_name as otr_product_name
        FROM sale_items si
        LEFT JOIN inventario i ON si.inventario_id = i.id
        -- El inventario apunta al artículo valuado por su llave. Antes esto se
        -- unía comparando el SKU con el prefijo de la subcategoría, y una venta
        -- de un artículo devolvía un renglón por cada artículo de esa
        -- subcategoría: el detalle que ve Pablo salía repetido y con datos
        -- ajenos (una venta de 1 pieza llegó a mostrar 11 renglones).
        LEFT JOIN valuation_items vi ON i.valuation_item_id = vi.id
        LEFT JOIN otherprods_items oi ON i.id = oi.sku
        LEFT JOIN categories c ON vi.category_id = c.id
        LEFT JOIN subcategories s ON vi.subcategory_id = s.id
        LEFT JOIN brands b ON vi.brand_id = b.id
        WHERE si.sale_id = $1
        ORDER BY si.created_at ASC
      `;
      
      const itemsResult = await dbClient.query(itemsQuery, [id]);
      
      // Consultar los payment_details de la venta
      const paymentDetailsQuery = `
        SELECT *
        FROM payment_details
        WHERE sale_id = $1
        ORDER BY created_at ASC
      `;
      
      const paymentDetailsResult = await dbClient.query(paymentDetailsQuery, [id]);

      // La misma descripción que sale impresa en el ticket, para que la
      // pantalla de historial diga qué se vendió y no solo el SKU.
      const offerDefs = await fetchOfferFeatureDefs(
        dbClient,
        itemsResult.rows.map(r => r.subcategory_id)
      );
      const describir = (row: any): string =>
        buildProductDescription({
          sku: row.inventario_id,
          subcategoryName: row.subcategory_name,
          categoryName: row.category_name,
          brandName: row.brand_name,
          features: row.features,
          offerFeatureDefs: offerDefs.get(row.subcategory_id) || [],
          otrProductName: row.otr_product_name,
          isClothing: row.is_clothing === true,
        });

      const sale: Sale = {
        id: saleRow.id,
        client_id: saleRow.client_id,
        client_name: saleRow.client_name,
        user_id: saleRow.user_id,
        sale_date: saleRow.sale_date,
        total_amount: parseFloat(saleRow.total_amount),
        discount_type: saleRow.discount_type || null,
        discount_value: parseFloat(saleRow.discount_value) || 0,
        discount_amount: parseFloat(saleRow.discount_amount) || 0,
        tax_rate: parseFloat(saleRow.tax_rate) || 0,
        tax_amount: parseFloat(saleRow.tax_amount) || 0,
        cash_received: saleRow.cash_received !== null && saleRow.cash_received !== undefined
          ? parseFloat(saleRow.cash_received)
          : null,
        change_given: saleRow.change_given !== null && saleRow.change_given !== undefined
          ? parseFloat(saleRow.change_given)
          : null,
        payment_method: saleRow.payment_method,
        status: saleRow.status,
        location: saleRow.location,
        notes: saleRow.notes,
        created_at: saleRow.created_at,
        updated_at: saleRow.updated_at,
        items: itemsResult.rows.map(item => ({
          ...item,
          quantity_sold: parseInt(item.quantity_sold),
          unit_price: parseFloat(item.unit_price),
          total_price: parseFloat(item.total_price),
          description: describir(item),
          product_info: {
            category_name: item.category_name,
            subcategory_name: item.subcategory_name,
            brand_name: item.brand_name,
            features: item.features,
            available_quantity: item.available_quantity
          }
        })),
        payment_details: paymentDetailsResult.rows.map(payment => ({
          ...payment,
          amount: parseFloat(payment.amount)
        }))
      };
      
      // Agregar información del cliente si está registrado
      if (saleRow.client_id) {
        sale.client = {
          id: saleRow.client_id,
          name: saleRow.client_registered_name,
          phone: saleRow.client_phone,
          email: saleRow.client_email
        };
      }
      
      return sale;
    } catch (error) {
      throw error;
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }

  async getSales(params: SaleQueryParams): Promise<{ sales: Sale[]; total: number }> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();
      
      // Construir la consulta con filtros opcionales
      let query = `
        SELECT 
          s.*,
          c.name as client_registered_name,
          c.phone as client_phone,
          c.email as client_email,
          COALESCE(item_count.total_items, 0) as items_count
        FROM sales s
        LEFT JOIN clients c ON s.client_id = c.id
        LEFT JOIN (
          SELECT sale_id, SUM(quantity_sold) as total_items
          FROM sale_items
          GROUP BY sale_id
        ) item_count ON s.id = item_count.sale_id
        WHERE 1=1
      `;
      
      const queryParams: any[] = [];
      let paramIndex = 1;
      
      if (params.client_id) {
        query += ` AND s.client_id = $${paramIndex++}`;
        queryParams.push(params.client_id);
      }
      
      if (params.user_id) {
        query += ` AND s.user_id = $${paramIndex++}`;
        queryParams.push(params.user_id);
      }
      
      if (params.status) {
        query += ` AND s.status = $${paramIndex++}`;
        queryParams.push(params.status);
      }
      
      if (params.payment_method) {
        query += ` AND s.payment_method = $${paramIndex++}`;
        queryParams.push(params.payment_method);
      }
      
      if (params.location) {
        query += ` AND s.location = $${paramIndex++}`;
        queryParams.push(params.location);
      }
      
      if (params.start_date) {
        query += ` AND s.sale_date >= $${paramIndex++}`;
        queryParams.push(params.start_date);
      }
      
      if (params.end_date) {
        // sale_date es timestamp: sin la hora, '2026-12-01' significa la
        // medianoche y dejaría fuera todas las ventas de ese día.
        query += ` AND s.sale_date <= $${paramIndex++}`;
        queryParams.push(`${params.end_date} 23:59:59`);
      }
      
      // Búsqueda por texto (ID, nombre del cliente)
      if (params.search) {
        query += ` AND (s.id::text LIKE $${paramIndex++} OR COALESCE(c.name, s.client_name) ILIKE $${paramIndex++})`;
        const searchTerm = `%${params.search}%`;
        queryParams.push(searchTerm, searchTerm);
        // No necesitamos incrementar paramIndex aquí porque ya se incrementó 2 veces arriba
      }
      
      // Obtener el total de resultados
      const countQuery = `SELECT COUNT(*) FROM (${query}) as count_query`;
      const countResult = await dbClient.query(countQuery, queryParams);
      const total = parseInt(countResult.rows[0].count);
      
      // Aplicar paginación
      const page = params.page && params.page > 0 ? params.page : 1;
      const limit = params.limit && params.limit > 0 ? params.limit : 10;
      const offset = (page - 1) * limit;
      
      query += ` ORDER BY s.sale_date DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
      queryParams.push(limit, offset);
      
      const result = await dbClient.query(query, queryParams);
      
      // Formatear los resultados
      const sales = result.rows.map(row => ({
        id: row.id,
        client_id: row.client_id,
        client_name: row.client_name,
        user_id: row.user_id,
        sale_date: row.sale_date,
        total_amount: parseFloat(row.total_amount),
        discount_type: row.discount_type || null,
        discount_value: parseFloat(row.discount_value) || 0,
        discount_amount: parseFloat(row.discount_amount) || 0,
        tax_rate: parseFloat(row.tax_rate) || 0,
        tax_amount: parseFloat(row.tax_amount) || 0,
        cash_received: row.cash_received !== null && row.cash_received !== undefined
          ? parseFloat(row.cash_received)
          : null,
        change_given: row.change_given !== null && row.change_given !== undefined
          ? parseFloat(row.change_given)
          : null,
        payment_method: row.payment_method,
        status: row.status,
        location: row.location,
        notes: row.notes,
        created_at: row.created_at,
        updated_at: row.updated_at,
        client: row.client_id ? {
          id: row.client_id,
          name: row.client_registered_name,
          phone: row.client_phone,
          email: row.client_email
        } : undefined,
        items: [], // Los items se cargan individualmente si se necesitan
        items_count: parseInt(row.items_count)
      }));
      
      return {
        sales,
        total
      };
    } catch (error) {
      throw error;
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }

  /**
   * Estadísticas de inventario, calculadas en la base de datos sobre TODO el
   * inventario.
   *
   * Antes esto se hacía en el navegador pidiendo `searchInventory({limit:1000})`
   * y sumando: con 2,621 artículos en producción el total salía calculado sobre
   * menos de la mitad, así que el "Valor Total" que se mostraba estaba
   * subestimado. (Reportado indirectamente por Pablo al preguntar si el valor
   * era a costo, 2026-10-04.)
   *
   * Se devuelven ambos valores porque responden preguntas distintas: el de
   * venta es lo que se cobraría si se vendiera todo, el de costo es lo que
   * costó comprarlo (el dato contable). Un renglón de inventario viene de una
   * valuación o de "otros productos" (OTRP), de ahí los COALESCE.
   */
  async getInventoryStats(): Promise<InventoryStats> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();

      const query = `
        SELECT
          vi.category_id,
          COALESCE(
            c.name,
            CASE WHEN oi.id IS NOT NULL THEN 'Otros productos' ELSE 'Sin categoría' END
          ) AS category_name,
          COUNT(*)::int                                                          AS items,
          COALESCE(SUM(i.quantity), 0)::int                                      AS quantity,
          COALESCE(SUM(COALESCE(vi.final_sale_price, oi.sale_unit_price, 0) * i.quantity), 0)         AS sale_value,
          COALESCE(SUM(COALESCE(vi.final_purchase_price, oi.purchase_unit_price, 0) * i.quantity), 0) AS cost_value
        FROM inventario i
        LEFT JOIN valuation_items vi  ON i.valuation_item_id = vi.id
        LEFT JOIN categories c        ON vi.category_id = c.id
        LEFT JOIN otherprods_items oi ON i.id = oi.sku
        WHERE i.quantity > 0
        GROUP BY vi.category_id, category_name
        ORDER BY sale_value DESC
      `;

      const result = await dbClient.query(query);

      const byCategory = result.rows.map(row => ({
        category_id: row.category_id !== null ? parseInt(row.category_id) : null,
        category_name: row.category_name,
        items: parseInt(row.items) || 0,
        quantity: parseInt(row.quantity) || 0,
        sale_value: Math.round((parseFloat(row.sale_value) || 0) * 100) / 100,
        cost_value: Math.round((parseFloat(row.cost_value) || 0) * 100) / 100,
      }));

      const sum = (field: 'items' | 'quantity' | 'sale_value' | 'cost_value') =>
        byCategory.reduce((acc, row) => acc + row[field], 0);

      return {
        total_items: sum('items'),
        total_quantity: sum('quantity'),
        total_sale_value: Math.round(sum('sale_value') * 100) / 100,
        total_cost_value: Math.round(sum('cost_value') * 100) / 100,
        by_category: byCategory,
      };
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }

  async searchInventory(params: InventorySearchParams): Promise<{ items: InventoryItem[]; total: number }> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();
      
      // Construir consulta para buscar en inventario con información del producto
      // Incluye tanto productos de valuaciones como otros productos (OTR)
      let query = `
        SELECT DISTINCT
          i.*,
          vi.category_id,
          vi.subcategory_id,
          vi.brand_id,
          vi.status,
          vi.features,
          vi.images,
          vi.final_sale_price,
          vi.online_store_ready,
          c.name as category_name,
          s.name as subcategory_name,
          b.name as brand_name,
          -- Campos de otros productos
          oi.product_name as otr_product_name,
          oi.sale_unit_price as otr_sale_price
        FROM inventario i
        LEFT JOIN valuation_items vi ON i.valuation_item_id = vi.id
        LEFT JOIN categories c ON vi.category_id = c.id
        LEFT JOIN subcategories s ON vi.subcategory_id = s.id
        LEFT JOIN brands b ON vi.brand_id = b.id
        LEFT JOIN otherprods_items oi ON i.id = oi.sku
        WHERE 1=1
      `;
      
      const queryParams: any[] = [];
      let paramIndex = 1;
      
      // Disponibilidad. `availability` manda; si no viene, se respeta el
      // comportamiento anterior de `available_only` para no romper a quien
      // todavía lo mande.
      if (params.availability === 'available') {
        query += ` AND i.quantity > 0`;
      } else if (params.availability === 'unavailable') {
        query += ` AND i.quantity <= 0`;
      } else if (!params.availability && params.available_only) {
        query += ` AND i.quantity > 0`;
      }
      
      if (params.location) {
        query += ` AND i.location = $${paramIndex++}`;
        queryParams.push(params.location);
      }
      
      if (params.category_id) {
        query += ` AND vi.category_id = $${paramIndex++}`;
        queryParams.push(params.category_id);
      }
      
      if (params.subcategory_id) {
        query += ` AND vi.subcategory_id = $${paramIndex++}`;
        queryParams.push(params.subcategory_id);
      }
      
      // Marca y características. Son los filtros que pidió Pablo para
      // "localizar un artículo más fácilmente"; `modelo` y `tipo` salen del
      // mismo campo que llena el valuador.
      if (params.brand_id) {
        query += ` AND vi.brand_id = $${paramIndex++}`;
        queryParams.push(params.brand_id);
      }

      for (const [llave, valor] of [
        ['modelo', params.modelo],
        ['tipo', params.tipo],
        ['talla', params.talla],
      ] as [string, string | undefined][]) {
        if (!valor) continue;
        query += ` AND vi.features->>'${llave}' = $${paramIndex++}`;
        queryParams.push(valor);
      }

      if (params.q) {
        // El texto libre también busca en modelo y tipo: escribir "Eléctrico"
        // o "Sudadera" es la forma natural de buscar en el mostrador.
        query += ` AND (i.id ILIKE $${paramIndex++} OR c.name ILIKE $${paramIndex++} OR s.name ILIKE $${paramIndex++} OR b.name ILIKE $${paramIndex++} OR oi.product_name ILIKE $${paramIndex++} OR vi.features->>'modelo' ILIKE $${paramIndex++} OR vi.features->>'tipo' ILIKE $${paramIndex++})`;
        const searchTerm = `%${params.q}%`;
        queryParams.push(
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm
        );
      }
      
      // Obtener el total de resultados
      const countQuery = `SELECT COUNT(*) FROM (${query}) as count_query`;
      const countResult = await dbClient.query(countQuery, queryParams);
      const total = parseInt(countResult.rows[0].count);
      
      // Aplicar paginación
      const page = params.page && params.page > 0 ? params.page : 1;
      const limit = params.limit && params.limit > 0 ? params.limit : 20;
      const offset = (page - 1) * limit;
      
      query += ` ORDER BY i.created_at DESC LIMIT $${paramIndex++} OFFSET $${paramIndex++}`;
      queryParams.push(limit, offset);
      
      const result = await dbClient.query(query, queryParams);
      
      // Formatear los resultados
      const items = result.rows.map(row => {
        // Determinar si es un producto OTR
        const isOtrProduct = row.id && row.id.startsWith('OTRP');
        
        return {
          id: row.id,
          quantity: parseInt(row.quantity),
          location: row.location,
          created_at: row.created_at,
          updated_at: row.updated_at,
          // Para productos OTR, incluir la información relevante
          valuation_item: isOtrProduct ? {
            category_id: null,
            subcategory_id: null,
            brand_id: null,
            status: null,
            features: null,
            final_sale_price: parseFloat(row.otr_sale_price || 0),
            category_name: 'Otros Productos',
            subcategory_name: row.otr_product_name,
            brand_name: null
          } : {
            category_id: row.category_id,
            subcategory_id: row.subcategory_id,
            brand_id: row.brand_id,
            status: row.status,
            features: row.features,
            images: row.images,
            final_sale_price: parseFloat(row.final_sale_price || 0),
            online_store_ready: row.online_store_ready === true,
            category_name: row.category_name,
            subcategory_name: row.subcategory_name,
            brand_name: row.brand_name
          }
        };
      });
      
      return {
        items,
        total
      };
    } catch (error) {
      throw error;
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }

  /**
   * Valores que de verdad existen en inventario, para armar los desplegables
   * de los filtros.
   *
   * Se sacan del inventario y no del catálogo de `feature_definitions` a
   * propósito: Pablo advirtió que *"no todos los modelos se dieron de alta en
   * valuador"*, y un desplegable con cincuenta modelos de los que la tienda
   * tiene tres no ayuda a localizar nada. Así la lista solo ofrece lo que se
   * puede encontrar.
   *
   * Respeta el ámbito que ya eligió el usuario (categoría, subcategoría,
   * ubicación, disponibilidad) para que las listas se acoten solas.
   */
  async getInventoryFilterOptions(
    params: Pick<
      InventorySearchParams,
      'category_id' | 'subcategory_id' | 'location' | 'availability' | 'available_only'
    >
  ): Promise<InventoryFilterOptions> {
    const dbClient = await pool.connect();
    try {
      const condiciones: string[] = ['i.valuation_item_id IS NOT NULL'];
      const valores: any[] = [];
      let n = 1;

      if (params.availability === 'available') condiciones.push('i.quantity > 0');
      else if (params.availability === 'unavailable') condiciones.push('i.quantity <= 0');
      else if (!params.availability && params.available_only) condiciones.push('i.quantity > 0');

      if (params.location) {
        condiciones.push(`i.location = $${n++}`);
        valores.push(params.location);
      }
      if (params.category_id) {
        condiciones.push(`vi.category_id = $${n++}`);
        valores.push(params.category_id);
      }
      if (params.subcategory_id) {
        condiciones.push(`vi.subcategory_id = $${n++}`);
        valores.push(params.subcategory_id);
      }

      const where = condiciones.join(' AND ');
      const desde = `
        FROM inventario i
        JOIN valuation_items vi ON i.valuation_item_id = vi.id
        WHERE ${where}
      `;

      const marcasResult = await dbClient.query(
        `SELECT DISTINCT b.id, b.name
           FROM inventario i
           JOIN valuation_items vi ON i.valuation_item_id = vi.id
           JOIN brands b ON b.id = vi.brand_id
          WHERE ${where}
          ORDER BY b.name`,
        valores
      );

      const valoresDe = async (llave: 'modelo' | 'tipo' | 'talla'): Promise<string[]> => {
        // La llave es un literal del código, no entra nada del usuario.
        const result = await dbClient.query(
          `SELECT DISTINCT trim(vi.features->>'${llave}') AS valor
             ${desde}
               AND vi.features->>'${llave}' IS NOT NULL
               AND trim(vi.features->>'${llave}') <> ''
             ORDER BY valor`,
          valores
        );
        return result.rows.map(r => r.valor);
      };

      return {
        brands: marcasResult.rows.map(r => ({ id: r.id, name: r.name })),
        modelos: await valoresDe('modelo'),
        tipos: await valoresDe('tipo'),
        tallas: await valoresDe('talla'),
      };
    } finally {
      dbClient.release();
    }
  }

  /**
   * Obtener estadísticas de ventas
   */
  async getSalesStats(): Promise<any> {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const weekAgo = new Date();
    weekAgo.setDate(weekAgo.getDate() - 7);
    weekAgo.setHours(0, 0, 0, 0);
    
    // Ventas de hoy
    const todayStatsQuery = `
      SELECT 
        COUNT(*) as count,
        COALESCE(SUM(total_amount), 0) as total
      FROM sales
      WHERE sale_date >= $1
      AND status = 'completed'
    `;
    
    // Ventas de la semana
    const weekStatsQuery = `
      SELECT 
        COUNT(*) as count,
        COALESCE(SUM(total_amount), 0) as total
      FROM sales
      WHERE sale_date >= $1
      AND status = 'completed'
    `;
    
    // Promedio de venta
    const avgQuery = `
      SELECT 
        COALESCE(AVG(total_amount), 0) as average
      FROM sales
      WHERE status = 'completed'
    `;
    
    const [todayResult, weekResult, avgResult] = await Promise.all([
      pool.query(todayStatsQuery, [today]),
      pool.query(weekStatsQuery, [weekAgo]),
      pool.query(avgQuery)
    ]);
    
    return {
      todaySales: parseInt(todayResult.rows[0].count),
      todayAmount: parseFloat(todayResult.rows[0].total),
      weekSales: parseInt(weekResult.rows[0].count),
      weekAmount: parseFloat(weekResult.rows[0].total),
      averageSale: parseFloat(avgResult.rows[0].average)
    };
  }

  async updateInventoryQuantity(
    inventoryId: string,
    newQuantity: number,
    userId: number,
    reason?: string
  ): Promise<InventoryItem> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();

      // Iniciar transacción
      await dbClient.query('BEGIN');

      // Verificar que el producto existe
      const checkQuery = 'SELECT * FROM inventario WHERE id = $1';
      const checkResult = await dbClient.query(checkQuery, [inventoryId]);

      if (checkResult.rows.length === 0) {
        throw new Error('Producto no encontrado en inventario');
      }

      const oldQuantity = checkResult.rows[0].quantity;

      // Actualizar la cantidad
      const updateQuery = `
        UPDATE inventario
        SET quantity = $1, updated_at = CURRENT_TIMESTAMP
        WHERE id = $2
        RETURNING *
      `;
      const updateResult = await dbClient.query(updateQuery, [newQuantity, inventoryId]);

      // Registrar el cambio en una tabla de auditoría (opcional, para futuro)
      // Por ahora solo lo logueamos
      console.log(`Inventory update: Product ${inventoryId} quantity changed from ${oldQuantity} to ${newQuantity} by user ${userId}. Reason: ${reason || 'No especificado'}`);

      // Commit de la transacción
      await dbClient.query('COMMIT');

      // Obtener información completa del producto actualizado
      const fullQuery = `
        SELECT DISTINCT
          i.*,
          vi.category_id,
          vi.subcategory_id,
          vi.brand_id,
          vi.status,
          vi.features,
          vi.final_sale_price,
          c.name as category_name,
          s.name as subcategory_name,
          b.name as brand_name,
          oi.product_name as otr_product_name,
          oi.sale_unit_price as otr_sale_price
        FROM inventario i
        LEFT JOIN valuation_items vi ON i.valuation_item_id = vi.id
        LEFT JOIN categories c ON vi.category_id = c.id
        LEFT JOIN subcategories s ON vi.subcategory_id = s.id
        LEFT JOIN brands b ON vi.brand_id = b.id
        LEFT JOIN otherprods_items oi ON i.id = oi.sku
        WHERE i.id = $1
      `;

      const fullResult = await dbClient.query(fullQuery, [inventoryId]);

      if (fullResult.rows.length === 0) {
        throw new Error('Error al obtener información actualizada del producto');
      }

      const item = fullResult.rows[0];

      return {
        id: item.id,
        quantity: item.quantity,
        location: item.location,
        created_at: item.created_at,
        updated_at: item.updated_at,
        valuation_item_id: item.valuation_item_id,
        valuation_item: item.valuation_item_id ? {
          category_id: item.category_id,
          subcategory_id: item.subcategory_id,
          brand_id: item.brand_id,
          status: item.status,
          features: item.features,
          final_sale_price: parseFloat(item.final_sale_price || 0),
          category_name: item.category_name,
          subcategory_name: item.subcategory_name || item.otr_product_name,
          brand_name: item.brand_name
        } : undefined
      };

    } catch (error) {
      if (dbClient) {
        await dbClient.query('ROLLBACK');
      }
      throw error;
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }

  /**
   * Update the PHYSICAL-STORE sale price of an inventory item.
   * - Products from valuations -> updates valuation_items.final_sale_price
   * - Other products (OTRP...) -> updates otherprods_items.sale_unit_price
   *
   * El precio de tienda física y el de tienda en línea (valuation_items.online_price)
   * son INDEPENDIENTES: editar uno no toca el otro (decisión de Pablo).
   * Antes esto rechazaba los productos ya publicados con el mensaje "actualiza el precio
   * desde la preparación de la tienda en línea", pero ese flujo edita online_price, no
   * final_sale_price — así que el precio físico de un producto publicado se quedaba sin
   * forma de editarse. Ese bloqueo se eliminó.
   */
  async updateInventoryPrice(
    inventoryId: string,
    newPrice: number,
    userId: number,
    reason?: string
  ): Promise<{ id: string; final_sale_price: number; online_store_ready: boolean }> {
    let dbClient: PoolClient | undefined;
    try {
      dbClient = await pool.connect();
      await dbClient.query('BEGIN');

      const checkQuery = `
        SELECT
          i.id,
          i.valuation_item_id,
          vi.online_store_ready,
          vi.final_sale_price AS old_price
        FROM inventario i
        LEFT JOIN valuation_items vi ON i.valuation_item_id = vi.id
        WHERE i.id = $1
      `;
      const checkResult = await dbClient.query(checkQuery, [inventoryId]);

      if (checkResult.rows.length === 0) {
        throw new Error('Producto no encontrado en inventario');
      }

      const row = checkResult.rows[0];
      const isOtr = typeof inventoryId === 'string' && inventoryId.startsWith('OTRP');

      if (!isOtr && row.valuation_item_id) {
        // Se actualiza el precio de tienda física aunque el producto esté publicado
        // en línea; su online_price no se modifica (precios independientes).
        await dbClient.query(
          `UPDATE valuation_items SET final_sale_price = $1, updated_at = NOW() WHERE id = $2`,
          [newPrice, row.valuation_item_id]
        );
      } else if (isOtr) {
        await dbClient.query(
          `UPDATE otherprods_items SET sale_unit_price = $1, updated_at = NOW() WHERE sku = $2`,
          [newPrice, inventoryId]
        );
      } else {
        throw new Error('No se puede actualizar el precio de este producto');
      }

      console.log(
        `Inventory price update: Product ${inventoryId} price changed from ${row.old_price} to ${newPrice} by user ${userId}. Reason: ${reason || 'No especificado'}`
      );

      await dbClient.query('COMMIT');

      return {
        id: inventoryId,
        final_sale_price: newPrice,
        online_store_ready: row.online_store_ready === true
      };
    } catch (error) {
      if (dbClient) {
        await dbClient.query('ROLLBACK');
      }
      throw error;
    } finally {
      if (dbClient) {
        dbClient.release();
      }
    }
  }
}
