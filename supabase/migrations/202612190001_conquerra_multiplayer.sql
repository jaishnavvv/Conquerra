-- Conquerra multiplayer foundation. Apply to a new Supabase project after enabling
-- anonymous sign-in. Clients may read network-scoped data; mutations go through
-- security-definer RPCs that validate auth.uid() and membership.
create extension if not exists pgcrypto with schema extensions;

create table if not exists public.player_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Explorer' check (length(display_name) between 1 and 32),
  share_routes boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.networks (
  id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 48), created_at timestamptz not null default now()
);
create table if not exists public.network_members (
  network_id uuid not null references public.networks(id) on delete cascade,
  player_id uuid not null references public.player_profiles(id) on delete cascade,
  joined_at timestamptz not null default now(), primary key(network_id,player_id)
);
create table if not exists public.network_invites (
  id uuid primary key default gen_random_uuid(), network_id uuid not null references public.networks(id) on delete cascade,
  code_hash text not null unique, created_by uuid not null references public.player_profiles(id),
  expires_at timestamptz not null, max_uses integer not null check(max_uses between 1 and 100), use_count integer not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.shared_territory_cells (
  network_id uuid not null references public.networks(id) on delete cascade,
  cell_id text not null check(cell_id ~ '^[0-9a-f]{15}$'), owner_id uuid references public.player_profiles(id), claimed_at timestamptz,
  claim_activity_id text, territory_name text, activity_color text not null default '#B9F36B', updated_at timestamptz not null default now(), primary key(network_id,cell_id)
);
create table if not exists public.territory_claim_history (
  id uuid primary key default gen_random_uuid(), network_id uuid not null, cell_id text not null,
  player_id uuid not null references public.player_profiles(id), activity_id text not null, created_at timestamptz not null default now(),
  unique(network_id,cell_id,player_id,activity_id)
);
create table if not exists public.route_records (
  id uuid primary key, network_id uuid not null references public.networks(id) on delete cascade,
  source_activity_id text not null,
  owner_id uuid not null references public.player_profiles(id), activity_type text not null check(activity_type in ('walk','run')),
  distance_m double precision not null check(distance_m > 0), duration_ms bigint not null check(duration_ms > 0),
  average_pace double precision, route_color text not null default '#B9F36B', territory_name text, route_cells text[] not null check(cardinality(route_cells) between 2 and 10000),
  validation_status text not null default 'gps_filtered_local' check(validation_status='gps_filtered_local'),
  is_current boolean not null default true, created_at timestamptz not null default now()
);
create table if not exists public.network_activity_summaries (
  network_id uuid not null references public.networks(id) on delete cascade,
  owner_id uuid not null references public.player_profiles(id) on delete cascade,
  activity_id text not null, activity_type text not null check(activity_type in ('walk','run')),
  distance_m double precision not null check(distance_m>=0), duration_ms bigint not null check(duration_ms>=0),
  average_pace double precision, finished_at timestamptz not null, validation_status text not null default 'gps_filtered_local' check(validation_status='gps_filtered_local'),
  primary key(network_id,owner_id,activity_id)
);
create index if not exists route_records_network_type on public.route_records(network_id,activity_type,is_current);
create table if not exists public.route_challenges (
  id uuid primary key, network_id uuid not null references public.networks(id) on delete cascade,
  record_id uuid not null references public.route_records(id), challenger_id uuid not null references public.player_profiles(id),
  route_id uuid not null references public.route_records(id), activity_type text not null check(activity_type in ('walk','run')),
  distance_m double precision not null, duration_ms bigint not null, average_pace double precision,
  overlap_ratio double precision not null, outcome text not null check(outcome in ('successful','unsuccessful','ineligible')),
  reason text not null, validation_status text not null default 'gps_filtered_local' check(validation_status='gps_filtered_local'), created_at timestamptz not null default now(),
  unique(network_id,challenger_id,route_id)
);
create table if not exists public.territory_transfers (
  id uuid primary key, network_id uuid not null references public.networks(id) on delete cascade,
  challenge_id uuid not null unique references public.route_challenges(id), previous_owner_id uuid not null references public.player_profiles(id),
  new_owner_id uuid not null references public.player_profiles(id), cell_ids text[] not null, created_at timestamptz not null default now()
);
create table if not exists public.territory_transfer_cells (
  transfer_id uuid not null references public.territory_transfers(id), network_id uuid not null, cell_id text not null,
  previous_owner_id uuid not null references public.player_profiles(id), new_owner_id uuid not null references public.player_profiles(id), primary key(transfer_id,cell_id)
);
create table if not exists public.sync_receipts (
  player_id uuid not null references public.player_profiles(id) on delete cascade, operation_id text not null,
  operation_type text not null, result jsonb not null, created_at timestamptz not null default now(), primary key(player_id,operation_id)
);

create or replace function public.is_network_member(p_network uuid) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select exists(select 1 from public.network_members where network_id=p_network and player_id=auth.uid()) $$;
alter function public.is_network_member(uuid) owner to postgres;

alter table public.player_profiles enable row level security;
alter table public.networks enable row level security;
alter table public.network_members enable row level security;
alter table public.network_invites enable row level security;
alter table public.shared_territory_cells enable row level security;
alter table public.territory_claim_history enable row level security;
alter table public.route_records enable row level security;
alter table public.network_activity_summaries enable row level security;
alter table public.route_challenges enable row level security;
alter table public.territory_transfers enable row level security;
alter table public.territory_transfer_cells enable row level security;
alter table public.sync_receipts enable row level security;
create policy profile_read_network on public.player_profiles for select to authenticated using(id=auth.uid() or exists(select 1 from public.network_members mine join public.network_members theirs using(network_id) where mine.player_id=auth.uid() and theirs.player_id=id));
create policy profile_insert_self on public.player_profiles for insert to authenticated with check(id=auth.uid());
create policy profile_update_self on public.player_profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());
create policy networks_member_read on public.networks for select to authenticated using(public.is_network_member(id));
create policy members_network_read on public.network_members for select to authenticated using(public.is_network_member(network_id));
create policy cells_network_read on public.shared_territory_cells for select to authenticated using(public.is_network_member(network_id));
create policy claims_network_read on public.territory_claim_history for select to authenticated using(public.is_network_member(network_id));
create policy routes_network_read on public.route_records for select to authenticated using(public.is_network_member(network_id) and (owner_id=auth.uid() or exists(select 1 from public.player_profiles where id=owner_id and share_routes)));
create policy activity_summaries_network_read on public.network_activity_summaries for select to authenticated using(public.is_network_member(network_id) and (owner_id=auth.uid() or exists(select 1 from public.player_profiles where id=owner_id and share_routes)));
create policy challenges_network_read on public.route_challenges for select to authenticated using(public.is_network_member(network_id));
create policy transfers_network_read on public.territory_transfers for select to authenticated using(public.is_network_member(network_id));
create policy transfer_cells_network_read on public.territory_transfer_cells for select to authenticated using(public.is_network_member(network_id));
-- Invites and sync receipts have no direct client policies; access is RPC-only.
revoke all on all tables in schema public from anon,authenticated;
grant select on public.player_profiles,public.networks,public.network_members,public.shared_territory_cells,public.territory_claim_history,public.route_records,public.network_activity_summaries,public.route_challenges,public.territory_transfers,public.territory_transfer_cells to authenticated;
grant insert,update on public.player_profiles to authenticated;

