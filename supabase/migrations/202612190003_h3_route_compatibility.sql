-- Resolution-10 route evidence remains immutable. For comparisons between legacy r10
-- and current r11 routes, normalize only the comparison inputs to their r10 parents.
-- No H3 PostgreSQL extension is assumed by this migration.
create or replace function public.conquerra_h3_resolution(p_cell text) returns integer
language plpgsql immutable set search_path=public,pg_temp as $$
declare bits text:='0000'; ch text; i integer; nibble text;
begin
  if p_cell !~ '^[0-9a-f]{15}$' then raise exception 'invalid H3 cell'; end if;
  for i in 1..length(p_cell) loop
    ch:=substr(p_cell,i,1);
    nibble:=case ch when '0' then '0000' when '1' then '0001' when '2' then '0010' when '3' then '0011'
      when '4' then '0100' when '5' then '0101' when '6' then '0110' when '7' then '0111'
      when '8' then '1000' when '9' then '1001' when 'a' then '1010' when 'b' then '1011'
      when 'c' then '1100' when 'd' then '1101' when 'e' then '1110' when 'f' then '1111' end;
    bits:=bits||nibble;
  end loop;
  return substring(bits from 9 for 4)::bit(4)::integer;
end $$;

create or replace function public.conquerra_h3_parent(p_cell text,p_resolution integer) returns text
language plpgsql immutable set search_path=public,pg_temp as $$
declare bits text:='0000'; ch text; nibble text; i integer; digit integer; position integer; result text:=''; value integer; current_resolution integer;
begin
  if p_cell !~ '^[0-9a-f]{15}$' or p_resolution<0 or p_resolution>15 then raise exception 'invalid H3 parent request'; end if;
  for i in 1..length(p_cell) loop
    ch:=substr(p_cell,i,1);
    nibble:=case ch when '0' then '0000' when '1' then '0001' when '2' then '0010' when '3' then '0011'
      when '4' then '0100' when '5' then '0101' when '6' then '0110' when '7' then '0111'
      when '8' then '1000' when '9' then '1001' when 'a' then '1010' when 'b' then '1011'
      when 'c' then '1100' when 'd' then '1101' when 'e' then '1110' when 'f' then '1111' end;
    bits:=bits||nibble;
  end loop;
  current_resolution:=substring(bits from 9 for 4)::bit(4)::integer;
  if current_resolution<=p_resolution then return p_cell; end if;
  bits:=overlay(bits placing (case p_resolution when 0 then '0000' when 1 then '0001' when 2 then '0010' when 3 then '0011'
    when 4 then '0100' when 5 then '0101' when 6 then '0110' when 7 then '0111' when 8 then '1000'
    when 9 then '1001' when 10 then '1010' when 11 then '1011' when 12 then '1100' when 13 then '1101'
    when 14 then '1110' when 15 then '1111' end) from 9 for 4);
  for digit in (p_resolution+1)..15 loop
    position:=20+(digit-1)*3;
    bits:=overlay(bits placing '111' from position for 3);
  end loop;
  for i in 0..15 loop
    value:=substring(bits from i*4+1 for 4)::bit(4)::integer;
    result:=result||substr('0123456789abcdef',value+1,1);
  end loop;
  return substring(result from 2 for 15);
end $$;

create or replace function public.conquerra_h3_route_parent(cells text[],target_resolution integer) returns text[]
language plpgsql immutable set search_path=public,pg_temp as $$
declare item text; normalized text; previous text:=null; result text[]:='{}';
begin
  foreach item in array coalesce(cells,'{}'::text[]) loop
    normalized:=public.conquerra_h3_parent(item,target_resolution);
    if previous is distinct from normalized then result:=array_append(result,normalized); end if;
    previous:=normalized;
  end loop;
  return result;
end $$;

