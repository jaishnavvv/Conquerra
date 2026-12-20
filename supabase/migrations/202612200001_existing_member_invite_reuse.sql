-- Existing network members may reuse their own invite link without consuming a use.
-- New members still pass the expiry and max-use checks while the invite row is locked.
create or replace function public.join_network(p_invite_code text,p_operation_id text) returns jsonb
language plpgsql security definer set search_path=public,extensions,pg_temp as $$
declare inv public.network_invites; n public.networks; prior jsonb; prior_type text;
begin
 if auth.uid() is null then raise exception 'authentication required'; end if;
 if p_operation_id is null or length(btrim(p_operation_id))=0 then raise exception 'operation id is required'; end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_operation_id,0));
 select operation_type,result into prior_type,prior from public.sync_receipts where player_id=auth.uid() and operation_id=p_operation_id;
 if prior is not null then
  if prior_type<>'join_network' then raise exception 'operation id was already used for another operation'; end if;
  return prior;
 end if;
 select * into inv from public.network_invites where code_hash=encode(extensions.digest(lower(btrim(p_invite_code)),'sha256'),'hex') for update;
 if not found then raise exception 'invalid or expired invitation'; end if;
 if exists(select 1 from public.network_members where network_id=inv.network_id and player_id=auth.uid()) then
  select * into n from public.networks where id=inv.network_id;
  prior=jsonb_build_object('network_id',n.id,'name',n.name);
  insert into public.sync_receipts(player_id,operation_id,operation_type,result,created_at) values(auth.uid(),p_operation_id,'join_network',prior,now());
  return prior;
 end if;
 if inv.expires_at<=now() or inv.use_count>=inv.max_uses then raise exception 'invalid or expired invitation'; end if;
 insert into public.player_profiles(id) values(auth.uid()) on conflict(id) do nothing;
 insert into public.network_members(network_id,player_id) values(inv.network_id,auth.uid());
 update public.network_invites set use_count=use_count+1 where id=inv.id;
 select * into n from public.networks where id=inv.network_id;
 prior=jsonb_build_object('network_id',n.id,'name',n.name);
 insert into public.sync_receipts(player_id,operation_id,operation_type,result,created_at) values(auth.uid(),p_operation_id,'join_network',prior,now());
 return prior;
end $$;

revoke all on function public.join_network(text,text) from public,anon;
grant execute on function public.join_network(text,text) to authenticated;
