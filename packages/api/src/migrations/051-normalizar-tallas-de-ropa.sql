-- 051 — Unificar las tallas de ropa escritas de varias formas.
--
-- Pablo reportó el 1-dic-2026 que en el filtro de talla "están repetidas las
-- tallas de meses" y que el filtro "no funciona". Las dos quejas son lo mismo:
-- el filtro sí filtra, pero la misma talla está capturada de dos o tres
-- maneras, de épocas distintas de captura. Elegir "6 meses" devolvía 18 piezas
-- cuando de esa talla hay casi 200, así que desde el mostrador se lee como que
-- el filtro está roto.
--
-- La forma canónica es la del catálogo `clothing_sizes` (grupo 'general'):
--   0m 3m 6m 9m 12m 18m 2a 3a 4a 5a 6a 7a 8a 9a
-- y en calzado, los centímetros van pegados: 21cm, 22cm, …
--
-- Esta migración solo toca lo que no tiene ambigüedad:
--   "6 meses" → "6m",  "2 años" → "2a",  "0-3 meses" → "0m",  "23 cm" → "23cm"
-- Son 78 artículos de ropa y 9 de calzado.
--
-- LO QUE NO TOCA, A PROPÓSITO: los 106 artículos de Calzado Niña y Calzado
-- Niño cuya talla es un número suelto (0, 2, 3, 4, 5, 6, 7, 9, 12, 18). Ahí no
-- se puede saber desde los datos si "12" son 12 meses, 12 años o el número
-- mexicano de calzado: la escalera 0·2·3·4·5·6·7·9·12·18 se parece a la de
-- ropa sin el sufijo, pero no hay nada que lo confirme. Requiere que el
-- negocio decida; mientras tanto se quedan como están, visibles en el filtro.
--
-- Tampoco toca CH/G/XG de Ropa de Dama (6 artículos), donde el catálogo usa
-- XS/S/M/L/XL, ni "Ch 10"/"M 12"/"G 14" (372 artículos), que el catálogo ahora
-- escribe "Ch 10-11"/"M 12-13"/"G 14-15": decidir cuál de las dos formas gana
-- cambia lo que el valuador ofrece, y es decisión del negocio.
--
-- Es idempotente: una segunda corrida no encuentra nada que cambiar.

DO $$
DECLARE
  v_meses integer;
  v_anios integer;
  v_cero integer;
  v_cm integer;
BEGIN
  -- "6 meses", "6  meses", "9 mes" → "6m", "9m"
  WITH cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(
             vi.features, '{talla}',
             to_jsonb(regexp_replace(trim(vi.features->>'talla'),
                                     '^([0-9]{1,2}) *mes(es)?$', '\1m'))
           ),
           updated_at = NOW()
      FROM subcategories s
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND trim(vi.features->>'talla') ~ '^[0-9]{1,2} *mes(es)?$'
    RETURNING 1
  )
  SELECT count(*) INTO v_meses FROM cambiados;

  -- "2 años", "2 año" → "2a"
  WITH cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(
             vi.features, '{talla}',
             to_jsonb(regexp_replace(trim(vi.features->>'talla'),
                                     '^([0-9]{1,2}) *a(ñ|n)os?$', '\1a'))
           ),
           updated_at = NOW()
      FROM subcategories s
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND trim(vi.features->>'talla') ~ '^[0-9]{1,2} *a(ñ|n)os?$'
    RETURNING 1
  )
  SELECT count(*) INTO v_anios FROM cambiados;

  -- "0-3 meses" → "0m": en el catálogo, 0m es justo el tramo de 0 a 3 meses
  -- (3m empieza a los 3), así que es la misma talla escrita a la antigua.
  WITH cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(vi.features, '{talla}', to_jsonb('0m'::text)),
           updated_at = NOW()
      FROM subcategories s
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND trim(vi.features->>'talla') ~* '^0 *-? *3 *mes(es)?$'
    RETURNING 1
  )
  SELECT count(*) INTO v_cero FROM cambiados;

  -- "23 cm" → "23cm": el catálogo de calzado los escribe pegados.
  WITH cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(
             vi.features, '{talla}',
             to_jsonb(regexp_replace(trim(vi.features->>'talla'),
                                     '^([0-9]{1,2}(\.[0-9])?) +cm$', '\1cm'))
           ),
           updated_at = NOW()
      FROM subcategories s
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND trim(vi.features->>'talla') ~ '^[0-9]{1,2}(\.[0-9])? +cm$'
    RETURNING 1
  )
  SELECT count(*) INTO v_cm FROM cambiados;

  RAISE NOTICE '051: % en meses, % en años, % de "0-3 meses", % en centímetros.',
    v_meses, v_anios, v_cero, v_cm;
END $$;
