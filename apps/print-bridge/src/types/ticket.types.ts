/**
 * Mirror of packages/api/src/models/ticket.model.ts. Kept in sync manually
 * with the backend contract — see the version field. If the backend bumps
 * to v2, both sides must be updated together.
 */

export interface TicketPayloadV1 {
  version: 1;
  business: TicketBusiness;
  sale: TicketSale;
  client: TicketClient | null;
  items: TicketItem[];
  totals: TicketTotals;
  payments: TicketPayment[];
  store_credit_remaining: number | null;
  notes: string | null;
}

export interface TicketBusiness {
  name: string;
  address: string;
  phone: string;
  rfc: string | null;
  website: string | null;
  logo_url: string | null;
  footer_lines: string[];
}

export interface TicketSale {
  id: number;
  date: string;
  location: string;
  cashier: string;
  barcode: {
    value: string;
    format: 'CODE128';
  };
}

export interface TicketClient {
  id: number | null;
  name: string;
  phone: string | null;
}

export interface TicketItem {
  sku: string;
  description: string;
  quantity: number;
  unit_price: number;
  total: number;
}

export interface TicketPayment {
  method: string;
  label: string;
  amount: number;
  notes: string | null;
}

export interface TicketTotals {
  items_count: number;
  subtotal: number;
  discount_type: 'percentage' | 'fixed_amount' | null;
  discount_value: number;
  discount_amount: number;
  /** Tasa de impuesto en porcentaje. 0 = no se imprime renglón de IVA. */
  tax_rate: number;
  /** Impuesto en pesos, ya sumado en `total`. */
  tax_amount: number;
  total: number;
  /** Efectivo recibido del cliente. null = no se capturó, no se imprime. */
  cash_received: number | null;
  /** Cambio entregado. null = no aplica, no se imprime. */
  change_given: number | null;
}
