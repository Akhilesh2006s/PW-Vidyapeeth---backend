import test from 'node:test';
import assert from 'node:assert/strict';
import { createSessionSchema } from '../src/validators/schemas.js';
import { automaticRegistrationBody } from '../src/services/ai/registration.js';

const parse = body => createSessionSchema.safeParse({body,params:{},query:{}});
const direct = (phone, contactRole='parent') => ({ voiceRegistration:true, directCall:{phone,contactRole} });
test('direct call can be prepared before consent and stores normalized Indian number',()=>{
  const result=parse(direct('+91 91234 56789'));
  assert.equal(result.success,true);
  assert.equal(result.data.body.directCall.phone,'+919123456789');
  assert.equal(result.data.body.recordingConsent,false);
});
test('direct call rejects invalid or unsafe number and unknown role',()=>{
  for (const phone of ['123', 'javascript:alert(1)', '+91 5123456789', '++919123456789']) assert.equal(parse(direct(phone)).success,false);
  assert.equal(parse(direct('9123456789','other')).success,false);
});
test('direct call preserves voice-only no-preselected-record constraints',()=>{
  assert.equal(parse({...direct('9123456789'),studentId:'aaaaaaaaaaaaaaaaaaaaaaaa'}).success,false);
  assert.equal(parse({voiceRegistration:false,studentName:'Test Student',parentName:'Test Parent',directCall:{phone:'9123456789',contactRole:'parent'}}).success,false);
  assert.equal(parse({voiceRegistration:true}).success,false);
});
test('verified parent number only supplies missing phone, not missing or conflicting identity',()=>{
  const extracted=Object.fromEntries(Object.entries({studentName:'Test Student',parentName:'Test Parent',grade:'10',relation:'father'}).map(([key,value])=>[key,{value,evidence:value}]));
  assert.equal(automaticRegistrationBody(extracted,'9123456789').phone,'+919123456789');
  assert.equal(automaticRegistrationBody(extracted),null);
  assert.equal(automaticRegistrationBody({...extracted,studentName:undefined},'9123456789'),null);
  assert.equal(automaticRegistrationBody({...extracted,phone:{value:'9876543210'}},'9123456789'),null);
});