create or replace function public.create_network(p_network_id uuid,p_name text) returns uuid language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'authentication required'; end if;
 insert into public.player_profiles(id) values(auth.uid()) on conflict(id) do nothing;
 insert into public.networks(id,name) values(p_network_id,btrim(p_name)) on conflict(id) do nothing;
 if not found and not exists(select 1 from public.network_members where network_id=p_network_id and player_id=auth.uid()) then raise exception 'network identifier is already in use'; end if;
 insert into public.network_members(network_id,player_id) values(p_network_id,auth.uid()) on conflict do nothing; return p_network_id;
end $$;
create or replace function public.create_network_invite(p_network_id uuid,p_max_uses int default 25,p_expires_days int default 30) returns text language plpgsql security definer set search_path=public,extensions,pg_temp as $$
declare code text:=encode(extensions.gen_random_bytes(32),'hex');
begin
 if not public.is_network_member(p_network_id) then raise exception 'network membership required'; end if;
 insert into public.network_invites(network_id,code_hash,created_by,expires_at,max_uses) values(p_network_id,encode(extensions.digest(code,'sha256'),'hex'),auth.uid(),now()+make_interval(days=>least(greatest(p_expires_days,1),90)),least(greatest(p_max_uses,1),100)); return code;
end $$;
create or replace function public.join_network(p_invite_code text,p_operation_id text) returns jsonb language plpgsql security definer set search_path=public,extensions,pg_temp as $$
declare inv public.network_invites; n public.networks; prior jsonb;
begin
 if auth.uid() is null then raise exception 'authentication required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_operation_id,0));
 select result into prior from public.sync_receipts where player_id=auth.uid() and operation_id=p_operation_id; if prior is not null then return prior; end if;
 select * into inv from public.network_invites where code_hash=encode(extensions.digest(lower(btrim(p_invite_code)),'sha256'),'hex') for update;
 if not found or inv.expires_at<=now() or inv.use_count>=inv.max_uses then raise exception 'invalid or expired invitation'; end if;
 insert into public.player_profiles(id) values(auth.uid()) on conflict(id) do nothing;
 if exists(select 1 from public.network_members where network_id=inv.network_id and player_id=auth.uid()) then
  select * into n from public.networks where id=inv.network_id;
  prior=jsonb_build_object('network_id',n.id,'name',n.name); insert into public.sync_receipts values(auth.uid(),p_operation_id,'join_network',prior,now()) on conflict do nothing; return prior;
 end if;
 insert into public.network_members(network_id,player_id) values(inv.network_id,auth.uid()) on conflict do nothing;
 update public.network_invites set use_count=use_count+1 where id=inv.id;
 select * into n from public.networks where id=inv.network_id;
 prior=jsonb_build_object('network_id',n.id,'name',n.name); insert into public.sync_receipts values(auth.uid(),p_operation_id,'join_network',prior,now()) on conflict do nothing; return prior;
