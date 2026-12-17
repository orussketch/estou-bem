import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const root = new URL('../public/', import.meta.url).pathname;
const types = {'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'};
const port = Number(process.env.PORT || 4173);
createServer(async (req,res)=>{
  try{
    let path = decodeURIComponent(new URL(req.url,'http://localhost').pathname);
    if(path==='/') path='/index.html';
    const file=join(root,normalize(path).replace(/^(\.\.[/\\])+/, ''));
    const body=await readFile(file);
    res.writeHead(200,{'Content-Type':types[extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
    res.end(body);
  }catch{res.writeHead(404);res.end('Não encontrado');}
}).listen(port,()=>console.log(`Estou bem (demonstração): http://localhost:${port}`));
