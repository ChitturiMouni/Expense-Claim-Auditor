import assert from 'node:assert/strict';
import test from 'node:test';

const saved = new Map();
saved.set('expenseAuditorLanguage','te');
globalThis.localStorage = {
  getItem(key) { return saved.get(key) ?? null; },
  setItem(key, value) { saved.set(key, value); }
};
globalThis.document = {documentElement:{},title:''};

const {getLanguage,setLanguage,translate}=await import('../public/i18n.js');

test('English remains the default interface language',()=>{
  assert.equal(getLanguage(),'en');
  assert.equal(translate('New claim'),'New claim');
});

test('Hindi and Telugu interface labels use Latin letters',()=>{
  setLanguage('hi');
  assert.equal(document.documentElement.lang,'hi-Latn');
  assert.equal(translate('New claim'),'Naya daava');
  assert.equal(translate('Members'),'Sadasya');
  setLanguage('te');
  assert.equal(document.documentElement.lang,'te-Latn');
  assert.equal(translate('New claim'),'Kotta claim');
  assert.equal(translate('Members'),'Sabhyulu');
  setLanguage('en');
});

test('unsupported interface languages are rejected',()=>{
  assert.throws(()=>setLanguage('xx'),/Unsupported app language/);
});