end $$;
create or replace function public.leave_network(p_network_id uuid,p_operation_id text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if auth.uid() is null then raise exception 'authentication required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_operation_id,0));
 if exists(select 1 from public.sync_receipts where player_id=auth.uid() and operation_id=p_operation_id) then return; end if;
 delete from public.network_members where network_id=p_network_id and player_id=auth.uid();
 insert into public.sync_receipts values(auth.uid(),p_operation_id,'leave_network','{}',now()) on conflict do nothing;
end $$;
create or replace function public.claim_territory_cells(p_network_id uuid,p_cells text[],p_operation_id text,p_activity_id text) returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer; prior jsonb;
begin
 if not public.is_network_member(p_network_id) then raise exception 'network membership required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_operation_id,0));
 if exists(select 1 from unnest(p_cells) c where c !~ '^[0-9a-f]{15}$') then raise exception 'invalid H3 cell'; end if;
 select result into prior from public.sync_receipts where player_id=auth.uid() and operation_id=p_operation_id; if prior is not null then return coalesce((prior->>'count')::int,0); end if;
 if cardinality(p_cells)>10000 then raise exception 'too many territory cells'; end if;
 with inserted as (insert into public.shared_territory_cells(network_id,cell_id,owner_id,claimed_at,claim_activity_id) select p_network_id,c,auth.uid(),now(),p_activity_id from (select distinct unnest(p_cells) c) x on conflict(network_id,cell_id) do nothing returning cell_id)
 insert into public.territory_claim_history(network_id,cell_id,player_id,activity_id) select p_network_id,cell_id,auth.uid(),p_activity_id from inserted on conflict do nothing;
 get diagnostics n=row_count;
 insert into public.sync_receipts values(auth.uid(),p_operation_id,'claim_cells',jsonb_build_object('count',n),now()) on conflict do nothing; return n;
end $$;
create or replace function public.set_shared_activity_metadata(p_network_id uuid,p_activity_id text,p_name text,p_route_color text,p_route_ids uuid[]) returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare updated_count integer;
begin
 if not public.is_network_member(p_network_id) then raise exception 'network membership required'; end if;
 if p_route_color !~ '^#[0-9a-fA-F]{6}$' or length(btrim(p_name))>48 then raise exception 'invalid activity metadata'; end if;
 if exists(select 1 from unnest(p_route_ids) id where not exists(select 1 from public.route_records r where r.id=id and r.network_id=p_network_id and r.owner_id=auth.uid())) then raise exception 'route record is not owned by this player'; end if;
 update public.route_records set route_color=p_route_color,territory_name=nullif(btrim(p_name), '') where network_id=p_network_id and owner_id=auth.uid() and (id=any(p_route_ids) or source_activity_id=p_activity_id);
 update public.shared_territory_cells set activity_color=p_route_color,territory_name=nullif(btrim(p_name), ''),updated_at=now() where network_id=p_network_id and claim_activity_id=p_activity_id and owner_id=auth.uid();
 get diagnostics updated_count=row_count;return updated_count;
end $$;
create or replace function public.sync_activity_summary(p_network_id uuid,p_activity_id text,p_activity_type text,p_distance_m double precision,p_duration_ms bigint,p_average_pace double precision,p_finished_at timestamptz) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not public.is_network_member(p_network_id) or not exists(select 1 from public.player_profiles where id=auth.uid() and share_routes) then raise exception 'network membership and activity sharing required'; end if;
 if p_activity_type not in ('walk','run') or p_distance_m<0 or p_duration_ms<0 then raise exception 'invalid activity summary'; end if;
 insert into public.network_activity_summaries(network_id,owner_id,activity_id,activity_type,distance_m,duration_ms,average_pace,finished_at) values(p_network_id,auth.uid(),p_activity_id,p_activity_type,p_distance_m,p_duration_ms,p_average_pace,p_finished_at)
 on conflict(network_id,owner_id,activity_id) do update set activity_type=excluded.activity_type,distance_m=excluded.distance_m,duration_ms=excluded.duration_ms,average_pace=excluded.average_pace,finished_at=excluded.finished_at;
end $$;
create or replace function public.publish_route_record(p_route_id uuid,p_network_id uuid,p_activity_id text,p_activity_type text,p_distance_m double precision,p_duration_ms bigint,p_route_cells text[],p_route_color text) returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not public.is_network_member(p_network_id) or not exists(select 1 from public.player_profiles where id=auth.uid() and share_routes) then raise exception 'route sharing is disabled'; end if;
 if p_activity_type not in ('walk','run') or p_route_color !~ '^#[0-9a-fA-F]{6}$' or exists(select 1 from unnest(p_route_cells) c where c !~ '^[0-9a-f]{15}$') then raise exception 'invalid route evidence'; end if;
 if exists(select 1 from public.route_records where id=p_route_id and (owner_id<>auth.uid() or network_id<>p_network_id)) then raise exception 'route identifier is already in use'; end if;
 insert into public.route_records(id,network_id,source_activity_id,owner_id,activity_type,distance_m,duration_ms,average_pace,route_cells,route_color) values(p_route_id,p_network_id,p_activity_id,auth.uid(),p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),p_route_cells,p_route_color) on conflict(id) do nothing;