create or replace function public.route_overlap_ratio(a text[],b text[]) returns double precision
language plpgsql immutable set search_path=public,pg_temp as $$
declare cells_shared int; cells_total int; edges_shared int; edges_total int; ae text[]; be text[]; left_cells text[]:=a; right_cells text[]:=b; left_resolution int; right_resolution int;
begin
  select max(public.conquerra_h3_resolution(c)) into left_resolution from unnest(coalesce(a,'{}'::text[])) c;
  select max(public.conquerra_h3_resolution(c)) into right_resolution from unnest(coalesce(b,'{}'::text[])) c;
  if left_resolution=10 and right_resolution=11 or left_resolution=11 and right_resolution=10 then
    left_cells:=public.conquerra_h3_route_parent(a,10);
    right_cells:=public.conquerra_h3_route_parent(b,10);
  end if;
  select array_agg(distinct least(left_cells[i-1],left_cells[i])||'|'||greatest(left_cells[i-1],left_cells[i])) into ae from generate_series(2,coalesce(cardinality(left_cells),1)) as series(i) where left_cells[i-1]<>left_cells[i];
  select array_agg(distinct least(right_cells[i-1],right_cells[i])||'|'||greatest(right_cells[i-1],right_cells[i])) into be from generate_series(2,coalesce(cardinality(right_cells),1)) as series(i) where right_cells[i-1]<>right_cells[i];
  select count(*) into cells_shared from (select distinct unnest(left_cells) intersect select distinct unnest(right_cells)) q;
  select count(*) into cells_total from (select distinct unnest(left_cells) union select distinct unnest(right_cells)) q;
  select count(*) into edges_shared from (select distinct unnest(ae) intersect select distinct unnest(be)) q;
  select count(*) into edges_total from (select distinct unnest(ae) union select distinct unnest(be)) q;
  return least(cells_shared::float8/greatest(cells_total,1),edges_shared::float8/greatest(edges_total,1));
end $$;

-- Keep the existing RPC contract and history. Transfers include both legacy parents and
-- current child cells whose r10 parent belongs to the challenged route, while remaining
-- scoped to the challenged owner's cells from that source activity.
create or replace function public.submit_route_challenge(p_challenge_id uuid,p_record_id uuid,p_route_id uuid,p_network_id uuid,p_activity_id text,p_activity_type text,p_distance_m double precision,p_duration_ms bigint,p_route_cells text[],p_route_color text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare rec public.route_records; overlap float8; outcome text:='ineligible'; why text:='No matching route'; prior jsonb; v_transfer_cells text[]:='{}'; v_transfer_id uuid;
begin
 if not public.is_network_member(p_network_id) or not exists(select 1 from public.player_profiles where id=auth.uid() and share_routes) then raise exception 'network membership and route sharing required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_record_id::text,0));
 select jsonb_build_object('outcome',c.outcome,'reason',c.reason,'overlap',c.overlap_ratio,'transferred_cells',coalesce(cardinality(t.cell_ids),0),'transfer_id',t.id) into prior from public.route_challenges c left join public.territory_transfers t on t.challenge_id=c.id where c.id=p_challenge_id;
 if prior is not null then return prior; end if;
 if p_activity_type not in ('walk','run') or p_distance_m<300 or p_duration_ms<30000 or p_route_color !~ '^#[0-9a-fA-F]{6}$' or exists(select 1 from unnest(p_route_cells) c where c !~ '^[0-9a-f]{15}$') then raise exception 'invalid route evidence'; end if;
 select r.* into rec from public.route_records r where r.id=p_record_id and r.network_id=p_network_id and r.owner_id<>auth.uid() and exists(select 1 from public.player_profiles p where p.id=r.owner_id and p.share_routes) for update;
 if not found then raise exception 'route record is unavailable'; end if;
 if exists(select 1 from public.route_records where id=p_route_id) then raise exception 'route identifier is already in use'; end if;
 if not rec.is_current then outcome:='ineligible'; why:='The challenged record was superseded before this attempt was resolved.';
 elsif rec.activity_type=p_activity_type and p_activity_type in ('walk','run') and rec.distance_m>=300 and rec.duration_ms>=30000 and abs(p_distance_m-rec.distance_m)/rec.distance_m<=0.15 then
  overlap:=public.route_overlap_ratio(p_route_cells,rec.route_cells);
  if overlap>=0.7 then outcome:=case when p_duration_ms/p_distance_m<rec.duration_ms/rec.distance_m then 'successful' else 'unsuccessful' end; why:=case when outcome='successful' then 'Record beaten' else 'Current record held' end;
  else overlap:=coalesce(overlap,0); why:='Route overlap below threshold'; end if;
 else overlap:=0; why:='Activity type or distance is incompatible'; end if;
 insert into public.route_records(id,network_id,source_activity_id,owner_id,activity_type,distance_m,duration_ms,average_pace,route_cells,is_current,route_color) values(p_route_id,p_network_id,p_activity_id,auth.uid(),p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),p_route_cells,outcome='successful',p_route_color) on conflict(id) do nothing;
 insert into public.route_challenges(id,network_id,record_id,challenger_id,route_id,activity_type,distance_m,duration_ms,average_pace,overlap_ratio,outcome,reason) values(p_challenge_id,p_network_id,p_record_id,auth.uid(),p_route_id,p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),coalesce(overlap,0),outcome,why);
 if outcome='successful' then
  update public.route_records set is_current=false where id=p_record_id;
  with updated as (
    update public.shared_territory_cells set owner_id=auth.uid(),claimed_at=now(),claim_activity_id=p_activity_id,activity_color=p_route_color,territory_name=null,updated_at=now()
    where network_id=p_network_id and owner_id=rec.owner_id and claim_activity_id=rec.source_activity_id
      and (cell_id=any(rec.route_cells) or public.conquerra_h3_parent(cell_id,10) in (select distinct public.conquerra_h3_parent(c,10) from unnest(rec.route_cells) c))
    returning cell_id
  ) select coalesce(array_agg(cell_id),'{}') into v_transfer_cells from updated;
  if cardinality(v_transfer_cells)>0 then
   v_transfer_id:=gen_random_uuid();
   insert into public.territory_transfers(id,network_id,challenge_id,previous_owner_id,new_owner_id,cell_ids) values(v_transfer_id,p_network_id,p_challenge_id,rec.owner_id,auth.uid(),v_transfer_cells);
   insert into public.territory_transfer_cells(transfer_id,network_id,cell_id,previous_owner_id,new_owner_id) select v_transfer_id,p_network_id,c,rec.owner_id,auth.uid() from unnest(v_transfer_cells) c;
  end if;
 end if;
 return jsonb_build_object('outcome',outcome,'reason',why,'overlap',coalesce(overlap,0),'transferred_cells',coalesce(cardinality(v_transfer_cells),0),'transfer_id',v_transfer_id);
