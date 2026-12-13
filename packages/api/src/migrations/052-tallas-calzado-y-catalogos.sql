-- 052 — Cerrar el tema de las tallas con las decisiones de Pablo (8-dic-2026).
--
-- La 051 unificó lo que no tenía ambigüedad y dejó tres cosas pendientes de
-- decisión del negocio. Pablo contestó las tres:
--
--   1. Los números sueltos de calzado: "deben de ser edades los de 0 a 7 en
--      años y de 9, 12 y 18 son meses porque en ningún lado tengo tallas más
--      allá de 8 años". Y además: en la etiqueta lo que debe imprimirse son
--      los centímetros, no la edad, igual que lo que ofrece el valuador.
--   2. "Ch 10" contra "Ch 10-11": "nos quedamos con lo que hoy ofrece el
--      valuador", o sea las formas con rango.
--   3. Ropa de Dama: "sí, efectivamente Ch es S y G es L".
--
-- Y hay una causa raíz que esta migración también tapa: el catálogo
-- `clothing_sizes` tenía el renglón "23 cm" con espacio, mientras la 051
-- normalizó los datos a "23cm". Por eso volvieron a aparecer "23 cm" el 4 y
-- el 8 de diciembre: cada captura nueva los recreaba. Se arregla el catálogo,
-- no solo los datos.
--
-- De paso se alinea `feature_definitions.options` de la talla con
-- `clothing_sizes`. Hoy la captura de ropa usa el catálogo (el formulario de
-- ropa pide /api/clothing/sizes), pero esas opciones siguen guardando las
-- formas viejas ("6 meses", "2 años", "CH", "G", "XG") y en calzado están
-- vacías: es exactamente el mismo duplicado esperando a que alguien use ese
-- camino. Las dos listas quedan diciendo lo mismo.
--
-- Es idempotente: una segunda corrida no encuentra nada que cambiar.

DO $$
DECLARE
  v_catalogo integer;
  v_calzado  integer;
  v_general  integer;
  v_dama     integer;
  v_opciones integer;
BEGIN
  -- 1. El catálogo de calzado escribía "23 cm" separado; el resto de la
  --    escalera va pegado (21cm, 22cm, 24cm, 25cm). Fuente del duplicado.
  WITH cambiados AS (
    UPDATE clothing_sizes
       SET size_value = '23cm'
     WHERE category_group = 'calzado' AND trim(size_value) = '23 cm'
    RETURNING 1
  )
  SELECT count(*) INTO v_catalogo FROM cambiados;

  -- Y los artículos que se capturaron con esa forma entre la 051 y hoy.
  UPDATE valuation_items vi
     SET features = jsonb_set(vi.features, '{talla}', to_jsonb('23cm'::text)),
         updated_at = NOW()
    FROM subcategories s
   WHERE s.id = vi.subcategory_id
     AND s.is_clothing = true
     AND trim(vi.features->>'talla') = '23 cm';

  -- 2. Calzado: el número suelto es la edad, y en el catálogo cada escalón
  --    lleva la edad con sus centímetros. "4" (4 años) pasa a ser
  --    "4-5a 16.5-17cm", que es el escalón que empieza a los 4 años.
  WITH mapa(suelto, catalogo) AS (
    VALUES ('0',  '0-6m 8-10cm'),
           ('9',  '9-12m 11.5-12cm'),
           ('12', '12-18m 12.5-13cm'),
           ('18', '18-24m 13.5-14cm'),
           ('2',  '2-3a 14.5-15cm'),
           ('3',  '3-4a 15.5-16cm'),
           ('4',  '4-5a 16.5-17cm'),
           ('5',  '5-6a 17.5-18cm'),
           ('6',  '6-7a 18.5-19cm'),
           ('7',  '7-8a 19.5-20cm')
  ), cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(vi.features, '{talla}', to_jsonb(m.catalogo)),
           updated_at = NOW()
      FROM subcategories s, mapa m
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND lower(s.name) LIKE '%calzado%'
       AND trim(vi.features->>'talla') = m.suelto
    RETURNING 1
  )
  SELECT count(*) INTO v_calzado FROM cambiados;

  -- 3. Ropa de niño y niña: gana la forma con rango, la que ofrece el valuador.
  WITH mapa(viejo, nuevo) AS (
    VALUES ('ch 10', 'Ch 10-11'),
           ('m 12',  'M 12-13'),
           ('g 14',  'G 14-15')
  ), cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(vi.features, '{talla}', to_jsonb(m.nuevo)),
           updated_at = NOW()
      FROM subcategories s, mapa m
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND lower(s.name) NOT LIKE '%calzado%'
       AND lower(s.name) NOT LIKE '%dama%'
       AND lower(s.name) NOT LIKE '%maternidad%'
       AND lower(trim(vi.features->>'talla')) = m.viejo
    RETURNING 1
  )
  SELECT count(*) INTO v_general FROM cambiados;

  -- 4. Dama y maternidad: las tallas en español pasan a la nomenclatura del
  --    catálogo. CH es S y G es L, confirmado por Pablo; XCH y XG siguen la
  --    misma escalera.
  WITH mapa(viejo, nuevo) AS (
    VALUES ('XCH', 'XS'),
           ('CH',  'S'),
           ('G',   'L'),
           ('XG',  'XL')
  ), cambiados AS (
    UPDATE valuation_items vi
       SET features = jsonb_set(vi.features, '{talla}', to_jsonb(m.nuevo)),
           updated_at = NOW()
      FROM subcategories s, mapa m
     WHERE s.id = vi.subcategory_id
       AND s.is_clothing = true
       AND (lower(s.name) LIKE '%dama%' OR lower(s.name) LIKE '%maternidad%')
       AND upper(trim(vi.features->>'talla')) = m.viejo
    RETURNING 1
  )
  SELECT count(*) INTO v_dama FROM cambiados;

  -- 5. Las opciones del formulario dinámico quedan diciendo lo mismo que el
  --    catálogo. El grupo se deduce del nombre de la subcategoría, igual que
  --    hace clothing.service.ts (getCategoryGroupBySubcategory).
  WITH opciones AS (
    SELECT category_group, jsonb_agg(size_value ORDER BY display_order) AS lista
      FROM clothing_sizes
     GROUP BY category_group
  ), cambiados AS (
    UPDATE feature_definitions fd
       SET options = o.lista
      FROM subcategories s, opciones o
     WHERE fd.subcategory_id = s.id
       AND fd.name = 'talla'
       AND s.is_clothing = true
       AND o.category_group = CASE
             WHEN lower(s.name) LIKE '%calzado%' THEN 'calzado'
             WHEN lower(s.name) LIKE '%dama%' OR lower(s.name) LIKE '%maternidad%'
               THEN 'dama_maternidad'
             ELSE 'general'
           END
       AND fd.options IS DISTINCT FROM o.lista
    RETURNING 1
  )
  SELECT count(*) INTO v_opciones FROM cambiados;

  RAISE NOTICE '052: % renglón(es) del catálogo, % de calzado, % de ropa (Ch 10 → Ch 10-11), % de dama, % listas de opciones.',
    v_catalogo, v_calzado, v_general, v_dama, v_opciones;
END $$;
