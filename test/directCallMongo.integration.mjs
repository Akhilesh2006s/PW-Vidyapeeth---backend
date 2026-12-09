import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { signToken } from '../src/middleware/auth.js';
import { User, Counsellor, CounsellingSession, AudioFile, Transcript, AiAnalysis, CoveragePoint, Student, Parent, Admission } from '../src/models/index.js';
const uri=process.env.TEST_MONGO_URI;
test('isolated MongoDB and HTTP: direct call session, consent-gated upload, AI pipeline, reuse and stage preservation',{skip:!uri,timeout:30000},async()=>{
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\//.test(uri)) throw Error('Only local test MongoDB allowed');
  await mongoose.connect(uri,{dbName:'direct_qa_'+Date.now(),serverSelectionTimeoutMS:5000});
  const initial={ai:env.ai,deepgram:env.deepgram,uploadDir:env.uploadDir,jwtSecret:env.jwtSecret};
  const realFetch=globalThis.fetch;
  env.uploadDir=path.join(env.uploadDir,'qa-direct-'+randomUUID());
  env.jwtSecret='qa-only-secret-12345678';
  env.ai={...env.ai,provider:'anthropic',apiKey:'fake',baseUrl:'https://api.anthropic.com'};
  env.deepgram={...env.deepgram,apiKey:'fake'};
  const points=Array.from({length:15},(_,i)=>'Guideline '+String(i+1).padStart(2,'0'));
  let text='My name is Ramesh Kumar. My son Sai Kumar is in Class 10. I am his father. We are interested in JEE.';
  let registration={studentName:{value:'Sai Kumar',evidence:'My son Sai Kumar is in Class 10.'},parentName:{value:'Ramesh Kumar',evidence:'My name is Ramesh Kumar.'},grade:{value:'10',evidence:'Class 10'},relation:{value:'father',evidence:'I am his father.'},targetProgram:{value:'JEE',evidence:'We are interested in JEE.'}};
  let transcriptions=0, analyses=0;
  const bytes=Buffer.alloc(100);bytes.write('RIFF');bytes.write('WAVE',8);
  globalThis.fetch=async(raw,opts)=>{
    const url=String(raw);
    if(url.startsWith('https://api.deepgram.com/')){
      transcriptions++;assert.deepEqual(opts.body,bytes);
      return Response.json({results:{channels:[{detected_language:'en',alternatives:[{transcript:text}]}]}});
    }
    if(url==='https://api.anthropic.com/v1/messages'){
      const context=JSON.parse(JSON.parse(opts.body).messages[0].content).context;
      if(!context.requiredPoints) return Response.json({content:[{type:'text',text:JSON.stringify({speakers:[]})}]});
      analyses++;assert.deepEqual(context.requiredPoints,points);assert.equal(context.voiceRegistration,true);
      return Response.json({content:[{type:'text',text:JSON.stringify({summary:'QA analysis',registration,coveredPoints:[],missedPoints:[]})}]});
    }
    throw Error('Unexpected external provider request: '+url);
  };
  let server;
  try {
    await Promise.all([CounsellingSession.init(),AudioFile.init(),User.init(),Counsellor.init(),Student.init(),Parent.init(),Admission.init(),Transcript.init(),AiAnalysis.init()]);
    const makeUser=async suffix=>{
      const user=await User.create({name:'QA',email:suffix+'@qa.local',passwordHash:'test-hash',role:'counsellor'});
      const counsellor=await Counsellor.create({user:user._id,employeeCode:suffix});
      return {user,counsellor};
    };
    const {user,counsellor}=await makeUser('QA-1');
    const other=await makeUser('QA-2');
    await CoveragePoint.insertMany(points.map((text,order)=>({text,order,active:true})));
    server=createApp().listen(0,'127.0.0.1');
    await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
    const base='http://127.0.0.1:'+server.address().port+'/api/sessions';
    const call=async(route,method='GET',body,as=user)=>{
      const headers={Authorization:'Bearer '+signToken(as)};
      if(body && !(body instanceof FormData)) {headers['Content-Type']='application/json';body=JSON.stringify(body);}
      const response=await realFetch(base+route,{method,headers,body});
      if(response.headers.get('content-type')?.includes('application/json')) return {status:response.status,body:await response.json()};
      return {status:response.status};
    };
    const prepare=async(phone='9123456789',contactRole='parent')=>{
      const result=await call('','POST',{voiceRegistration:true,language:'en',title:'Phone counselling',directCall:{phone,contactRole}});
      assert.equal(result.status,201,JSON.stringify(result.body));
      return result.body.data;
    };
    const upload=(id,consent,as=user)=>{
      const form=new FormData();form.append('audio',new Blob([bytes],{type:'audio/wav'}),'call.wav');
      form.append('durationSeconds','60');
      if(consent!==undefined)form.append('recordingConsent',String(consent));
      return call('/'+id+'/audio','POST',form,as);
    };
    const process=async id=>{
      // Upload itself starts analysis: no second request or browser timer required.
      for(let i=0;i<120;i++){
        const result=await call('/'+id);
        if(['completed','failed'].includes(result.body.data.session.status)) return result.body.data;
        await new Promise(r=>setTimeout(r,50));
      }
      throw Error('Analysis did not complete');
    };
    const first=await prepare();
    assert.equal(first.recordingConsentAt,null);
    assert.equal(first.directCall.phone,'+919123456789');
    assert.equal(transcriptions,0);assert.equal(await Student.countDocuments(),0);assert.equal(await Parent.countDocuments(),0);
    assert.equal((await call('/'+first.id+'/process','POST')).status,400);
    assert.equal((await call('/'+first.id+'/text','POST',{text:'This is a test conversation'})).status,400);
    assert.equal((await upload(first.id,undefined)).status,400);
    assert.equal((await upload(first.id,true,other.user)).status,404);
    assert.equal(await AudioFile.countDocuments(),0);
    assert.equal((await upload(first.id,true)).status,201);
    const registered=await process(first.id);
    assert.equal(registered.session.status,'completed',registered.session.processingError);
    assert.equal(registered.session.registrationStatus,'confirmed');
    assert.equal(registered.session.studentName,'Sai Kumar');
    assert.ok(registered.session.recordingConsentAt);
    assert.equal((await Parent.findOne()).phone,'+919123456789');
    assert.equal(registered.analysis.requiredPoints.length,15);
    assert.equal(registered.transcript.text,text);
    const admission=await Admission.create({student:registered.session.student.id,studentName:'Sai Kumar',parentName:'Ramesh Kumar',counsellor:counsellor._id,program:'JEE',stage:'offered'});
    assert.equal((await call('/'+first.id+'/audio','DELETE')).status,409);
    const repeat=await prepare();
    assert.equal((await upload(repeat.id,true)).status,201);
    const repeated=await process(repeat.id);
    assert.equal(repeated.session.registrationStatus,'confirmed');
    assert.equal(repeated.session.student.id,registered.session.student.id);
    assert.equal(repeated.session.admission.id,String(admission._id));
    assert.equal(repeated.session.admission.stage,'offered');
    assert.equal(await Student.countDocuments(),1);assert.equal(await Parent.countDocuments(),1);
    const studentCall=await prepare('9876543210','student');
    assert.equal((await upload(studentCall.id,true)).status,201);
    const review=await process(studentCall.id);
    assert.equal(review.session.registrationStatus,'review');
    assert.equal(await Parent.countDocuments(),1);
    const conflicting=await prepare('9876543210','parent');
    text+=' My mobile number is 9123456789.';
    registration={...registration,phone:{value:'9123456789',evidence:'My mobile number is 9123456789.'}};
    assert.equal((await upload(conflicting.id,true)).status,201);
    const conflict=await process(conflicting.id);
    assert.equal(conflict.session.registrationStatus,'review');assert.equal(await Parent.countDocuments(),1);
    assert.equal(transcriptions,4);assert.equal(analyses,4);
  } finally {
    if(server)await new Promise(r=>server.close(r));
    globalThis.fetch=realFetch;
    await fs.rm(env.uploadDir,{recursive:true,force:true});
    Object.assign(env,initial);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
