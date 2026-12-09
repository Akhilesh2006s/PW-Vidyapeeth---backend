import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { CounsellingSession, Parent, Student, Admission } from '../src/models/index.js';
import { confirmVoiceRegistration } from '../src/services/voiceRegistrationService.js';
const uri=process.env.TEST_MONGO_URI;
test('real isolated MongoDB: create, repeat, stage, conflict rollback', {skip:!uri}, async()=>{
  if (!/^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\//.test(uri)) throw Error('Only local test MongoDB allowed');
  await mongoose.connect(uri,{dbName:'voice_qa_'+Date.now(),serverSelectionTimeoutMS:5000});
  try{
    const owner=new mongoose.Types.ObjectId();
    const req={user:{role:'counsellor'},counsellor:{_id:owner}};
    const body={studentName:'Test Student',parentName:'Test Parent',grade:'10',relation:'father',phone:'9876543210',preferredLanguage:'en',targetProgram:'JEE'};
    const make=()=>CounsellingSession.create({counsellor:owner,studentName:'Pending student',parentName:'Pending parent',title:'QA',voiceRegistration:true,recordingConsentAt:new Date(),registrationStatus:'review',status:'completed'});
    const first=await make();
    first.status='processing'; await first.save();
    const registered=await confirmVoiceRegistration(req,first._id,body,{automatic:true});
    assert.equal(registered.status,'completed');
    assert.equal(registered.registrationStatus,'confirmed');
    const admission=await Admission.create({counsellor:owner,student:registered.student,studentName:body.studentName,parentName:body.parentName,program:'JEE',stage:'offered'});
    const next=await make();
    next.status='processing'; await next.save();
    const repeated=await confirmVoiceRegistration(req,next._id,{...body,targetProgram:'NEET'},{automatic:true});
    assert.equal(String(repeated.student),String(registered.student));
    assert.equal(String(repeated.admission),String(admission._id));
    assert.equal(await Parent.countDocuments(),1);
    assert.equal(await Student.countDocuments(),1);
    assert.equal((await Student.findById(registered.student)).targetProgram,'JEE');
    assert.equal((await Admission.findById(admission._id)).stage,'offered');
    const conflict=await make();
    await assert.rejects(confirmVoiceRegistration(req,conflict._id,{...body,parentName:'Different Parent'}),{statusCode:409});
    assert.equal(await Parent.countDocuments(),1);
    assert.equal((await CounsellingSession.findById(conflict._id)).registrationStatus,'review');
  } finally {await mongoose.connection.dropDatabase();await mongoose.disconnect();}
});
