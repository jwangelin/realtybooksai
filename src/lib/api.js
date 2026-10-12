import {supabase} from './supabase';
export async function api(path,body={}) {
  const {data:{session}}=await supabase.auth.getSession();
  if(!session) throw Error('Please sign in again.');
  const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${session.access_token}`},body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok) throw Error(data.error || 'That action could not be completed.');
  return data;
}
export async function rpc(name,args) {const {data,error}=await supabase.rpc(name,args);if(error)throw error;return data;}
export async function uploadDocument(file,kind,userId) {
  if(file.size>10*1024*1024)throw Error('Choose a file smaller than 10 MB.');
  if(!['application/pdf','image/jpeg','image/png','image/webp'].includes(file.type))throw Error('Choose a PDF, JPG, PNG, or WebP file.');
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');
  const {data:existing,error:lookupError}=await supabase.from('documents').select('*').eq('file_hash',hash).eq('user_id',userId).maybeSingle();
  if(lookupError)throw lookupError;
  if(existing) { if(existing.kind!==kind)throw Error(`This file was already uploaded as a ${existing.kind}. Open it in Documents.`);return existing; }
  const path=`${userId}/${crypto.randomUUID()}/${file.name.replace(/[^a-zA-Z0-9._-]/g,'_')}`;
  const {error:uploadError}=await supabase.storage.from('attachments').upload(path,file,{contentType:file.type});if(uploadError)throw uploadError;
  const {data,error}=await supabase.from('documents').insert({user_id:userId,kind,file_path:path,file_name:file.name,mime_type:file.type,file_hash:hash}).select().single();
  if(error){await supabase.storage.from('attachments').remove([path]);throw error;}return data;
}
