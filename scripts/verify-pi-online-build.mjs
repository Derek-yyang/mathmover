// Exercise the production webpack chunks, including the dynamically loaded Pi SDKs.
// Vercel's request context and provider HTTP responses are local test doubles.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import http from 'node:http';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import fs from 'node:fs';
import os from 'node:os';

const cwd = path.resolve(import.meta.dirname, '../math-mover-next/online');
process.chdir(cwd);
const require = createRequire(path.join(cwd, 'package.json'));
const key = 'local-fixture';
const requestContext = Symbol.for('@vercel/request-context');
const jsonEvent = (data, name) => `${name ? `event: ${name}\n` : ''}data: ${JSON.stringify(data)}\n\n`;
let requests = 0;
globalThis.fetch = async (url, init) => {
  const req = new Request(url, init);
  assert.equal(new URL(req.url).host, 'fixture.example');
  requests++;
  const body = await req.json();
  const anthropic = new URL(req.url).pathname === '/v1/messages';
  const headers = req.headers;
  let sse = '';
  if (anthropic) {
    assert.equal(headers.get('x-api-key'), key);
    const sequence = [
      { type: 'message_start', message: { id:'m1', type:'message', model:'test',role:'assistant',content:[],usage:{input_tokens:5,output_tokens:0} } },
      { type: 'content_block_start', index:0, content_block:{type:'text',text:''} },
      { type: 'content_block_delta', index:0, delta:{ type:'text_delta',text:'READY' } },
      { type: 'content_block_stop', index:0 },
      { type: 'message_delta', delta:{stop_reason:'end_turn',stop_sequence:null},usage:{output_tokens:2} },
      { type:'message_stop' },
    ];
    sse = sequence.map(e => jsonEvent(e, e.type)).join('');
  } else {
    assert.equal(headers.get('authorization'), `Bearer ${key}`);
    assert.equal(body.tools.length, 8);
    const count = body.messages.filter(m => m.role === 'tool').length;
    const steps = [['write', { path: 'construction.ggb.txt', content:'A=(1,2)' }], ['mathmover_ggb_apply', {png:false}]];
    const step = steps[count];
    const delta = step ? {role:'assistant',tool_calls:[{index:0,id:`tool${count}`,type:'function',function:{name:step[0],arguments:JSON.stringify(step[1])}}]} : {role:'assistant',content:'READY'};
    const chunk = (delta,finish_reason) => jsonEvent({id:'c',object:'chat.completion.chunk',created:1,model:'test',choices:[{index:0,delta,finish_reason}]});
    sse = chunk(delta,null)+chunk({},step?'tool_calls':'stop')+'data: [DONE]\n\n';
  }
  return new Response(sse, { headers:{ 'content-type':'text/event-stream' } });
};
if (process.argv.includes('--desktop')) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-pi-bundle-'));
  const resources = path.resolve(cwd, '../../desktop/release/win-unpacked/resources');
  process.env.MATHMOVER_ROOT = path.join(resources, 'app');
  process.env.MATHMOVER_DATA_DIR = tmp;
  try {
    const { POST } = require(path.join(resources,'next/.next-desktop/server/app/api/agent/route.js')).routeModule.userland;
    fs.writeFileSync(path.join(tmp,'byok.json'),JSON.stringify({apiFormat:'anthropic',baseUrl:'https://fixture.example/v1',apiKey:key,model:'test'}));
    const response = await POST(new Request('http://localhost/api/agent',{method:'POST',body:JSON.stringify({text:'测试',runtimeId:'byok'})}));
    const events=(await response.text()).trim().split('\n').map(s=>JSON.parse(s));
    assert.equal(events.at(-1).kind, 'done',JSON.stringify(events));
    assert.equal(requests,1);
    console.log('PASS desktop production /api/agent anthropic');
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
} else {
const { GET } = require('./.next/server/app/api/run/route.js').routeModule.userland;
const server = http.createServer();
server.on('upgrade', (req, socket, head) => {
  globalThis[requestContext] = {get: () => ({ upgradeWebSocket: () => ({req, socket, head}) })};
  void GET(new Request(`http://${req.headers.host}/api/run`, {headers:{upgrade:'websocket',origin:req.headers.origin}}));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
try {
  for (const apiFormat of ['openai-chat','anthropic']) {
    const ws = new WebSocket(origin.replace('http:', 'ws:')+'/api/run', {origin});
    const events=[];
    const timer=setTimeout(()=>ws.terminate(),20000);
    ws.on('message', data => {
      const m=JSON.parse(data);
      if(m.type==='ready')ws.send(JSON.stringify({type:'start',text:'测试',commands:[],provider:{apiFormat,baseUrl:'https://fixture.example/v1',model:'test',apiKey:key}}));
      if(m.type==='event')events.push(m.event);
      if(m.type==='canvas'){
        assert.equal(m.op,'apply');assert.deepEqual(m.args.commands,['A=(1,2)']);
        const state={commands:m.args.commands,names:['A'],objects:{A:{type:'point',value:'(1,2)',independent:true,movable:true}},sliders:[],generation:1,png:null,pngSource:'none'};
        ws.send(JSON.stringify({type:'canvas-result',id:m.id,payload:{state,applied:state.commands,failedFirstPass:[],durationMs:1}}));
      }
    });
    await once(ws,'close');clearTimeout(timer);
    assert(!JSON.stringify(events).includes(key));
    assert.equal(events.at(-1)?.kind,'done', JSON.stringify(events));
    assert(events.some(e=>e.kind==='text-delta'&&e.text.includes('READY')));
    console.log('PASS production /api/run',apiFormat);
  }
  assert.equal(requests,4);
} finally { server.close();delete globalThis[requestContext]; }
}
