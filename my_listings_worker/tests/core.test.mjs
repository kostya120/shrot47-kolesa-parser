import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeOwnListingUrl,parsePriceKzt,safeTitle,validateRegistration,publicRecord} from '../src/core.mjs';

test('canonical Kolesa listing link only',()=>{
 assert.deepEqual(normalizeOwnListingUrl('https://www.kolesa.kz/a/show/12345?utm_source=x#end'),
   {id:'12345',url:'https://kolesa.kz/a/show/12345'});
});
for(const url of [
 'http://kolesa.kz/a/show/123','https://evil.example/a/show/123',
 'https://kolesa.kz.evil.com/a/show/123','https://kolesa.kz/zapchasti/',
 'https://kolesa.kz/a/show/not-an-id','https://kolesa.kz@evil.com/a/show/123',
 'https://kolesa.kz:8080/a/show/123','https://127.0.0.1/a/show/123',
 'https://kolesa.kz/a/show/123/../../admin','file:///etc/passwd',
])test('reject other URLs: '+url,()=>assert.throws(()=>normalizeOwnListingUrl(url)));

test('registration requires ownership confirmation and no unknown keys',()=>{
 assert.equal(validateRegistration({url:'https://kolesa.kz/a/show/123',ownership_confirmed:true}).id,'123');
 for(const item of [
  {url:'https://kolesa.kz/a/show/123'},
  {url:'https://kolesa.kz/a/show/123',ownership_confirmed:'true'},
  {url:'https://kolesa.kz/a/show/123',ownership_confirmed:true,extra:'x'},
  {url:'https://kolesa.kz/a/show/123',ownership_confirmed:true,note:'x'.repeat(201)},
 ]) assert.throws(()=>validateRegistration(item));
});

test('price parser retains null for negotiable, missing and conflicting price',()=>{
 assert.deepEqual(parsePriceKzt('25 000 ₸'),{value:25000,status:'PARSED'});
 assert.deepEqual(parsePriceKzt('150000 тенге'),{value:150000,status:'PARSED'});
 assert.deepEqual(parsePriceKzt('Договорная'),{value:null,status:'NON_NUMERIC'});
 assert.deepEqual(parsePriceKzt(''),{value:null,status:'MISSING'});
 assert.deepEqual(parsePriceKzt('20 000 ₸ / 30 000 ₸'),{value:null,status:'AMBIGUOUS'});
 assert.notEqual(parsePriceKzt('Цена не указана').value,0);
});

test('phone redacted from title and ownership is qualified',()=>{
 assert.match(safeTitle('Генератор +7 701 555 22 33 Golf'),/CONTACT_REDACTED/);
 assert.equal(publicRecord({id:'123',url:'https://kolesa.kz/a/show/123',note:'',history:[]}).ownership,'OWNER_DECLARED_NOT_INDEPENDENTLY_VERIFIED');
});
