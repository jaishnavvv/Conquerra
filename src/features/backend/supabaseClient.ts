import 'react-native-url-polyfill/auto';
import 'expo-sqlite/localStorage/install';

import { createClient } from '@supabase/supabase-js';

const url=process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
const key=process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim();

export const isSupabaseConfigured=Boolean(url&&key);
export const supabase=isSupabaseConfigured&&url&&key?createClient(url,key,{
  auth:{storage:globalThis.localStorage,autoRefreshToken:true,persistSession:true,detectSessionInUrl:false},
  realtime:{params:{eventsPerSecond:5}},
}):null;

export function supabaseSetupMessage(){return 'Multiplayer is not connected. Add EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY to .env, then restart Expo.';}
