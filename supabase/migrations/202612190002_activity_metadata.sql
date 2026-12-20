-- Activity labels are user metadata. Exact GPS traces remain local; only activity summaries,
-- H3 cells and opted-in route evidence are synchronized by the existing RPCs.
alter table public.route_records add column if not exists activity_name text;
alter table public.network_activity_summaries add column if not exists activity_name text not null default '';

-- Keep the old RPC in place for already deployed clients. New clients use the six-argument
-- overload with distinct activity and territory labels.
create or replace function public.set_shared_activity_metadata(
  p_network_id uuid,
  p_activity_id text,
  p_activity_name text,
  p_territory_name text,
  p_route_color text,
  p_route_ids uuid[]
) returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare updated_count integer;
begin
  if not public.is_network_member(p_network_id) then raise exception 'network membership required'; end if;
  if length(btrim(coalesce(p_activity_name,'')))>48 or length(btrim(coalesce(p_territory_name,'')))>48 or p_route_color !~ '^#[0-9a-fA-F]{6}$' then
    raise exception 'invalid activity metadata';
  end if;
  if exists(
    select 1 from unnest(coalesce(p_route_ids,'{}'::uuid[])) requested(id)
    where not exists(select 1 from public.route_records r where r.id=requested.id and r.network_id=p_network_id and r.owner_id=auth.uid() and r.source_activity_id=p_activity_id)
  ) then raise exception 'route record is not owned by this player and activity'; end if;

  update public.route_records
    set activity_name=nullif(btrim(p_activity_name),''), territory_name=nullif(btrim(p_territory_name),''), route_color=p_route_color
    where network_id=p_network_id and owner_id=auth.uid() and source_activity_id=p_activity_id;
  update public.network_activity_summaries
    set activity_name=btrim(coalesce(p_activity_name,''))
    where network_id=p_network_id and owner_id=auth.uid() and activity_id=p_activity_id;
  update public.shared_territory_cells
    set activity_color=p_route_color, territory_name=nullif(btrim(p_territory_name),''), updated_at=now()
    where network_id=p_network_id and claim_activity_id=p_activity_id and owner_id=auth.uid();
  get diagnostics updated_count=row_count;
  return updated_count;
end $$;

revoke all on function public.set_shared_activity_metadata(uuid,text,text,text,text,uuid[]) from public,anon;
grant execute on function public.set_shared_activity_metadata(uuid,text,text,text,text,uuid[]) to authenticated;

-- Ensure the tables used by the app's realtime listeners are in the publication on fresh projects.
do $$ begin
  begin alter publication supabase_realtime add table public.route_challenges; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.network_activity_summaries; exception when duplicate_object then null; end;
exception when undefined_object then null;
end $$;
