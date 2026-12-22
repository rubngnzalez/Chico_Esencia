-- ─────────────────────────────────────────────────────────────────────────────
-- 2026-12-22 · Alta manual de pedidos desde el panel
--
-- Hasta ahora solo la Edge Function de Redsys (service_role) creaba pedidos.
-- Con esta política, la administración (rol admin del panel) puede crear
-- pedidos a mano desde Pedidos → «Nuevo pedido». Las líneas ya podían
-- escribirse con la política «oms modificacion solo admin» (for all).
--
-- Ejecutar en Supabase (SQL Editor) una sola vez.
-- ─────────────────────────────────────────────────────────────────────────────

drop policy if exists "oms alta manual admin" on public.oms_pedidos;
create policy "oms alta manual admin" on public.oms_pedidos
  for insert to authenticated
  with check (public.oms_es_admin());
