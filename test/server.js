const http=require('http'),fs=require('fs'),path=require('path');
const dir=path.join(__dirname,'site');
for (const port of [8701,8702]) http.createServer((q,r)=>{const f=path.join(dir,q.url.split('?')[0]==='/'?'index.html':q.url.split('?')[0]);fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);r.end();return;}r.writeHead(200,{'content-type':'text/html'});r.end(d);});}).listen(port);
console.log('up');
