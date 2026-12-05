(function(root){
  function parseCSV(text){
    const rows=[]; let row=[],cell='',quoted=false;
    for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(!quoted&&c===','){row.push(cell);cell='';}else if(!quoted&&(c==='\n'||c==='\r')){if(c==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(Boolean))rows.push(row);row=[];cell='';}else cell+=c;}
    if(quoted)throw Error('Unclosed quotation in CSV.');row.push(cell);if(row.some(Boolean))rows.push(row);return rows;
  }
  const total=cards=>cards.reduce((n,c)=>n+c.quantity,0);
  function importCSV(text,includeLists=false){
    const rows=parseCSV(text.replace(/^\uFEFF/,'')),headers=rows.shift()||[];
    for(const h of ['Name','Quantity','Scryfall ID'])if(!headers.includes(h))throw Error('Missing ManaBox column: '+h);
    let skipped=0;const cards=[];
    for(const row of rows){const o=Object.fromEntries(headers.map((h,i)=>[h,row[i]||'']));const quantity=Number(o.Quantity);if(!Number.isSafeInteger(quantity)||quantity<1||!o.Name.trim()||!o['Scryfall ID'])throw Error('Invalid card row: '+o.Name);
      if((o.Proxy||'').toLowerCase()==='true'||(!includeLists&&o['Binder Type']==='list')){skipped+=quantity;continue;}
      cards.push({name:o.Name,set:o['Set code']||'',setName:o['Set name']||'',number:o['Collector number']||'',id:o['Scryfall ID'],foil:o.Foil||'normal',rarity:o.Rarity||'',condition:o.Condition||'',language:o.Language||'',quantity,price:o['Purchase price']||'',currency:o['Purchase price currency']||'',binder:o['Binder Name']||'',misprint:o.Misprint||'false',altered:o.Altered||'false',signed:o.Signed||'false'});
    }return {cards,skipped};
  }
  function key(c){return JSON.stringify([c.id,c.foil,c.condition,c.language,c.price,c.currency,c.misprint,c.altered,c.signed]);}
  function add(cards,incoming){const result=cards.map(c=>({...c}));for(const c of incoming){const match=result.find(x=>key(x)===key(c));if(match)match.quantity+=c.quantity;else result.push({...c});}return result;}
  function nextBag(locations){let n=1;while(locations.some(l=>l.name===`Bag ${String(n).padStart(3,'0')}`))n++;return `Bag ${String(n).padStart(3,'0')}`;}
  function csvExport(locations){const headings=['Location','Name','Set code','Set name','Collector number','Foil','Rarity','Quantity','Scryfall ID','Condition','Language','Purchase price','Purchase price currency','Misprint','Altered','Signed'];const quote=s=>'"'+String(s??'').replaceAll('"','""')+'"';return [headings,...locations.flatMap(l=>l.cards.map(c=>[l.name,c.name,c.set,c.setName,c.number,c.foil,c.rarity,c.quantity,c.id,c.condition,c.language,c.price,c.currency,c.misprint,c.altered,c.signed]))].map(r=>r.map(quote).join(',')).join('\r\n');}
  function decklist(text){const counts=new Map();for(const line of text.split(/\r?\n/)){const v=line.trim();if(!v||v.startsWith('//')||/^(commander|deck|sideboard|maybeboard|mainboard):?$/i.test(v))continue;const m=v.match(/^(\d+)\s*x?\s+(.+)$/i);const name=(m?m[2]:v).replace(/\s+\([A-Z0-9]+\).*$/,'').trim();const k=name.toLowerCase();const old=counts.get(k);counts.set(k,{name,quantity:(old?.quantity||0)+(m?Number(m[1]):1)});}return [...counts.values()];}
  const api={parseCSV,importCSV,total,add,key,nextBag,csvExport,decklist};if(typeof module!=='undefined')module.exports=api;else root.Core=api;
})(globalThis);
