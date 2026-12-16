// Local preview only. All calls use fixtures and in-memory storage.
import {randomBytes} from "node:crypto";
import {createServer} from "node:http";
import {runtime,origin} from "./test/runtime.mjs";

const port=Number(process.env.PORT)||5191;
const local="http://127.0.0.1:"+port;
const RecoveryKey=process.env.PREVIEW_RECOVERY==="1"?randomBytes(32).toString("hex"):"";
const create=()=>runtime("amod",{RecoveryKey,RelayURL:"https://demo.example/v1",RelayModel:"demo-model"},({url})=>{
  if(url.endsWith("/models")) return {data:{data:[{id:"demo-model"},{id:"demo-vision"}]}};
  if(url.endsWith("/images/generations")) return {data:{data:[{b64_json:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="}]}};
  return {data:{choices:[{message:{content:"本地模拟回复，未调用真实模型。"}}]}};
});
let app=create();
createServer(async(req,res)=>{
  if(req.headers.host!==local.slice(7) || (req.method==="POST" && req.headers.origin!==local)) {
    res.writeHead(403);res.end();return;
  }
  if(req.url==="/"){res.writeHead(302,{Location:"/siri-llm/"});res.end();return;}
  try {
    let data="";
    for await(const part of req){data+=part;if(data.length>1024*1024) throw Error();}
    if(req.method==="GET"&&req.url==="/siri-llm/"){const previous=app;app=create();for(const [key,value] of previous.disk)app.disk.set(key,value);}
    const result=await app.send(origin+req.url,req.method,data,{...req.headers,origin});
    if(!result){res.writeHead(404);res.end();return;}
    res.writeHead(result.status,result.headers);
    res.end(result.body);
  } catch {res.writeHead(500);res.end();}
}).listen(port,"127.0.0.1",()=>console.log(local+" · 仅本地模拟，勿填真实密钥"));