end $$;
create or replace function public.route_overlap_ratio(a text[],b text[]) returns double precision language plpgsql immutable set search_path=public,pg_temp as $$
declare cells_shared int; cells_total int; edges_shared int; edges_total int; ae text[]; be text[];
begin
 select array_agg(distinct least(a[i-1],a[i])||'|'||greatest(a[i-1],a[i])) into ae from generate_series(2,coalesce(cardinality(a),1)) as series(i) where a[i-1]<>a[i];
 select array_agg(distinct least(b[i-1],b[i])||'|'||greatest(b[i-1],b[i])) into be from generate_series(2,coalesce(cardinality(b),1)) as series(i) where b[i-1]<>b[i];
 select count(*) into cells_shared from (select distinct unnest(a) intersect select distinct unnest(b)) q;
 select count(*) into cells_total from (select distinct unnest(a) union select distinct unnest(b)) q;
 select count(*) into edges_shared from (select distinct unnest(ae) intersect select distinct unnest(be)) q;
 select count(*) into edges_total from (select distinct unnest(ae) union select distinct unnest(be)) q;
 return least(cells_shared::float8/greatest(cells_total,1),edges_shared::float8/greatest(edges_total,1));
end $$;
create or replace function public.submit_route_challenge(p_challenge_id uuid,p_record_id uuid,p_route_id uuid,p_network_id uuid,p_activity_id text,p_activity_type text,p_distance_m double precision,p_duration_ms bigint,p_route_cells text[],p_route_color text) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare rec public.route_records; overlap float8; outcome text:='ineligible'; why text:='No matching route'; prior jsonb; v_transfer_cells text[]:='{}';v_transfer_id uuid;
begin
 if not public.is_network_member(p_network_id) or not exists(select 1 from public.player_profiles where id=auth.uid() and share_routes) then raise exception 'network membership and route sharing required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_record_id::text,0));
 select jsonb_build_object('outcome',c.outcome,'reason',c.reason,'overlap',c.overlap_ratio,'transferred_cells',coalesce(cardinality(t.cell_ids),0),'transfer_id',t.id) into prior from public.route_challenges c left join public.territory_transfers t on t.challenge_id=c.id where c.id=p_challenge_id;
 if prior is not null then return prior; end if;
 if p_activity_type not in ('walk','run') or p_distance_m<300 or p_duration_ms<30000 or p_route_color !~ '^#[0-9a-fA-F]{6}$' or exists(select 1 from unnest(p_route_cells) c where c !~ '^[0-9a-f]{15}$') then raise exception 'invalid route evidence'; end if;
 select r.* into rec from public.route_records r where r.id=p_record_id and r.network_id=p_network_id and r.owner_id<>auth.uid() and exists(select 1 from public.player_profiles p where p.id=r.owner_id and p.share_routes) for update;
 if not found then
  select jsonb_build_object('outcome',outcome,'reason',reason,'overlap',overlap_ratio) into prior from public.route_challenges where id=p_challenge_id;
  if prior is not null then return prior; end if;
  raise exception 'route record is unavailable';
 end if;
 if exists(select 1 from public.route_records where id=p_route_id and (owner_id<>auth.uid() or network_id<>p_network_id)) then raise exception 'route identifier is already in use'; end if;
 if not rec.is_current then outcome:='ineligible';why:='The challenged record was superseded before this attempt was resolved.';
 elsif rec.activity_type=p_activity_type and p_activity_type in ('walk','run') and rec.distance_m>=300 and rec.duration_ms>=30000 and abs(p_distance_m-rec.distance_m)/rec.distance_m<=0.15 then
  overlap:=public.route_overlap_ratio(p_route_cells,rec.route_cells);
  if overlap>=0.7 then outcome:=case when p_duration_ms/p_distance_m<rec.duration_ms/rec.distance_m then 'successful' else 'unsuccessful' end;why:=case when outcome='successful' then 'Record beaten' else 'Current record held' end;
  else overlap:=coalesce(overlap,0);why:='Route overlap below threshold'; end if;
 else overlap:=0;why:='Activity type or distance is incompatible'; end if;
 insert into public.route_records(id,network_id,source_activity_id,owner_id,activity_type,distance_m,duration_ms,average_pace,route_cells,is_current,route_color) values(p_route_id,p_network_id,p_activity_id,auth.uid(),p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),p_route_cells,outcome='successful',p_route_color) on conflict(id) do nothing;
 insert into public.route_challenges(id,network_id,record_id,challenger_id,route_id,activity_type,distance_m,duration_ms,average_pace,overlap_ratio,outcome,reason) values(p_challenge_id,p_network_id,p_record_id,auth.uid(),p_route_id,p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),coalesce(overlap,0),outcome,why);
 if outcome='successful' then
  update public.route_records set is_current=false where id=p_record_id;
  with updated as (update public.shared_territory_cells set owner_id=auth.uid(),claimed_at=now(),claim_activity_id=p_activity_id,activity_color=p_route_color,territory_name=null,updated_at=now() where network_id=p_network_id and owner_id=rec.owner_id and claim_activity_id=rec.source_activity_id and cell_id=any(rec.route_cells) returning cell_id) select coalesce(array_agg(cell_id),'{}') into v_transfer_cells from updated;
  if cardinality(v_transfer_cells)>0 then
   v_transfer_id:=gen_random_uuid();
   insert into public.territory_transfers(id,network_id,challenge_id,previous_owner_id,new_owner_id,cell_ids) values(v_transfer_id,p_network_id,p_challenge_id,rec.owner_id,auth.uid(),v_transfer_cells);
   insert into public.territory_transfer_cells(transfer_id,network_id,cell_id,previous_owner_id,new_owner_id)
    select v_transfer_id,p_network_id,c,rec.owner_id,auth.uid() from unnest(v_transfer_cells) c;
  end if;
 end if;
 return jsonb_build_object('outcome',outcome,'reason',why,'overlap',coalesce(overlap,0),'transferred_cells',coalesce(cardinality(v_transfer_cells),0),'transfer_id',v_transfer_id);
