import { ThermalPrinter, PrinterTypes, CharacterSet } from 'node-thermal-printer';
import { TicketPayloadV1 } from '../types/ticket.types';

interface RenderResult {
  buffer: Buffer;
  preview: string;
}

const COLUMNS = 42;

/**
 * Renders a TicketPayload v1 to ESC/POS bytes for the Epson TM-T88IV.
 * Uses node-thermal-printer in buffer mode so the same code path can dry-run
 * (return the bytes) and live-print (send the same bytes to USB).
 *
 * Layout assumes 80mm paper at Font A (42 columns).
 */
export async function renderTicketToEscpos(
  payload: TicketPayloadV1,
  options: {
    showSkuPerItem: boolean;
    showStoreCredit: boolean;
    showSaleBarcode: boolean;
    copyLabel?: string | null;
  }
): Promise<RenderResult> {
  const printer = new ThermalPrinter({
    type: PrinterTypes.EPSON,
    interface: 'buffer',
    characterSet: CharacterSet.PC858_EURO,
    width: COLUMNS,
    options: { timeout: 5000 },
  });

  printer.alignCenter();
  printer.bold(true);
  printer.setTextSize(1, 1);
  printer.println(payload.business.name.toUpperCase());
  printer.bold(false);
  printer.setTextNormal();
  printer.println(payload.business.address);
  printer.println(`Tel. ${payload.business.phone}`);
  if (payload.business.rfc) printer.println(`RFC ${payload.business.rfc}`);
  if (options.copyLabel) {
    printer.bold(true);
    printer.println(`*** ${options.copyLabel} ***`);
    printer.bold(false);
  }
  printer.drawLine();

  printer.alignLeft();
  printer.println(`Venta:    #${String(payload.sale.id).padStart(6, '0')}`);
  printer.println(`Fecha:    ${formatDate(payload.sale.date)}`);
  printer.println(`Sucursal: ${payload.sale.location}`);
  printer.println(`Cajero:   ${payload.sale.cashier}`);
  if (payload.client) {
    printer.println(`Cliente:  ${payload.client.name}`);
  }
  printer.drawLine();

  for (const item of payload.items) {
    const qtyLine = `${item.quantity} x ${item.description}`;
    printer.println(wrap(qtyLine, COLUMNS));
    if (options.showSkuPerItem) {
      printer.println(`  ${item.sku}`);
    }
    printer.alignRight();
    printer.println(formatMoney(item.total));
    printer.alignLeft();
    printer.newLine();
  }

  printer.drawLine();
  printer.alignRight();
  // El renglón de subtotal solo tiene sentido cuando hay algo que lo separe
  // del total: un descuento, un impuesto, o los dos.
  if (payload.totals.discount_amount > 0 || payload.totals.tax_amount > 0) {
    printer.println(twoCol('Subtotal', formatMoney(payload.totals.subtotal), COLUMNS));
  }
  if (payload.totals.discount_amount > 0) {
    const discountLabel =
      payload.totals.discount_type === 'percentage'
        ? `Descuento (${formatPercent(payload.totals.discount_value)})`
        : 'Descuento';
    printer.println(twoCol(discountLabel, `-${formatMoney(payload.totals.discount_amount)}`, COLUMNS));
  }
  // IVA: solo cuando la cajera marcó la casilla. Va después del descuento
  // porque se calcula sobre lo que de verdad se cobra, y se suma al total.
  if (payload.totals.tax_amount > 0) {
    const taxLabel = payload.totals.tax_rate > 0
      ? `IVA (${formatPercent(payload.totals.tax_rate)})`
      : 'IVA';
    printer.println(twoCol(taxLabel, formatMoney(payload.totals.tax_amount), COLUMNS));
  }
  printer.bold(true);
  printer.println(twoCol('TOTAL', formatMoney(payload.totals.total), COLUMNS));
  printer.bold(false);
  for (const payment of payload.payments) {
    printer.println(twoCol(payment.label, formatMoney(payment.amount), COLUMNS));
  }
  // Efectivo recibido y cambio: solo si la cajera capturó el importe recibido.
  // Sin captura ambos llegan en null y el ticket sale igual que antes.
  if (payload.totals.cash_received !== null && payload.totals.change_given !== null) {
    printer.println(twoCol('Efectivo recibido', formatMoney(payload.totals.cash_received), COLUMNS));
    printer.bold(true);
    printer.println(twoCol('CAMBIO', formatMoney(payload.totals.change_given), COLUMNS));
    printer.bold(false);
  }
  printer.alignLeft();

  if (options.showStoreCredit && payload.store_credit_remaining !== null) {
    printer.drawLine();
    printer.alignCenter();
    printer.println('Crédito en tienda restante');
    printer.println(formatMoney(payload.store_credit_remaining));
  }

  if (payload.notes) {
    printer.drawLine();
    printer.alignLeft();
    printer.println(payload.notes);
  }

  printer.drawLine();
  printer.alignCenter();
  for (const line of payload.business.footer_lines) {
    printer.println(line);
  }
  if (payload.business.website) {
    printer.println(payload.business.website);
  }

  if (options.showSaleBarcode) {
    // Quiet zone above + tall bars so the handheld scanner can decode the
    // printed barcode reliably. The previous height of 60 dots (~7.5 mm) was
    // below what the scanner needs; 150 dots ≈ 18.75 mm at 8 dots/mm.
    // Narrow-bar width stays at the Epson default (3 dots).
    printer.newLine();
    printer.alignCenter();
    printer.code128(payload.sale.barcode.value, { height: 150 });
    printer.println(`Venta #${payload.sale.id}`);
    printer.newLine();
    printer.alignLeft();
  }

  printer.cut();

  const buffer = printer.getBuffer();
  return {
    buffer,
    preview: buffer.toString('latin1'),
  };
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City',
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function formatMoney(amount: number): string {
  return new Intl.NumberFormat('es-MX', {
    style: 'currency',
    currency: 'MXN',
    minimumFractionDigits: 2,
  }).format(amount);
}

function formatPercent(value: number): string {
  // Muestra 10 -> "10%", 12.5 -> "12.5%"
  return `${Number.isInteger(value) ? value : value.toFixed(2).replace(/\.?0+$/, '')}%`;
}

function twoCol(left: string, right: string, width: number): string {
  const padding = Math.max(1, width - left.length - right.length);
  return `${left}${' '.repeat(padding)}${right}`;
}

function wrap(text: string, width: number): string {
  if (text.length <= width) return text;
  const lines: string[] = [];
  let remaining = text;
  while (remaining.length > width) {
    let cut = remaining.lastIndexOf(' ', width);
    if (cut <= 0) cut = width;
    lines.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trimStart();
    if (lines.length === 1) {
      // continuation lines indent
      remaining = `  ${remaining}`;
    }
  }
  lines.push(remaining);
  return lines.join('\n');
}
