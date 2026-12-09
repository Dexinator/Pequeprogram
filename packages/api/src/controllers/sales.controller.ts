import { Request, Response } from 'express';
import asyncHandler from 'express-async-handler';
import { SalesService } from '../services/sales.service';
import { TicketService } from '../services/ticket.service';
import { LabelService } from '../services/label.service';
import { CreateSaleDto, SaleQueryParams, InventorySearchParams, resolveDiscountAmount, resolveTaxAmount } from '../models/sales.model';

const salesService = new SalesService();
const ticketService = new TicketService();
const labelService = new LabelService();

// @desc    Create new sale
// @route   POST /api/sales
// @access  Private
export const createSale = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user?.userId;
  
  if (!userId) {
    res.status(401);
    throw new Error('Usuario no autenticado');
  }

  const saleData: CreateSaleDto = req.body;

  // Convertir payment_method legacy a payment_details si es necesario
  if (!saleData.payment_details || saleData.payment_details.length === 0) {
    if (!saleData.payment_method) {
      res.status(400);
      throw new Error('Debe especificar payment_method o payment_details');
    }

    // Calcular el total neto (subtotal - descuento + impuesto) para el
    // payment_detail. El impuesto tiene que entrar aquí también: el servicio
    // valida que los pagos cuadren con el total, y si la casilla del IVA está
    // marcada el total lo incluye. Sin esto, cualquier venta con IVA que no
    // sea pago mixto se rechazaría por descuadre.
    const subtotal = saleData.items.reduce((sum, item) => sum + (item.unit_price * item.quantity_sold), 0);
    const discountAmount = resolveDiscountAmount(subtotal, saleData.discount_type, saleData.discount_value);
    const base = Math.round((subtotal - discountAmount) * 100) / 100;
    const { taxAmount } = resolveTaxAmount(base, saleData.apply_tax, saleData.tax_rate);
    const netTotal = Math.round((base + taxAmount) * 100) / 100;

    // Crear payment_details desde payment_method legacy
    saleData.payment_details = [{
      payment_method: saleData.payment_method,
      amount: netTotal,
      notes: undefined
    }];
  }

  if (!saleData.items || saleData.items.length === 0) {
    res.status(400);
    throw new Error('La venta debe tener al menos un item');
  }

  // Validar que cada item tenga los campos requeridos
  for (const item of saleData.items) {
    if (!item.inventario_id || !item.quantity_sold || !item.unit_price) {
      res.status(400);
      throw new Error('Todos los items deben tener inventario_id, quantity_sold y unit_price');
    }

    if (item.quantity_sold <= 0) {
      res.status(400);
      throw new Error('La cantidad vendida debe ser mayor a 0');
    }

    if (item.unit_price < 0) {
      res.status(400);
      throw new Error('El precio unitario no puede ser negativo');
    }
  }

  const sale = await salesService.createSale(userId, saleData);

  res.status(201).json({
    success: true,
    data: sale
  });
});

// @desc    Get all sales with filters
// @route   GET /api/sales
// @access  Private
export const getSales = asyncHandler(async (req: Request, res: Response) => {
  const params: SaleQueryParams = {
    client_id: req.query.client_id ? parseInt(req.query.client_id as string) : undefined,
    user_id: req.query.user_id ? parseInt(req.query.user_id as string) : undefined,
    status: req.query.status as string,
    payment_method: req.query.payment_method as string,
    location: req.query.location as string,
    start_date: req.query.start_date as string,
    end_date: req.query.end_date as string,
    search: req.query.search as string,
    page: req.query.page ? parseInt(req.query.page as string) : 1,
    limit: req.query.limit ? parseInt(req.query.limit as string) : 10
  };

  const result = await salesService.getSales(params);

  res.json({
    success: true,
    data: result.sales,
    pagination: {
      page: params.page || 1,
      limit: params.limit || 10,
      total: result.total,
      pages: Math.ceil(result.total / (params.limit || 10))
    }
  });
});

// @desc    Get single sale by ID
// @route   GET /api/sales/:id
// @access  Private
export const getSale = asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id);

  if (isNaN(id)) {
    res.status(400);
    throw new Error('ID de venta inválido');
  }

  const sale = await salesService.getSale(id);

  if (!sale) {
    res.status(404);
    throw new Error('Venta no encontrada');
  }

  res.json({
    success: true,
    data: sale
  });
});

// @desc    Search inventory items
// @route   GET /api/inventory/search
// @access  Private
// @desc    Estadísticas de inventario (valor a costo y a venta, con desglose
//          por categoría). Se calcula en la BD sobre todo el inventario.
// @route   GET /api/inventory/stats
// @access  Private (admin/manager — expone márgenes)
export const getInventoryStats = asyncHandler(async (_req: Request, res: Response) => {
  const stats = await salesService.getInventoryStats();

  res.json({
    success: true,
    data: stats
  });
});

