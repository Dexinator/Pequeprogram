import { z } from 'zod';

export const ticketPayloadSchema = z.object({
  version: z.literal(1),
  business: z.object({
    name: z.string(),
    address: z.string(),
    phone: z.string(),
    rfc: z.string().nullable(),
    website: z.string().nullable(),
    logo_url: z.string().nullable(),
    footer_lines: z.array(z.string()),
  }),
  sale: z.object({
    id: z.number(),
    date: z.string(),
    location: z.string(),
    cashier: z.string(),
    barcode: z.object({
      value: z.string(),
      format: z.literal('CODE128'),
    }),
  }),
  client: z
    .object({
      id: z.number().nullable(),
      name: z.string(),
      phone: z.string().nullable(),
    })
    .nullable(),
  items: z.array(
    z.object({
      sku: z.string(),
      description: z.string(),
      quantity: z.number(),
      unit_price: z.number(),
      total: z.number(),
    })
  ),
  totals: z.object({
    items_count: z.number(),
    subtotal: z.number(),
    // Campos de descuento con default para retrocompatibilidad con
    // tickets emitidos por un API que aún no los incluya.
    discount_type: z.enum(['percentage', 'fixed_amount']).nullable().default(null),
    discount_value: z.number().default(0),
    discount_amount: z.number().default(0),
    // IVA opcional, con default por la misma razón: un API anterior no lo manda.
    tax_rate: z.number().default(0),
    tax_amount: z.number().default(0),
    total: z.number(),
    // Efectivo recibido / cambio: igual que el descuento, con default para
    // retrocompatibilidad con un API que aún no los mande.
    cash_received: z.number().nullable().default(null),
    change_given: z.number().nullable().default(null),
  }),
  payments: z.array(
    z.object({
      method: z.string(),
      label: z.string(),
      amount: z.number(),
      notes: z.string().nullable(),
    })
  ),
  store_credit_remaining: z.number().nullable(),
  notes: z.string().nullable(),
});

export const labelPayloadSchema = z.object({
  version: z.literal(1),
  business_name: z.string(),
  sku: z.string(),
  description: z.string(),
  brand: z.string().nullable(),
  size: z.string().nullable(),
  price: z.object({
    amount: z.number(),
    currency: z.literal('MXN'),
    formatted: z.string(),
  }),
  modality: z.enum(['compra', 'consignacion', 'credito_tienda', 'otros', 'desconocida']),
  inventory_date: z.string().nullable(),
  barcode: z.object({
    value: z.string(),
    format: z.literal('CODE128'),
  }),
});

export const printOptionsSchema = z
  .object({
    show_sku_per_item: z.boolean().optional(),
    show_store_credit: z.boolean().optional(),
    show_sale_barcode: z.boolean().optional(),
  })
  .optional();
