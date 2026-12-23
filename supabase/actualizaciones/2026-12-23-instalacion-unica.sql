-- ============================================================================
-- 2026-12-23 · INSTALACIÓN ÚNICA DEL DÍA (facturas + recargo + disparadores)
-- ============================================================================
-- Este fichero junta, en orden y de forma IDEMPOTENTE (se puede ejecutar
-- aunque ya se haya aplicado algo, no duplica nada), las 3 actualizaciones
-- del 23-12-2026 que necesita el panel:
--
--   1. Facturas oficiales A4: tabla oms_facturas + columna «facturacion» en
--      oms_ajustes + RLS. SIN ESTO, la pestaña Facturación de Ajustes y el
--      botón Generar factura dan el error
--      «Could not find the 'facturacion' column of 'oms_ajustes'
--       in the schema cache».
--   2. Recargo de equivalencia en las facturas (re_porcentaje / re_importe).
--   3. Separación de disparadores entre apps que comparten auth
--      (ya_handle_new_user / sha_handle_new_user + limpieza de perfiles).
--
-- Instalación: Supabase → SQL Editor → pegar TODO este fichero → Run.
-- Al terminar, recarga el panel (Ctrl+F5) y la pestaña Facturación ya guarda.
-- ============================================================================


-- ══════════════════════ COMIENZA: 2026-12-23-facturas.sql ══════════════════════

-- ───────────────────────────────────────────────────────────────────────────
-- 2026-12-23 · Facturas oficiales para clientes
--
-- El panel puede emitir facturas A4 (imprimibles / PDF) sobre cualquier
-- pedido, con número de factura tecleado a mano en el momento de generarla:
--
--   1. Columna jsonb «facturacion» en oms_ajustes: datos fiscales del emisor
--      (razón social, NIF, dirección…), impuestos por defecto (IVA %, modo
--      «IVA incluido» o «añadido», retención IRPF %), logotipo del encabezado
--      y texto legal del pie. Se edita en Ajustes → Facturación (solo admin).
--   2. Tabla oms_facturas: cada factura guarda UNA COPIA FJA (snapshot) de
--      todo lo imprimible — datos del cliente, del emisor, líneas, impuestos
--      y totales calculados — para que reimprimir años después dé siempre la
--      misma factura aunque cambien los ajustes o el pedido.
--   3. RLS: el personal del panel lee; SOLO la administración emite o anula.
--   4. Integridad: número de factura único (constraint) y un pedido solo puede
--      tener una factura NO anulada (índice parcial único).
--
-- Una factura «anulada» no se borra: queda con su número y el estado visible
-- (práctica contable normal: la serie es hueca y la anulación queda trazada).
--
-- Instalación: Supabase → SQL Editor → pegar TODO → Run (idempotente).
-- ───────────────────────────────────────────────────────────────────────────

-- ─── 1 · Ajustes de facturación (Ajustes → Facturación) ────────────────────

alter table public.oms_ajustes
  add column if not exists facturacion jsonb not null default '{}'::jsonb;

comment on column public.oms_ajustes.facturacion is
  'Datos del emisor para facturas (nombre fiscal, NIF, dirección, contacto), impuestos por defecto (ivaPorcentaje, ivaIncluido, irpfPorcentaje), logo del encabezado, prefijo de sugerencia de numeración, notas y texto legal del pie. Editable en Ajustes → Facturación.';

-- ─── 2 · Tabla de facturas ─────────────────────────────────────────────────

create table if not exists public.oms_facturas (
  id uuid primary key default gen_random_uuid(),
  numero text not null unique,
  pedido uuid references public.oms_pedidos (id) on delete set null,
  cliente jsonb not null default '{}'::jsonb,
  emisor jsonb not null default '{}'::jsonb,
  lineas jsonb not null default '[]'::jsonb,
  fecha date not null default current_date,
  subtotal numeric(10, 2) not null default 0,
  envio numeric(10, 2) not null default 0,
  iva_porcentaje numeric(5, 2) not null default 0,
  iva_incluido boolean not null default true,
  iva_importe numeric(10, 2) not null default 0,
  base_imponible numeric(10, 2) not null default 0,
  irpf_porcentaje numeric(5, 2) not null default 0,
  irpf_importe numeric(10, 2) not null default 0,
  total numeric(10, 2) not null default 0,
  metodo text not null default '',
  notas text not null default '',
  pie_legal text not null default '',
  logo text not null default '',
  estado text not null default 'emitida'
    check (estado in ('emitida', 'anulada')),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);

comment on table public.oms_facturas is
  'Facturas emitidas desde el panel. Guardan snapshot de cliente, emisor, líneas e impuestos: reimprimir da SIEMPRE el mismo documento. El número lo teclea la administración al generarla (único). «anulada» conserva el registro y lo marca como no válido.';
comment on column public.oms_facturas.base_imponible is
  'Base imponible (sin IVA) calculada al emitir: total / (1 + IVA) si iva_incluido, o subtotal + envío si el IVA se añade.';

create index if not exists oms_facturas_fecha_idx on public.oms_facturas (fecha desc);
create index if not exists oms_facturas_pedido_idx on public.oms_facturas (pedido);