export const searchInventory = asyncHandler(async (req: Request, res: Response) => {
  const params: InventorySearchParams = {
    q: req.query.q as string,
    category_id: req.query.category_id ? parseInt(req.query.category_id as string) : undefined,
    subcategory_id: req.query.subcategory_id ? parseInt(req.query.subcategory_id as string) : undefined,
    location: req.query.location as string,
    available_only: req.query.available_only === 'true',
    availability: ['available', 'unavailable', 'all'].includes(req.query.availability as string)
      ? (req.query.availability as 'available' | 'unavailable' | 'all')
      : undefined,
    brand_id: req.query.brand_id ? parseInt(req.query.brand_id as string) : undefined,
    modelo: (req.query.modelo as string) || undefined,
    tipo: (req.query.tipo as string) || undefined,
    talla: (req.query.talla as string) || undefined,
    page: req.query.page ? parseInt(req.query.page as string) : 1,
    limit: req.query.limit ? parseInt(req.query.limit as string) : 20
  };

  const result = await salesService.searchInventory(params);

  res.json({
    success: true,
    data: result.items,
    pagination: {
      page: params.page || 1,
      limit: params.limit || 20,
      total: result.total,
      pages: Math.ceil(result.total / (params.limit || 20))
    }
  });
});

// @desc    Valores existentes en inventario para los desplegables de filtros
// @route   GET /api/inventory/filter-options
// @access  Private
export const getInventoryFilterOptions = asyncHandler(async (req: Request, res: Response) => {
  const options = await salesService.getInventoryFilterOptions({
    category_id: req.query.category_id ? parseInt(req.query.category_id as string) : undefined,
    subcategory_id: req.query.subcategory_id
      ? parseInt(req.query.subcategory_id as string)
      : undefined,
    location: (req.query.location as string) || undefined,
    availability: ['available', 'unavailable', 'all'].includes(req.query.availability as string)
      ? (req.query.availability as 'available' | 'unavailable' | 'all')
      : undefined
  });

  res.json({
    success: true,
    data: options
  });
});

// @desc    Get available inventory items (shortcut for available_only=true)
// @route   GET /api/inventory/available
// @access  Private
export const getAvailableInventory = asyncHandler(async (req: Request, res: Response) => {
  const params: InventorySearchParams = {
    q: req.query.q as string,
    category_id: req.query.category_id ? parseInt(req.query.category_id as string) : undefined,
    subcategory_id: req.query.subcategory_id ? parseInt(req.query.subcategory_id as string) : undefined,
    location: req.query.location as string,
    available_only: true, // Forzar solo productos disponibles
    page: req.query.page ? parseInt(req.query.page as string) : 1,
    limit: req.query.limit ? parseInt(req.query.limit as string) : 20
  };

  const result = await salesService.searchInventory(params);

  res.json({
    success: true,
    data: result.items,
    pagination: {
      page: params.page || 1,
      limit: params.limit || 20,
      total: result.total,
      pages: Math.ceil(result.total / (params.limit || 20))
    }
  });
});

// @desc    Get sales statistics
// @route   GET /api/sales/stats
// @access  Private
export const getSalesStats = asyncHandler(async (req: Request, res: Response) => {
  const stats = await salesService.getSalesStats();

  res.json({
    success: true,
    data: stats
  });
});

// @desc    Get printable ticket payload for a sale (TicketPayload v1)
// @route   GET /api/sales/:id/ticket-payload
// @access  Private
export const getTicketPayload = asyncHandler(async (req: Request, res: Response) => {
  const id = parseInt(req.params.id);

  if (isNaN(id)) {
    res.status(400);
    throw new Error('ID de venta inválido');
  }

  const payload = await ticketService.buildTicketPayload(id);

  if (!payload) {
    res.status(404);
    throw new Error('Venta no encontrada');
  }

  res.json({
    success: true,
    data: payload,
  });
});

// @desc    Get printable label payload for an inventory item (LabelPayload v1)
// @route   GET /api/inventory/:id/label-payload
// @access  Private
export const getLabelPayload = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;

  if (!id) {
    res.status(400);
    throw new Error('ID de inventario inválido');
  }

  const payload = await labelService.buildLabelPayload(id);

  if (!payload) {
    res.status(404);
    throw new Error('Producto de inventario no encontrado');
  }

  res.json({
    success: true,
    data: payload,
  });
});

// @desc    Update inventory quantity
// @route   PUT /api/inventory/:id/quantity
// @access  Private (admin, manager)
export const updateInventoryQuantity = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { quantity, reason } = req.body;
  const userId = (req as any).user.id;

  if (quantity === undefined || quantity < 0) {
    res.status(400);
    throw new Error('La cantidad debe ser un número válido mayor o igual a 0');
  }

  const result = await salesService.updateInventoryQuantity(id, quantity, userId, reason);

  res.json({
    success: true,
    data: result
  });
});

// @desc    Update inventory item sale price (for items not yet published online)
// @route   PUT /api/inventory/:id/price
// @access  Private (admin, manager)
export const updateInventoryPrice = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params;
  const { price, reason } = req.body;
  const userId = (req as any).user.id;

  const priceNum = typeof price === 'number' ? price : parseFloat(price);
  if (priceNum === undefined || isNaN(priceNum) || priceNum < 0) {
    res.status(400);
    throw new Error('El precio debe ser un número válido mayor o igual a 0');
  }

  const result = await salesService.updateInventoryPrice(id, priceNum, userId, reason);

  res.json({
    success: true,
    data: result
  });
});
