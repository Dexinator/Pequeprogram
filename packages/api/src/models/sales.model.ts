import { BaseModel } from './index';

export type DiscountType = 'percentage' | 'fixed_amount';

export interface Sale extends BaseModel {
  client_id?: number;
  client_name?: string;
  user_id: number;
  sale_date: Date;
  total_amount: number;
  discount_type?: DiscountType | null;
  discount_value?: number;
  discount_amount?: number;
  /** Tasa de impuesto aplicada, en porcentaje. 0 = la venta no lleva IVA. */
  tax_rate?: number;
  /** Impuesto en pesos. total_amount ya lo incluye. */
  tax_amount?: number;
  /** Efectivo recibido del cliente. null = la cajera no lo capturó. */
  cash_received?: number | null;
  /** Cambio entregado, calculado en el backend. null = no aplica. */
  change_given?: number | null;
  payment_method?: string; // Deprecated - mantener para compatibilidad
  status: 'completed' | 'cancelled' | 'refunded';
  location: string;
  notes?: string;
  items?: SaleItem[];
  payment_details?: PaymentDetail[];
  client?: {
    id: number;
    name: string;
    phone: string;
    email?: string;
  };
}

export interface PaymentDetail extends BaseModel {
  sale_id: number;
  payment_method: string;
  amount: number;
  notes?: string;
}

export interface SaleItem extends BaseModel {
  sale_id: number;
  inventario_id: string;
  quantity_sold: number;
  unit_price: number;
  total_price: number;
  notes?: string;
  /** Descripción legible del artículo, la misma que imprime el ticket. */
  description?: string;
  // Información del producto (joined)
  product_info?: {
    category_name?: string;
    subcategory_name?: string;
    brand_name?: string;
    features?: any;
    available_quantity?: number;
  };
}

// DTOs para request/response

export interface CreateSaleDto {
  client_id?: number;
  client_name?: string;
  payment_method?: string; // Deprecated - mantener para compatibilidad
  payment_details: CreatePaymentDetailDto[];
  notes?: string;
  items: CreateSaleItemDto[];
  discount_type?: DiscountType | null;
  discount_value?: number;
  /**
   * El cliente pidió el IVA: la cajera marcó la casilla. El impuesto se SUMA
   * al total (los precios no lo traen incluido). Si no viene, la venta se
   * cobra como siempre, sin impuesto.
   */
  apply_tax?: boolean;
  /** Tasa a aplicar en porcentaje. Si no viene, DEFAULT_TAX_RATE (16). */
  tax_rate?: number;
  /**
   * Efectivo que entregó el cliente. Opcional: si no viene, la venta se procesa
   * igual que siempre y no se guarda nada. El cambio NO se recibe del front,
   * se calcula aquí (ver resolveChangeGiven).
   */
  cash_received?: number | null;
}

/**
 * Cambio a devolver dado el efectivo recibido y lo que se cobró en efectivo.
 * Devuelve null cuando no aplica (no se capturó importe, o la venta no tuvo
 * pago en efectivo). Nunca negativo: si el cliente dio menos de lo que debía
 * en efectivo no hay cambio, y la venta NO se bloquea por eso (es un dato
 * auxiliar de mostrador, no una validación de cobro).
 */
export function resolveChangeGiven(
  cashReceived?: number | null,
  cashCharged?: number | null
): number | null {
  const received = Number(cashReceived);
  if (!cashReceived || !Number.isFinite(received) || received <= 0) return null;

  const charged = Number(cashCharged) || 0;
  if (charged <= 0) return null;

  const change = Math.max(0, received - charged);
  return Math.round(change * 100) / 100;
}

/**
 * Resuelve el descuento en pesos a aplicar sobre un subtotal.
 * - 'percentage': value es un porcentaje (0-100)
 * - 'fixed_amount': value es un importe en pesos
 * El resultado se acota a [0, subtotal] y se redondea a 2 decimales.
 */
