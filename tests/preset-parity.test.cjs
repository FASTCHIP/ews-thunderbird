const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {spawnSync}=require('node:child_process');

// Cross-language parity: the builder must accept exactly the presets the
// client accepts, and measure the same canonical href the client measures.
function client(){
  const ctx={URL,Intl};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi/core.js'),'utf8'),ctx);
  return ctx.Ews;
}
function builder(cases){
  const r=spawnSync(process.env.PYTHON||'python',[path.join(__dirname,'preset_oracle.py')],{input:JSON.stringify(cases),encoding:'utf8',maxBuffer:1<<20,env:{...process.env}});
  assert.equal(r.status,0,'preset_oracle.py failed: '+r.stderr);
  return JSON.parse(r.stdout);
}
const P='https://mail.dept.invalid/EWS/';
const cases=[
  ['plain ascii', {endpoint:P+'Exchange.asmx',domains:['dept.invalid']}],
  ['default port stripped', {endpoint:'https://mail.dept.invalid:443/EWS/Exchange.asmx',domains:['dept.invalid']}],
  ['uppercase host and escapes', {endpoint:'https://MAIL.Dept.INVALID/EWS/A%20B.asmx',domains:['DEPT.invalid']}],
  ['idn host', {endpoint:'https://почта.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid']}],
  ['non-ascii path', {endpoint:P+'Ünïcode.asmx',domains:['dept.invalid']}],
  ['underscore host', {endpoint:'https://a_b.invalid/EWS/x',domains:['a_b.invalid']}],
  ['trailing dot host', {endpoint:'https://mail.dept.invalid./EWS/x',domains:['dept.invalid']}],
  ['ipv4 host', {endpoint:'https://10.0.0.5/EWS/x',domains:['dept.invalid']}],
  ['path characters', {endpoint:P+'a|b[c]d{e}~f',domains:['dept.invalid']}],
  ['http rejected', {endpoint:'http://mail.dept.invalid/EWS/x',domains:['dept.invalid']}],
  ['query rejected', {endpoint:P+'x?y=1',domains:['dept.invalid']}],
  ['credentials rejected', {endpoint:'https://u:p@mail.dept.invalid/EWS/x',domains:['dept.invalid']}],
  ['root path rejected', {endpoint:'https://mail.dept.invalid/',domains:['dept.invalid']}],
  ['2048 canonical accepted', {endpoint:P+'a'.repeat(2048-P.length),domains:['dept.invalid']}],
  ['2049 canonical rejected', {endpoint:P+'a'.repeat(2049-P.length),domains:['dept.invalid']}],
  ['raw 2052 with :443 accepted', {endpoint:'https://mail.dept.invalid:443/EWS/'+'a'.repeat(2048-P.length),domains:['dept.invalid']}],
  ['non-ascii overflow rejected', {endpoint:P+'Ü'.repeat(400),domains:['dept.invalid']}],
  ['domain 252 accepted', {endpoint:P+'x',domains:['a'.repeat(244)+'.invalid']}],
  ['domain 253 rejected', {endpoint:P+'x',domains:['a'.repeat(245)+'.invalid']}],
  ['64 domains accepted', {endpoint:P+'x',domains:Array.from({length:64},(_,i)=>`d${i}.invalid`)}],
    ['65 domains rejected', {endpoint:P+'x',domains:Array.from({length:65},(_,i)=>`d${i}.invalid`)}],
      ['uppercase scheme', {endpoint:'HTTPS://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid']}],
      ['dot segments normalized', {endpoint:P+'a/../Exchange.asmx',domains:['dept.invalid']}],
      ['encoded dot segments normalized', {endpoint:P+'%2e%2e/Exchange.asmx',domains:['dept.invalid']}],
      ['mixed encoded dot segment', {endpoint:P+'.%2E/Exchange.asmx',domains:['dept.invalid']}],
      ['encoded slash is not a separator', {endpoint:P+'a%2fb/../c.asmx',domains:['dept.invalid']}],
      ['root after dot normalization rejected', {endpoint:'https://mail.dept.invalid/EWS/..',domains:['dept.invalid']}],
      ['parent dirs above root stay at root', {endpoint:'https://mail.dept.invalid/../../EWS/x.asmx',domains:['dept.invalid']}],
      ['idn eszett host', {endpoint:'https://straße.dept.invalid/EWS/x',domains:['dept.invalid']}],
      ['idn cyrillic host', {endpoint:'https://почта.dept.invalid/EWS/x',domains:['dept.invalid']}],
      ['idn dotted I host', {endpoint:'https://İstanbul.dept.invalid/EWS/x',domains:['dept.invalid']}],
      ['canonical ipv4 host', {endpoint:'https://10.0.0.5/EWS/x',domains:['dept.invalid']}],
    ];
  // The pre-fix builder rule (literal dots only, pop while length>1) is kept here
  // as a negative control. It must be fed the RAW path: a parsed URL already
  // normalizes dot segments, so it could never reproduce the original bug.
  function naive(rawPath){
    const segs=rawPath.split('/').slice(1),out=[];
    for(const s of segs){
      if(s==='.')continue;
      if(s==='..'){if(out.length>1)out.pop();continue}
      out.push(s);
    }
    if(segs.length&&['.','..'].includes(segs[segs.length-1]))out.push('');
    return 'https://mail.dept.invalid/'+out.join('/');
  }
