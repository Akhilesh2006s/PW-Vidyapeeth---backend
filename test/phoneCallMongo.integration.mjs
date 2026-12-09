import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../src/config/env.js';
import { User, Counsellor, CounsellingSession, AudioFile, Transcript, AiAnalysis, CoveragePoint, Student, Parent, Admission } from '../src/models/index.js';
import { startPhoneCall, pollPhoneCalls } from '../src/services/phoneCallService.js';
import { createExotel } from '../src/services/exotel.js';
import { saveTranscriptText } from '../src/services/sessionService.js';
const uri=process.env.TEST_MONGO_URI;
test('isolated MongoDB: phone call -> recording -> existing AI pipeline -> registration/stage, duplicate & missed call', {skip:!uri}, async()=>{
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\//.test(uri)) throw Error('Only local test MongoDB allowed');
  await mongoose.connect(uri,{dbName:'phone_qa_'+Date.now(),serverSelectionTimeoutMS:5000});
  const originalFetch=globalThis.fetch;
  const initial={exotel:env.exotel,ai:env.ai,deepgram:env.deepgram,uploadDir:env.uploadDir};
  env.uploadDir=path.join(env.uploadDir,'qa-phone-'+randomUUID());
  env.exotel={accountSid:'qa',apiKey:'fake',apiToken:'fake',callerId:'qa',host:'api.in.exotel.com',recordingHosts:['recordings.example.com']};
  env.ai={...env.ai,provider:'anthropic',apiKey:'fake',baseUrl:'https://api.anthropic.com'};
  env.deepgram={...env.deepgram,apiKey:'fake'};
  const text='My name is Ramesh Kumar. My son Sai Kumar is in Class 10. I am his father. We are interested in JEE.';
  const points=Array.from({length:15},(_,i)=>'Guideline '+String(i+1).padStart(2,'0'));
  const registration={studentName:{value:'Sai Kumar',evidence:'My son Sai Kumar is in Class 10.'},parentName:{value:'Ramesh Kumar',evidence:'My name is Ramesh Kumar.'},grade:{value:'10',evidence:'Class 10'},relation:{value:'father',evidence:'I am his father.'},targetProgram:{value:'JEE',evidence:'We are interested in JEE.'}};
  let posts=0, downloads=0, state='queued', analysisRequests=0;
  const bytes=Buffer.alloc(100);bytes.write('RIFF');bytes.write('WAVE',8);
  globalThis.fetch=async (raw,opts)=>{
    const url=String(raw);
    if (url.includes('/Calls/connect') && opts.method==='POST') {
      posts++;assert.equal(opts.body.get('Record'),'true');return Response.json({Call:{Sid:'test-'+posts,Status:'queued'}});
    }
    if (url.includes('/Calls/test-')) {
      const sid=url.match(/Calls\/([^.]*)/)[1];
      return Response.json({Call:{Sid:sid,Status:state==='ready'?'completed':state==='delayed'?'completed':state,RecordingUrl:state==='ready'?'https://recordings.example.com/test.wav':null,Duration:'60'}});
    }
    if (url==='https://recordings.example.com/test.wav') {downloads++;return new Response(bytes);}
    if (url.startsWith('https://api.deepgram.com/')) {assert.deepEqual(opts.body,bytes);return Response.json({results:{channels:[{detected_language:'en',alternatives:[{transcript:text}]}]}});}
    if (url==='https://api.anthropic.com/v1/messages') {
      const request=JSON.parse(opts.body);
      const context=JSON.parse(request.messages[0].content).context;
      if (!context.requiredPoints) return Response.json({content:[{type:'text',text:JSON.stringify({speakers:[]})}]});
      analysisRequests++;assert.deepEqual(context.requiredPoints,points);assert.equal(context.voiceRegistration,true);
      return Response.json({content:[{type:'text',text:JSON.stringify({summary:'QA analysis',registration,coveredPoints:[],missedPoints:[]})}]});
    }
    throw Error('Unexpected provider request: '+url);
  };
  try{
    await Promise.all([CounsellingSession.init(),AudioFile.init(),User.init(),Counsellor.init(),Student.init(),Parent.init(),Admission.init(),Transcript.init(),AiAnalysis.init()]);
    const user=await User.create({name:'QA',email:'phone@qa.local',passwordHash:'test-hash',role:'counsellor',phone:'9876543210'});
    const counsellor=await Counsellor.create({user:user._id,employeeCode:'QA-1'});
    const req={user:{id:String(user._id),role:'counsellor'},counsellor};
    await CoveragePoint.insertMany(points.map((text,order)=>({text,order,active:true,createdBy:user._id})));
    const body={phone:'9123456789',language:'en',contactRole:'parent',recordingConsent:true,requestId:randomUUID()};
    const first=await startPhoneCall(req,body);
    assert.equal(first.phoneCallState,'queued');
    assert.equal(String((await startPhoneCall(req,body))._id),String(first._id));assert.equal(posts,1);
    await assert.rejects(startPhoneCall(req,{...body,requestId:randomUUID()}),{statusCode:409});
    await assert.rejects(startPhoneCall(req,{...body,recordingConsent:false}),{statusCode:400});
    await assert.rejects(saveTranscriptText(req,first._id,text),{statusCode:409});
    const poll=async session=>{
      await CounsellingSession.updateOne({_id:session._id},{$set:{phoneCallNextCheck:new Date(0)}});
      await pollPhoneCalls(createExotel(env.exotel));
    };
    const completed=async session=>{
      for(let i=0;i<100;i++){
        const s=await CounsellingSession.findById(session._id);
        if(['completed','failed'].includes(s.status)) return s;
        await new Promise(r=>setTimeout(r,50));
      }
      throw Error('Analysis did not complete');
    };
    state='in-progress';await poll(first);assert.equal((await CounsellingSession.findById(first._id)).phoneCallState,'in-progress');
    state='delayed';await poll(first);assert.equal((await CounsellingSession.findById(first._id)).phoneCallState,'awaiting-recording');assert.equal(downloads,0);
    state='ready';await poll(first);
    const registered=await completed(first);
    assert.equal(registered.status,'completed',registered.processingError);assert.equal(registered.registrationStatus,'confirmed');
    assert.equal(registered.studentName,'Sai Kumar');assert.equal(registered.parentName,'Ramesh Kumar');
    assert.equal(await AudioFile.countDocuments({session:first._id}),1);
    assert.equal((await AiAnalysis.findOne({session:first._id})).requiredPoints.length,15);
    assert.equal((await Transcript.findOne({session:first._id})).text,text);
    await poll(first);assert.equal(downloads,1);
    const admission=await Admission.create({student:registered.student,studentName:registered.studentName,parentName:registered.parentName,counsellor:counsellor._id,program:'JEE',stage:'offered'});
    const repeat=await startPhoneCall(req,{...body,requestId:randomUUID()});
    await poll(repeat);const repeated=await completed(repeat);
    assert.equal(repeated.registrationStatus,'confirmed');assert.equal(String(repeated.student),String(registered.student));
    assert.equal(String(repeated.admission),String(admission._id));
    assert.equal(await Student.countDocuments(),1);assert.equal(await Parent.countDocuments(),1);
    assert.equal((await Admission.findById(admission._id)).stage,'offered');
    const missed=await startPhoneCall(req,{...body,requestId:randomUUID()});
    state='no-answer';await poll(missed);
    assert.equal((await CounsellingSession.findById(missed._id)).status,'failed');
    assert.equal(await AudioFile.countDocuments({session:missed._id}),0);
    assert.equal(analysisRequests,2);assert.equal(downloads,2);
  }finally{
    globalThis.fetch=originalFetch;
    await fs.rm(env.uploadDir,{recursive:true,force:true});
    Object.assign(env,initial);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
