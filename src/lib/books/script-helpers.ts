// Runs inside the existing bounded QuickJS VM. DOM values are serialized HTML,
// never host objects; helpers do not expose Node, browser or native Java APIs.
export const SCRIPT_HELPERS = String.raw`
function __list(items) {
  if (!Array.isArray(items)) items = items == null ? [] : [items];
  Object.defineProperties(items, {
    toArray: {value:function(){return this.slice()}}, size:{value:function(){return this.length}},
    get:{value:function(i){return this[i]}}, text:{value:function(){return this.map(x=>x&&x.text?x.text():String(x)).join(' ')}},
    attr:{value:function(k){return this[0]&&this[0].attr?this[0].attr(k):''}}
  });
  return items;
}
function __element(html) {
  const value = {__bookHtml:String(html)};
  Object.defineProperties(value, {
    toString:{value:function(){return this.__bookHtml}}, outerHtml:{value:function(){return this.__bookHtml}},
    text:{value:function(){return JSON.parse(__select('@text',this.__bookHtml,false))}},
    html:{value:function(){return JSON.parse(__select('@html',this.__bookHtml,false))}},
    attr:{value:function(k){return JSON.parse(__select('@'+String(k),this.__bookHtml,false))}},
    select:{value:function(r){return __list(JSON.parse(__elements(String(r),this.__bookHtml)).map(__element))}}
  });
  return value;
}
function __wrapElements(value) {
  return __list((Array.isArray(value)?value:[value]).map(v=>typeof v==='string'&&/^\s*</.test(v)?__element(v):v));
}
let __content = result;
function __selectText(rule,data,many) {
  rule=String(rule||'').replace(/^@@/,'');
  const parts=rule.split('##'), choice=parts[0].includes('||'), rules=parts[0].split(choice?'||':'&&');
  let values=[];
  for(const r of rules){let rows=JSON.parse(__select(r,data,many));rows=Array.isArray(rows)?rows:[rows];values.push(...rows);if(choice&&rows.some(Boolean))break;}
  if(parts[1])values=values.map(v=>String(v).replace(new RegExp(parts[1],'g'),parts[2]||''));
  return many?__list(values):values.filter(v=>v!==''&&v!=null).join('\n');
}
java.getString=(r,d)=>__selectText(r,d===undefined?__content:d&&d.__bookHtml||d,false);
java.getStringList=(r,d)=>__selectText(r,d===undefined?__content:d&&d.__bookHtml||d,true);
java.setContent=(value)=>{__content=value&&value.__bookHtml||value;};
java.getElement=java.getElements=(r)=>__list(JSON.parse(__elements(String(r).replace(/^@@/,''),__content)).map(v=>typeof v==='string'?__element(v):v));
java.toast=java.longToast=java.log=()=>{};
source.key=source.bookSourceUrl;
source.getSource=()=>source;
java.net={URLEncoder:{encode:(s,c)=>JSON.parse(__encode(s,c))}};
var cache={get:(key)=>JSON.parse(__cache('get',key)),put:(key,value,seconds)=>JSON.parse(__cache('put',key,value,seconds)),delete:(key)=>JSON.parse(__cache('delete',key))};
let __missingCapability='';
function __capabilities(target,name){return new Proxy(target,{get:(value,key)=>{
  if(typeof key!=='string'||key in value||key==='then'||key==='toJSON')return value[key];
  return function(){__missingCapability=name+'.'+key;throw new Error('YYTV_UNSUPPORTED_API:'+__missingCapability)};
}})}
java=__capabilities(java,'java');source=__capabilities(source,'source');var cookie=__capabilities({},'cookie');
`;
