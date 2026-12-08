import test from 'node:test';
import assert from 'node:assert/strict';
import { extractRegistration, normalizePhone } from '../src/services/ai/registration.js';

test('extracts only fields with verbatim transcript evidence', () => {
  const transcript = 'నా పేరు రమేష్. His name is Sai Kumar. Class 10. Yes, I am his father.';
  const data = extractRegistration({
    studentName:{value:'Sai Kumar',evidence:'His name is Sai Kumar.'},
    parentName:{value:'రమేష్',evidence:'నా పేరు రమేష్.'},
    grade:{value:'10',evidence:'Class 10.'},
    relation:{value:'father',evidence:'Yes, I am his father.'},
    targetProgram:{value:'JEE',evidence:'Not present'},
    preferredLanguage:{value:'hindi',evidence:'Class 10.'},
  },transcript);
  assert.deepEqual(Object.keys(data),['studentName','parentName','grade','relation']);
});

test('missing and malformed fields are not invented',()=>{
  assert.deepEqual(extractRegistration(null,'Hello'),{});
  assert.deepEqual(extractRegistration({studentName:{value:123,evidence:'Hello'},phone:{value:'9876543210',evidence:'Hello'}},'Hello'),{});
});

test('normalizes Indian numbers and rejects malformed values',()=>{
  assert.equal(normalizePhone('+91 98765 43210'),'+919876543210');
  assert.equal(normalizePhone('9876543210'),'+919876543210');
  assert.equal(normalizePhone('abc9876543210'),'');
  assert.equal(normalizePhone('1234567890'),'');
});
