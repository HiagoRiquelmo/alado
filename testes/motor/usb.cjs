const path=require('path');const HID=require(path.resolve(process.argv[2],'node_modules/node-hid'));const {enumerateHid}=require(path.resolve(process.argv[2],'src/engine/discovery'));
const n=enumerateHid(HID),r=JSON.parse(require('fs').readFileSync(process.argv[3]));const s=a=>a.map(x=>JSON.stringify(x)).sort();const a=s(n),b=s(r);
console.log('USB real: original',a.length,'rust',b.length,'iguais',a.filter((x,i)=>x===b[i]).length, 'mesma ordem', JSON.stringify(n)===JSON.stringify(r));