end $$;

-- Keep the exact capture-cell set separately from path cells. Loop interiors can be
-- transferred with their route record without polluting route-shape matching evidence.
alter table public.route_records add column if not exists territory_cells text[] not null default '{}';

create or replace function public.claim_territory_cells(p_network_id uuid,p_cells text[],p_operation_id text,p_activity_id text) returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare n integer; prior jsonb;
begin
 if not public.is_network_member(p_network_id) then raise exception 'network membership required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_operation_id,0));
 if exists(select 1 from unnest(p_cells) c where c !~ '^[0-9a-f]{15}$' or public.conquerra_h3_resolution(c)<>11) then raise exception 'new territory claims must use H3 resolution 11'; end if;
 select result into prior from public.sync_receipts where player_id=auth.uid() and operation_id=p_operation_id;
 if prior is not null then return coalesce((prior->>'count')::int,0); end if;
 if cardinality(p_cells)>10000 then raise exception 'too many territory cells'; end if;
 with inserted as (insert into public.shared_territory_cells(network_id,cell_id,owner_id,claimed_at,claim_activity_id) select p_network_id,c,auth.uid(),now(),p_activity_id from (select distinct unnest(p_cells) c) x on conflict(network_id,cell_id) do nothing returning cell_id)
 insert into public.territory_claim_history(network_id,cell_id,player_id,activity_id) select p_network_id,cell_id,auth.uid(),p_activity_id from inserted on conflict do nothing;
 get diagnostics n=row_count;
 insert into public.sync_receipts values(auth.uid(),p_operation_id,'claim_cells',jsonb_build_object('count',n),now()) on conflict do nothing; return n;
end $$;

