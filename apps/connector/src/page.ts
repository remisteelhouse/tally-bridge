export const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TallyBridge connector</title>
<style>
:root{--ink:#17233a;--mut:#5b6880;--line:#d5dce7;--navy:#1f3a5f;--ok:#16703f;--bad:#b3261e}
*{box-sizing:border-box}body{font:15px/1.5 "Segoe UI",system-ui,sans-serif;color:var(--ink);background:#f3f6fa;margin:0;padding:32px 16px}
main{max-width:680px;margin:auto}h1{font-size:22px;margin:0 0 20px}h2{font-size:15px;margin:0 0 12px}
section{background:#fff;border:1px solid var(--line);border-radius:6px;padding:20px;margin-bottom:16px}
dl{display:grid;grid-template-columns:110px 1fr;gap:8px 12px;margin:0}dt{color:var(--mut)}dd{margin:0;overflow-wrap:anywhere}
.ok{color:var(--ok);font-weight:600}.bad{color:var(--bad);font-weight:600}
label{display:block;font-weight:600;font-size:14px;margin:12px 0 4px}input{width:100%;font:inherit;padding:8px 10px;border:1px solid #aab6c8;border-radius:4px}
input:focus-visible,button:focus-visible{outline:2px solid var(--navy);outline-offset:2px}
.row{display:grid;grid-template-columns:2fr 1fr;gap:12px}button{font:inherit;font-weight:600;background:var(--navy);color:#fff;border:0;border-radius:4px;padding:9px 16px;margin-top:16px;cursor:pointer}
#msg{margin-left:12px}ol{list-style:none;margin:0;padding:0;font-size:13px}li{padding:5px 0;border-top:1px solid #edf0f5}li:first-child{border:0}time{color:var(--mut);margin-right:8px}
</style><main><h1>TallyBridge connector</h1>
<section><dl><dt>Web app</dt><dd id="web">Checking</dd><dt>Tally</dt><dd id="tally">Checking</dd><dt>Companies</dt><dd id="cos"></dd></dl></section>
<section><h2>Settings</h2><form id="f"><label for="s">Web app address</label><input id="s" placeholder="https://" required>
<label for="t">Connector token</label><input id="t" type="password" autocomplete="off">
<div class="row"><div><label for="h">Tally computer</label><input id="h" required></div><div><label for="p">Tally port</label><input id="p" inputmode="numeric" required></div></div>
<button>Save and connect</button><span id="msg" role="status"></span></form></section>
<section><h2>Recent activity</h2><ol id="log"></ol></section></main>
<script>
const $=i=>document.getElementById(i);let filled=false;
function show(el,ok,text){el.textContent=text;el.className=ok?'ok':'bad'}
async function load(){try{const d=await(await fetch('/api/status')).json();
show($('web'),d.link.state==='online',d.link.state==='online'?'Connected as '+d.link.detail:d.link.state==='connecting'?'Connecting':d.link.detail);
show($('tally'),d.tally.tallyReachable,d.tally.tallyReachable?'Connected':d.tally.error||'Not reachable');
$('cos').textContent=d.tally.companies.map(c=>c.name).join(', ')||'None open';
if(!filled){$('s').value=d.config.serverUrl;$('h').value=d.config.tallyHost;$('p').value=d.config.tallyPort;$('t').placeholder=d.config.hasToken?'Saved. Leave empty to keep it.':'Paste from Connectors in the web app';filled=true}
$('log').replaceChildren(...d.log.map(e=>{const li=document.createElement('li'),t=document.createElement('time');t.textContent=new Date(e.at).toLocaleTimeString();li.append(t,e.msg);if(e.level==='error')li.className='bad';return li}))
}catch{show($('web'),false,'The connector is not running')}}
$('f').onsubmit=async e=>{e.preventDefault();$('msg').textContent='Saving';const r=await fetch('/api/config',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serverUrl:$('s').value,token:$('t').value,tallyHost:$('h').value,tallyPort:$('p').value})});
const d=await r.json();$('msg').textContent=r.ok?'Saved':d.error;if(r.ok){$('t').value='';filled=false;load()}};
load();setInterval(load,3000);
</script></html>`;