end $$;

revoke all on function public.create_network(uuid,text),public.create_network_invite(uuid,int,int),public.join_network(text,text),public.leave_network(uuid,text),public.claim_territory_cells(uuid,text[],text,text),public.set_shared_activity_metadata(uuid,text,text,text,uuid[]),public.sync_activity_summary(uuid,text,text,double precision,bigint,double precision,timestamptz),public.publish_route_record(uuid,uuid,text,text,double precision,bigint,text[],text),public.submit_route_challenge(uuid,uuid,uuid,uuid,text,text,double precision,bigint,text[],text) from public,anon;
grant execute on function public.create_network(uuid,text),public.create_network_invite(uuid,int,int),public.join_network(text,text),public.leave_network(uuid,text),public.claim_territory_cells(uuid,text[],text,text),public.set_shared_activity_metadata(uuid,text,text,text,uuid[]),public.sync_activity_summary(uuid,text,text,double precision,bigint,double precision,timestamptz),public.publish_route_record(uuid,uuid,text,text,double precision,bigint,text[],text),public.submit_route_challenge(uuid,uuid,uuid,uuid,text,text,double precision,bigint,text[],text) to authenticated;
-- Add tables to Realtime publication when it exists in Supabase.
do $$ begin alter publication supabase_realtime add table public.shared_territory_cells,public.territory_transfers,public.network_members; exception when duplicate_object then null; when undefined_object then null; end $$;