create or replace function public.publish_route_record(p_route_id uuid,p_network_id uuid,p_activity_id text,p_activity_type text,p_distance_m double precision,p_duration_ms bigint,p_route_cells text[],p_territory_cells text[],p_route_color text) returns void
language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if not public.is_network_member(p_network_id) or not exists(select 1 from public.player_profiles where id=auth.uid() and share_routes) then raise exception 'route sharing is disabled'; end if;
 if p_activity_type not in ('walk','run') or p_route_color !~ '^#[0-9a-fA-F]{6}$' or exists(select 1 from unnest(coalesce(p_route_cells,'{}'::text[])||coalesce(p_territory_cells,'{}'::text[])) c where c !~ '^[0-9a-f]{15}$' or public.conquerra_h3_resolution(c)<>11) then raise exception 'route and territory evidence must use valid H3 resolution-11 cells'; end if;
 if cardinality(p_route_cells)>10000 or cardinality(p_territory_cells)>10000 then raise exception 'too many route cells'; end if;
 if exists(select 1 from public.route_records where id=p_route_id and (owner_id<>auth.uid() or network_id<>p_network_id)) then raise exception 'route identifier is already in use'; end if;
 insert into public.route_records(id,network_id,source_activity_id,owner_id,activity_type,distance_m,duration_ms,average_pace,route_cells,territory_cells,route_color)
 values(p_route_id,p_network_id,p_activity_id,auth.uid(),p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),p_route_cells,p_territory_cells,p_route_color) on conflict(id) do nothing;
end $$;

create or replace function public.submit_route_challenge(p_challenge_id uuid,p_record_id uuid,p_route_id uuid,p_network_id uuid,p_activity_id text,p_activity_type text,p_distance_m double precision,p_duration_ms bigint,p_route_cells text[],p_territory_cells text[],p_route_color text) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare rec public.route_records; overlap float8; outcome text:='ineligible'; why text:='No matching route'; prior jsonb; v_transfer_cells text[]:='{}'; v_transfer_id uuid; v_scope_cells text[];
begin
 if not public.is_network_member(p_network_id) or not exists(select 1 from public.player_profiles where id=auth.uid() and share_routes) then raise exception 'network membership and route sharing required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_record_id::text,0));
 select jsonb_build_object('outcome',c.outcome,'reason',c.reason,'overlap',c.overlap_ratio,'transferred_cells',coalesce(cardinality(t.cell_ids),0),'transfer_id',t.id) into prior from public.route_challenges c left join public.territory_transfers t on t.challenge_id=c.id where c.id=p_challenge_id;
 if prior is not null then return prior; end if;
 if p_activity_type not in ('walk','run') or p_distance_m<300 or p_duration_ms<30000 or p_route_color !~ '^#[0-9a-fA-F]{6}$' or exists(select 1 from unnest(coalesce(p_route_cells,'{}'::text[])||coalesce(p_territory_cells,'{}'::text[])) c where c !~ '^[0-9a-f]{15}$' or public.conquerra_h3_resolution(c)<>11) then raise exception 'new challenges must use valid H3 resolution-11 cells'; end if;
 if cardinality(p_route_cells)>10000 or cardinality(p_territory_cells)>10000 then raise exception 'too many challenge cells'; end if;
 select r.* into rec from public.route_records r where r.id=p_record_id and r.network_id=p_network_id and r.owner_id<>auth.uid() and exists(select 1 from public.player_profiles p where p.id=r.owner_id and p.share_routes) for update;
 if not found then raise exception 'route record is unavailable'; end if;
 if exists(select 1 from public.route_records where id=p_route_id) then raise exception 'route identifier is already in use'; end if;
 if not rec.is_current then outcome:='ineligible'; why:='The challenged record was superseded before this attempt was resolved.';
 elsif rec.activity_type=p_activity_type and p_activity_type in ('walk','run') and rec.distance_m>=300 and rec.duration_ms>=30000 and abs(p_distance_m-rec.distance_m)/rec.distance_m<=0.15 then
  overlap:=public.route_overlap_ratio(p_route_cells,rec.route_cells);
  if overlap>=0.7 then outcome:=case when p_duration_ms/p_distance_m<rec.duration_ms/rec.distance_m then 'successful' else 'unsuccessful' end; why:=case when outcome='successful' then 'Record beaten' else 'Current record held' end;
  else overlap:=coalesce(overlap,0); why:='Route overlap below threshold'; end if;
 else overlap:=0; why:='Activity type or distance is incompatible'; end if;
 insert into public.route_records(id,network_id,source_activity_id,owner_id,activity_type,distance_m,duration_ms,average_pace,route_cells,territory_cells,is_current,route_color)
 values(p_route_id,p_network_id,p_activity_id,auth.uid(),p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),p_route_cells,p_territory_cells,outcome='successful',p_route_color) on conflict(id) do nothing;
 insert into public.route_challenges(id,network_id,record_id,challenger_id,route_id,activity_type,distance_m,duration_ms,average_pace,overlap_ratio,outcome,reason)
 values(p_challenge_id,p_network_id,p_record_id,auth.uid(),p_route_id,p_activity_type,p_distance_m,p_duration_ms,p_duration_ms/nullif(p_distance_m,0),coalesce(overlap,0),outcome,why);
 if outcome='successful' then
  update public.route_records set is_current=false where id=p_record_id;
  v_scope_cells:=case when cardinality(coalesce(rec.territory_cells,'{}'::text[]))>0 then rec.territory_cells else rec.route_cells end;
  with updated as (
    update public.shared_territory_cells set owner_id=auth.uid(),claimed_at=now(),claim_activity_id=p_activity_id,activity_color=p_route_color,updated_at=now()
    where network_id=p_network_id and owner_id=rec.owner_id and claim_activity_id=rec.source_activity_id
      and (cell_id=any(v_scope_cells) or exists(select 1 from unnest(v_scope_cells) c where public.conquerra_h3_resolution(c)=10 and public.conquerra_h3_parent(cell_id,10)=c))
    returning cell_id
  ) select coalesce(array_agg(cell_id),'{}') into v_transfer_cells from updated;
  if cardinality(v_transfer_cells)>0 then
   update public.route_records set territory_cells=(select array_agg(distinct c order by c) from unnest(coalesce(territory_cells,'{}'::text[])||v_transfer_cells) c) where id=p_route_id;
   v_transfer_id:=gen_random_uuid();
   insert into public.territory_transfers(id,network_id,challenge_id,previous_owner_id,new_owner_id,cell_ids) values(v_transfer_id,p_network_id,p_challenge_id,rec.owner_id,auth.uid(),v_transfer_cells);
   insert into public.territory_transfer_cells(transfer_id,network_id,cell_id,previous_owner_id,new_owner_id) select v_transfer_id,p_network_id,c,rec.owner_id,auth.uid() from unnest(v_transfer_cells) c;
  end if;
 end if;
 return jsonb_build_object('outcome',outcome,'reason',why,'overlap',coalesce(overlap,0),'transferred_cells',coalesce(cardinality(v_transfer_cells),0),'transfer_id',v_transfer_id);
