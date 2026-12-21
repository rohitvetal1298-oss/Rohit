import { sendText } from '../telegram';
import { pausedGuard } from './ytGuard';
export async function notify(text:string):Promise<boolean>{if(await pausedGuard('notification'))return false;try{await sendText('me',`🤖 JarvisYT\n${String(text).slice(0,3500)}`);return true;}catch(e:any){console.log(`[JarvisYT] Telegram notification failed: ${String(e?.message||e)}`);return false;}}
