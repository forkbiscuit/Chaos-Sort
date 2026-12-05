const {test}=require('node:test');const assert=require('node:assert/strict');const C=require('./core');
test('CSV handles quotes, commas and CRLF',()=>assert.deepEqual(C.parseCSV('a,b\r\n"x,y","a""b"\r\n'),[['a','b'],['x,y','a"b']]));
test('imports quantities, ignores lists and proxies',()=>{const x=C.importCSV('Name,Quantity,Scryfall ID,Proxy,Binder Type\nSol Ring,2,id,false,binder\nForest,4,f,false,list\nPlains,3,p,true,binder');assert.equal(C.total(x.cards),2);assert.equal(x.skipped,7);});
test('merges matching copies only',()=>{const c={id:'a',foil:'normal',quantity:2};assert.deepEqual(C.add([c],[{...c,quantity:3},{...c,foil:'foil'}]).map(x=>x.quantity),[5,2]);assert.equal(c.quantity,2);});
test('decklist aggregates quantities and strips set suffix',()=>assert.deepEqual(C.decklist('Commander\n1 Sol Ring (CMM) 392\n2 Sol Ring\n4 Forest'),[{name:'Sol Ring',quantity:3},{name:'Forest',quantity:4}]));
test('bag naming uses available sequence',()=>assert.equal(C.nextBag([{name:'Bag 001'},{name:'Bag 003'}]),'Bag 002'));
