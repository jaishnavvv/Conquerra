import { getLocalPlayerProfile, setRemotePlayerId } from '@/features/player/localPlayerStore';
import { isSupabaseConfigured,supabase } from './supabaseClient';

export type RemoteIdentity={userId:string;isAnonymous:boolean};

export async function ensureRemoteIdentity():Promise<RemoteIdentity|null>{
  if(!supabase||!isSupabaseConfigured)return null;
  const {data,error}=await supabase.auth.getSession();
  if(error)throw error;
  let user=data.session?.user ?? undefined;
  if(!user){const result=await supabase.auth.signInAnonymously();if(result.error)throw result.error;user=result.data.user??undefined;}
  if(!user)throw new Error('Supabase did not return an authenticated player.');
  const local=await getLocalPlayerProfile();
  const profile=await supabase.from('player_profiles').upsert({id:user.id,display_name:local.displayName,share_routes:local.shareRoutes},{onConflict:'id'});
  if(profile.error)throw profile.error;
  await setRemotePlayerId(user.id);
  return {userId:user.id,isAnonymous:user.is_anonymous===true};
}

export async function getRemoteIdentity():Promise<RemoteIdentity|null>{
  if(!supabase)return null;
  const {data,error}=await supabase.auth.getSession();if(error)throw error;
  const user=data.session?.user;
  return user?{userId:user.id,isAnonymous:user.is_anonymous===true}:null;
}