-- Un pedido solo puede tener UNA factura viva (las anuladas no cuentan):
create unique index if not exists oms_facturas_pedido_viva_idx
  on public.oms_facturas (pedido)
  where pedido is not null and estado = 'emitida';

-- ─── 3 · updated_at automático ─────────────────────────────────────────────

-- La función oms_set_actualizado_en ya existe (clientes-ficha); si el proyecto
-- viniera de cero, se crea aquí de nuevo (create or replace, idempotente).
create or replace function public.oms_set_actualizado_en()
returns trigger
language plpgsql
as $$
begin
  new.actualizado_en = now();
  return new;
end $$;

drop trigger if exists oms_facturas_actualizado on public.oms_facturas;
create trigger oms_facturas_actualizado
  before update on public.oms_facturas
  for each row execute function public.oms_set_actualizado_en();

-- ─── 4 · RLS: lectura para el personal, escritura SOLO admin ───────────────

alter table public.oms_facturas enable row level security;

drop policy if exists "oms lectura gestion" on public.oms_facturas;
create policy "oms lectura gestion" on public.oms_facturas
  for select to authenticated
  using (public.oms_es_personal());

drop policy if exists "oms escritura solo admin" on public.oms_facturas;
create policy "oms escritura solo admin" on public.oms_facturas
  for all to authenticated
  using (public.oms_es_admin()) with check (public.oms_es_admin());

-- ─── 5 · Grant a service_role (coherente con el resto de tablas OMS) ───────

grant all on public.oms_facturas to service_role;


-- ═════════════ COMIENZA: 2026-12-23b-recargo-equivalencia.sql ══════════════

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


-- ══════════ COMIENZA: 2026-12-23c-separacion-disparadores.sql ══════════════

-- 2026-12-23c — Separación de disparadores entre apps que comparten auth
-- Problema: en el proyecto compartido, cada cuenta nueva de auth.users creaba
-- perfil en la app de Yanira (ya_profiles → sección «Clientas» de su panel)
-- aunque fuera una cuenta interna de omshaddai (distribuidores, pruebas,
-- usuarios del panel), y un volcado posterior trajo clientas de Yanira al
-- listado de usuarios del panel de omshaddai. Esta migración:
--   1. ya_handle_new_user deja de crear perfiles para cuentas de omshaddai.
--   2. sha_handle_new_user solo crea perfiles de autor omshaddai.
--   3. Limpia ya_profiles contaminadas con cuentas internas de omshaddai.
--   4. Quita del panel de omshaddai las clientas reales de Yanira coladas.

-- ── 1 · ya_handle_new_user: saltar cuentas gestionadas por omshaddai ───────
create or replace function public.ya_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(new.raw_user_meta_data ->> 'origen', '') = 'oms'
     or lower(coalesce(new.email, '')) like '%@omshaddai.com' then
    return new;
  end if;
  insert into public.ya_profiles (id, nombre, apellidos, telefono)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'nombre', ''),
    coalesce(new.raw_user_meta_data ->> 'apellidos', ''),
    new.raw_user_meta_data ->> 'telefono'
  );
  return new;
end $function$;

-- ── 2 · sha_handle_new_user: solo autores de omshaddai ─────────────────────
create or replace function public.sha_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(new.raw_user_meta_data ->> 'origen', '') <> 'sha'
     and lower(coalesce(new.email, '')) not like '%@omshaddai.com' then
    return new;
  end if;
  insert into public.sha_profiles (id, email, role, display_name)
  values (
    new.id,
    new.email,
    case when lower(new.email) = 'superadmin@omshaddai.com' then 'superadmin' else 'colaborador' end,
    split_part(coalesce(new.email, 'autor'), '@', 1)
  )
  on conflict (id) do nothing;
  return new;
end $function$;

-- ── 3 · Limpieza de ya_profiles: cuentas internas de omshaddai fuera ───────
delete from public.ya_profiles p
using auth.users u
where p.id = u.id and (
  lower(u.email) like '%@omshaddai.com'
  or lower(u.email) in ('prueba@test.com', 'aj.movil73@gmail.com', 'chicogonzalez2026@gmail.com')
);

-- Ruben queda como staff de la app de Yanira (fuera del listado de clientas)
update public.ya_profiles
set rol = 'admin'
where id = (select id from auth.users where email = 'ruben.mdigital@gmail.com');

-- ── 4 · oms_usuarios: fuera las clientas reales de Yanira ──────────────────
delete from public.oms_usuarios u
using auth.users au
where u.id = au.id and lower(au.email) in (
  'yaiza.rr009@gmail.com',
  'alejandrags190101@gmail.com',
  'albacrespoabarca11@gmail.com'
);


-- ══════════════════════════════ COMPROBACIÓN FINAL ═════════════════════════
-- Debe listar: facturacion en oms_ajustes y la tabla oms_facturas con sus
-- políticas. Si ambas consultas devuelven filas, todo quedó aplicado.

select 'oms_ajustes.facturacion OK' as comprobacion
  from information_schema.columns
 where table_schema = 'public' and table_name = 'oms_ajustes'
   and column_name = 'facturacion';

select table_name, policy_name
  from pg_policies
 where schema_name = 'public' and table_name = 'oms_facturas';
