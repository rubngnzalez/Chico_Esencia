-- ───────────────────────────────────────────────────────────────────────────
-- 2026-12-23b · Recargo de equivalencia en las facturas
--
-- Añade el RECARGO DE EQUIVALENCIA (RE, 5,2 % sobre la base cuando el IVA es
-- 21 %) a las facturas del panel: solo aplica a ventas a revendedores finales
-- que no facturan con su propio IVA (régimen simplificado / equivalencia).
-- Por defecto viene a 0 (desactivado) y se decide en cada factura, con el
-- valor por defecto editable en Ajustes → Facturación.
--
--   · re_porcentaje → tipo aplicado en esa factura (0 = sin recargo).
--   · re_importe    → cuantía calculada sobre la base imponible al emitir.
--
-- El total queda: base + IVA + recargo de equivalencia − IRPF (si lo hay).
-- Con «IVA incluido» el recargo se AÑADE encima del total pagado (el cliente
-- paga más: es así como funciona el régimen).
--
-- Instalación: Supabase → SQL Editor → pegar TODO → Run (idempotente).
-- ───────────────────────────────────────────────────────────────────────────

alter table public.oms_facturas
  add column if not exists re_porcentaje numeric(5, 2) not null default 0;

alter table public.oms_facturas
  add column if not exists re_importe numeric(10, 2) not null default 0;

comment on column public.oms_facturas.re_porcentaje is
  'Recargo de equivalencia aplicado (%) — 0 = sin recargo. Valor típico: 5,2 con IVA 21.';
comment on column public.oms_facturas.re_importe is
  'Cuantía del recargo de equivalencia, calculada sobre la base imponible al emitir la factura.';