export function resolveDiscountAmount(
  subtotal: number,
  type?: DiscountType | string | null,
  value?: number | null
): number {
  const v = Number(value) || 0;
  if (!type || v <= 0) return 0;

  let amount = 0;
  if (type === 'percentage') {
    amount = subtotal * (v / 100);
  } else if (type === 'fixed_amount') {
    amount = v;
  } else {
    return 0;
  }

  amount = Math.max(0, Math.min(amount, subtotal));
  return Math.round(amount * 100) / 100;
}

/** IVA mexicano. Vive aquí para que el backend sea el único que lo decide. */
export const DEFAULT_TAX_RATE = 16;

/**
 * Resuelve el impuesto en pesos a sumar sobre una base ya neta de descuento.
 * Devuelve 0 cuando la cajera no marcó la casilla, que es el caso normal.
 * La tasa se acota a [0, 100] y el importe se redondea a 2 decimales.
 */
export function resolveTaxAmount(
  base: number,
  applyTax?: boolean | null,
  rate?: number | null
): { taxRate: number; taxAmount: number } {
  if (!applyTax) return { taxRate: 0, taxAmount: 0 };

  const pedida = Number(rate);
  const tasa = Number.isFinite(pedida) && pedida > 0
    ? Math.min(pedida, 100)
    : DEFAULT_TAX_RATE;

  const importe = Math.max(0, Math.round(base * (tasa / 100) * 100) / 100);
  return { taxRate: tasa, taxAmount: importe };
}

export interface CreatePaymentDetailDto {
  payment_method: string;
  amount: number;
  notes?: string;
}

export interface CreateSaleItemDto {
  inventario_id: string;
  quantity_sold: number;
  unit_price: number;
  notes?: string;
}

export interface SaleQueryParams {
  client_id?: number;
  user_id?: number;
  status?: string;
  payment_method?: string;
  start_date?: string;
  end_date?: string;
  location?: string;
  search?: string;
  page?: number;
  limit?: number;
}

export interface InventoryCategoryStats {
  category_id: number | null;
  category_name: string;
  items: number;        // renglones de inventario
  quantity: number;     // piezas
  sale_value: number;   // a precio de venta
  cost_value: number;   // a costo de compra
}

export interface InventoryStats {
  total_items: number;
  total_quantity: number;
  /** Valor a precio de venta (lo que se cobraría si se vendiera todo). */
  total_sale_value: number;
  /** Valor a costo (lo que costó comprarlo). Es el dato contable. */
  total_cost_value: number;
  by_category: InventoryCategoryStats[];
}

export interface InventorySearchParams {
  q?: string; // término de búsqueda
  category_id?: number;
  subcategory_id?: number;
  location?: string;
  /** @deprecated usar `availability`. Se conserva para no romper llamadas existentes. */
  available_only?: boolean; // solo productos con stock > 0
  /** 'available' = stock > 0 | 'unavailable' = stock agotado | 'all' = ambos */
  availability?: 'available' | 'unavailable' | 'all';
  /**
   * Filtros por características, pedidos por Pablo (Slack, 25-nov-2026): *"la
   * idea es poder localizar un artículo más fácilmente"*. `modelo` y `tipo`
   * son los mismos campos que captura el valuador y viven en
   * `valuation_items.features`; `talla` es la de ropa y calzado.
   */
  brand_id?: number;
  modelo?: string;
  tipo?: string;
  talla?: string;
  page?: number;
  limit?: number;
}

/** Valores que de verdad existen en inventario, para armar los desplegables. */
export interface InventoryFilterOptions {
  brands: { id: number; name: string }[];
  modelos: string[];
  tipos: string[];
  tallas: string[];
}

export interface InventoryItem {
  id: string;
  quantity: number;
  location: string;
  created_at: Date;
  updated_at: Date;
  valuation_item_id?: number;
  // Información del producto relacionado
  valuation_item?: {
    category_id: number | null;
    subcategory_id: number | null;
    brand_id?: number | null;
    status: string | null;
    features: any;
    final_sale_price?: number | null;
    category_name?: string | null;
    subcategory_name?: string | null;
    brand_name?: string | null;
    images?: any;
  };
}