end $$;

-- Old signatures are blocked so clients cannot submit new r10 captures after this migration.
revoke all on function public.publish_route_record(uuid,uuid,text,text,double precision,bigint,text[],text) from public,anon,authenticated;
revoke all on function public.submit_route_challenge(uuid,uuid,uuid,uuid,text,text,double precision,bigint,text[],text) from public,anon,authenticated;
revoke all on function public.publish_route_record(uuid,uuid,text,text,double precision,bigint,text[],text[],text) from public,anon;
revoke all on function public.submit_route_challenge(uuid,uuid,uuid,uuid,text,text,double precision,bigint,text[],text[],text) from public,anon;
grant execute on function public.publish_route_record(uuid,uuid,text,text,double precision,bigint,text[],text[],text) to authenticated;
grant execute on function public.submit_route_challenge(uuid,uuid,uuid,uuid,text,text,double precision,bigint,text[],text[],text) to authenticated;

revoke all on function public.conquerra_h3_resolution(text),public.conquerra_h3_parent(text,integer),public.conquerra_h3_route_parent(text[],integer) from public,anon;
grant execute on function public.conquerra_h3_resolution(text),public.conquerra_h3_parent(text,integer),public.conquerra_h3_route_parent(text[],integer) to authenticated;
revoke all on function public.route_overlap_ratio(text[],text[]) from public,anon;
grant execute on function public.route_overlap_ratio(text[],text[]) to authenticated;
-- The older challenge signature remains revoked for authenticated clients.