test('builder and client agree on every preset case, and on the canonical href',()=>{
  const E=client(),out=builder(cases.map(c=>c[1]));
  assert.equal(out.length,cases.length);
  cases.forEach(([name,cfg],i)=>{
    let accept=false,href=null;
    try{const c=E.config({endpoint:cfg.endpoint,domains:cfg.domains,auth:'system'});accept=true;href=c.endpoint;}catch{}
    assert.equal(out[i].accept,accept,`${name}: builder accept=${out[i].accept} client accept=${accept} (${out[i].error})`);
    if(accept)assert.equal(out[i].href,href,`${name}: canonical href differs`);
  });
});
test('negative control: the previous raw-length rule disagrees with the client',()=>{
  const E=client();
  const unicode=P+'Ü'.repeat(400);
  assert.equal(unicode.length<=2048,true,'case must fit the raw limit');
  assert.throws(()=>E.config({endpoint:unicode,domains:['dept.invalid'],auth:'system'}),/Endpoint/,'client must reject the encoded overflow');
  const port='https://mail.dept.invalid:443/EWS/'+'a'.repeat(2048-P.length);
  assert.equal(port.length>2048,true);
  assert.equal(E.config({endpoint:port,domains:['dept.invalid'],auth:'system'}).endpoint.length,2048);
  });
  test('fail-closed: non-canonical numeric hosts are refused by the builder only',()=>{
  // WHATWG re-parses these as 127.0.0.1 / 8.0.0.5. The builder cannot reproduce
  // that safely, so it refuses instead of shipping an endpoint whose real host
  // differs from the text the administrator supplied.
  const E=client();
  for(const url of ['https://0177.0.0.1/EWS/x','https://010.0.0.5/EWS/x']){
    assert.equal(E.config({endpoint:url,domains:['dept.invalid'],auth:'system'}).endpoint,new URL(url).href);
    const out=builder([{endpoint:url,domains:['dept.invalid']}]);
    assert.equal(out[0].accept,false,`${url}: the builder must fail closed`);
  }
});
test('negative control: a literal-dots-only rule disagrees with the client',()=>{
    const E=client();
    for(const [raw,expected] of [
      ['/EWS/%2e%2e/Exchange.asmx','https://mail.dept.invalid/Exchange.asmx'],
      ['/EWS/a/../../x.asmx','https://mail.dept.invalid/x.asmx']]){
      const url='https://mail.dept.invalid'+raw;
      assert.equal(new URL(url).href,expected,`${raw}: client expectation`);
      assert.equal(E.config({endpoint:url,domains:['dept.invalid'],auth:'system'}).endpoint,expected);
      assert.notEqual(naive(raw),expected,`${raw}: the pre-fix rule must have disagreed`);
    }
  });