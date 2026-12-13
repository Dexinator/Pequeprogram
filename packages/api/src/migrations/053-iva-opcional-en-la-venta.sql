-- 053 — IVA opcional en la venta y en el ticket.
--
-- Pablo, 8-dic-2026: "Lo del IVA lo necesito solo en algunas en el caso de que
-- lo soliciten y habría que agregar el 16% porque no está incluido en los
-- artículos. Solo para que lo muestre y como opcional únicamente si se marca
-- una casilla, a decisión de la cajera que marca la casilla."
--
-- O sea: los precios NO traen IVA, se suma al total, y solo cuando la cajera
-- marca la casilla. No es facturación (sin RFC ni timbrado): el ticket desglosa
-- el impuesto y el total cobrado lo incluye.
--
-- Se guarda la tasa además del importe porque el 16% puede cambiar y un ticket
-- reimpreso dentro de un año tiene que seguir diciendo lo que se cobró ese día.
-- Las dos columnas van en 0 por omisión, que es el caso de siempre.

ALTER TABLE sales
  ADD COLUMN IF NOT EXISTS tax_rate   NUMERIC(5,2)  NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN sales.tax_rate   IS 'Tasa de impuesto aplicada en porcentaje (16 = IVA). 0 = la venta no lleva impuesto.';
COMMENT ON COLUMN sales.tax_amount IS 'Impuesto en pesos sumado al total. total_amount ya lo incluye.';
