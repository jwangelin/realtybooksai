import {createServer} from 'node:http';
import {handlePlaid,startBankScheduler} from './plaidApi.mjs';
import {handleAssistance} from './assistanceApi.mjs';
import {readFile,stat} from 'node:fs/promises';
import {extname,join,normalize,resolve} from 'node:path';
const root=resolve('dist');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.ico':'image/x-icon'};
// Railway's public domain targets port 3000 for this service.
const port=Number(process.env.PORT || 3000);
startBankScheduler();
createServer(async(req,res)=>{
  let pathname;try{pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);}catch{res.writeHead(400).end('Invalid URL');return;}
  if(pathname.startsWith('/api/assistant/')){await handleAssistance(req,res,pathname);return;}
  if(pathname==='/api/health'){res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({ok:true,version:'assistant-v1'}));return;}
  if (pathname.startsWith('/api/plaid/')) { await handlePlaid(req,res,pathname); return; }
  const path=resolve(root,'.'+normalize(pathname));
  if(!path.startsWith(root+'/')&&path!==root){res.writeHead(403).end();return}
  try{
    let file=path;
    if(!(await stat(file).catch(()=>null))?.isFile())file=join(root,'index.html');
    const body=await readFile(file);
    res.writeHead(200,{'content-type':mime[extname(file)]||'application/octet-stream','cache-control':file.endsWith('index.html')?'no-cache':'public, max-age=31536000, immutable'}).end(body);
  }catch{res.writeHead(404).end('Not found')}
}).listen(port,'0.0.0.0',()=>console.log(`RealtyBooks AI listening on ${port}`));
