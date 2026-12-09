import test from 'node:test';
import assert from 'node:assert/strict';
import { createExotel, exotelConfigured, callOutcome, callNumbers, secureRecordingUrl } from '../src/services/exotel.js';
import { automaticRegistrationBody } from '../src/services/ai/registration.js';
import { startPhoneCallSchema } from '../src/validators/schemas.js';
const config = {accountSid:'qa',apiKey:'test-key',apiToken:'test-token',callerId:'0000000000',host:'api.in.exotel.com',recordingHosts:['recordings.example.com']};
test('phone feature disabled without complete backend config',()=>{
  assert.equal(exotelConfigured({}),false);
  assert.equal(exotelConfigured({...config,host:'evil.example.com'}),false);
  assert.equal(exotelConfigured(config),true);
});
test('Exotel call uses authenticated POST and recording, status API queries the same SID',async()=>{
  const requests=[];
  const provider=createExotel(config,async (url,opts)=>{
    requests.push({url,opts});return Response.json({Call:{Sid:'test-sid',Status:'queued'}});
  });
  await provider.start('9876543210','9123456789','session-123');
  await provider.details('test-sid');
  assert.equal(requests[0].url,'https://api.in.exotel.com/v1/Accounts/qa/Calls/connect');
  assert.equal(requests[0].opts.method,'POST');
  assert.equal(requests[0].opts.body.get('From'),'+919876543210');
  assert.equal(requests[0].opts.body.get('To'),'+919123456789');
  assert.equal(requests[0].opts.body.get('Record'),'true');
  assert.equal(requests[0].opts.body.get('CustomField'),'session-123');
  assert.match(requests[0].opts.headers.Authorization,/^Basic /);
  assert.equal(requests[1].url,'https://api.in.exotel.com/v1/Accounts/qa/Calls/test-sid.json?details=true');
});
test('call status separates connected, missed, and delayed recording cases',()=>{
  assert.equal(callOutcome({Status:'queued'}),'queued');
  assert.equal(callOutcome({Status:'in-progress'}),'in-progress');
  for (const status of ['busy','no-answer','failed']) assert.equal(callOutcome({Status:status}),'failed');
  assert.equal(callOutcome({Status:'completed',RecordingUrl:null}),'awaiting-recording');
  assert.equal(callOutcome({Status:'completed',RecordingUrl:'https://recordings.example.com/qa.mp3'}),'ready');
});
test('only approved HTTPS recording hosts; no credentials or redirects',()=>{
  for (const url of ['http://recordings.example.com/a','https://169.254.169.254/a','https://recordings.example.com.evil.test/a','https://user@recordings.example.com/a','https://recordings.example.com:1234/a']) assert.throws(()=>secureRecordingUrl(url,config.recordingHosts));
});
test('recording retrieval validates content, bounds size, and never forwards API auth',async()=>{
  const bytes=Buffer.alloc(100);bytes.write('RIFF');bytes.write('WAVE',8);
  const provider=createExotel(config,async (url,opts)=>{
    assert.equal(String(url),'https://recordings.example.com/qa.wav');
    assert.equal(opts.redirect,'error');assert.equal(opts.headers,undefined);
    return new Response(bytes);
  });
  const recording=await provider.recording('https://recordings.example.com/qa.wav');
  assert.equal(recording.mimeType,'audio/wav');assert.deepEqual(recording.bytes,bytes);
  const invalid=createExotel(config,async()=>new Response('<html>error</html>'));
  await assert.rejects(invalid.recording('https://recordings.example.com/qa.wav'),/supported audio/);
  const large=createExotel(config,async()=>new Response(bytes,{headers:{'content-length':'30000000'}}));
  await assert.rejects(large.recording('https://recordings.example.com/qa.wav'),/upload limit/);
});
test('invalid or matching phone numbers rejected; request consent mandatory',()=>{
  assert.throws(()=>callNumbers('9876543210','+919876543210'));
  assert.throws(()=>callNumbers('abc','9123456789'));
  const input={body:{phone:'9123456789',requestId:'1b559cb6-baaa-4db8-89d5-7518750f804b',recordingConsent:false},params:{},query:{}};
  assert.equal(startPhoneCallSchema.safeParse(input).success,false);
  input.body.recordingConsent=true;
  assert.equal(startPhoneCallSchema.safeParse(input).success,true);
});
test('verified parent call metadata may supply missing number but never missing identity or conflicting number',()=>{
  const extracted=Object.fromEntries(Object.entries({studentName:'Sai Kumar',parentName:'Ramesh Kumar',grade:'10',relation:'father'}).map(([key,value])=>[key,{value,evidence:value}]));
  assert.equal(automaticRegistrationBody(extracted),null);
  assert.equal(automaticRegistrationBody(extracted,'9123456789').phone,'+919123456789');
  assert.equal(automaticRegistrationBody({...extracted,studentName:undefined},'9123456789'),null);
  assert.equal(automaticRegistrationBody({...extracted,phone:{value:'9876543210'}},'9123456789'),null);
});
