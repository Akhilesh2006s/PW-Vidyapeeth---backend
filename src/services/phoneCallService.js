import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { AudioFile, CounsellingSession, User } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { createExotel, exotelConfigured, callNumbers, callOutcome } from './exotel.js';
import { normalizePhone } from './ai/registration.js';
import { enqueueSessionProcessing } from '../jobs/processSession.js';

const CHECK_INTERVAL = 15000;
const MAX_WAIT = 90 * 60 * 1000;
const LEASE = 120000;
const nextCheck = () => new Date(Date.now() + CHECK_INTERVAL);

export async function phoneCallAvailability(req) {
  const user = req.user.role === 'counsellor' ? await User.findById(req.user.id) : null;
  return { configured: exotelConfigured(env.exotel), agentReady: Boolean(normalizePhone(user?.phone)) };
}

export async function startPhoneCall(req, body) {
  if (req.user.role !== 'counsellor' || !req.counsellor?.active) throw new AppError('Active counsellor access required',403);
  if (body.recordingConsent !== true) throw new AppError('Recording and AI consent is required from all participants before calling',400);
  if (!exotelConfigured(env.exotel)) throw new AppError('Phone service is not configured',503);
  const user = await User.findById(req.user.id);
  let numbers;
  try { numbers = callNumbers(user?.phone, body.phone); }
  catch { throw new AppError('A valid counsellor profile mobile and a different contact mobile are required',400); }
  // Do not automatically retry uncertain outbound POSTs (could dial twice).
  const previous = await CounsellingSession.findOne({counsellor:req.counsellor._id,phoneCallRequestId:body.requestId});
  if (previous) return previous;
  let session;
  try {
    session = await CounsellingSession.create({
      counsellor:req.counsellor._id, studentName:'Pending student',parentName:'Pending parent',
      title:'Phone counselling',language:body.language,voiceRegistration:true,recordingConsentAt:new Date(),
      phoneCallNumber:numbers.parent,phoneCallContact:body.contactRole,phoneCallUser:user._id,phoneCallRequestId:body.requestId,
      phoneCallState:'starting',phoneCallActive:true,phoneCallNextCheck:nextCheck(),
      startedAt:new Date(),status:'in_progress',
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    const duplicate = await CounsellingSession.findOne({counsellor:req.counsellor._id,phoneCallRequestId:body.requestId});
    if (duplicate) return duplicate;
    throw new AppError('Another phone counselling call is already pending',409);
  }
  try {
    const call = await createExotel(env.exotel).start(numbers.agent,numbers.parent,String(session._id));
    session.phoneCallSid = call.Sid;
    session.phoneCallState = 'queued';
    await session.save();
  } catch (error) {
    if (error.rejected) {
      session.phoneCallState = 'failed';
      session.phoneCallActive = false;
      session.status = 'failed';
      session.endedAt = new Date();
      session.processingError = 'Phone provider rejected the call. Check account configuration and the mobile number.';
      await session.save();
      return session;
    }
    // A network timeout may mean the provider accepted the call. Retain the active
    // session for the reconciliation window and never silently dial again.
    session.processingError = 'Call initiation could not be confirmed. Check with your phone provider before starting another call.';
    await session.save();
  }
  return session;
}

async function fail(session, reason) {
  await CounsellingSession.updateOne({_id:session._id,phoneCallActive:true},{$set:{
    phoneCallState:'failed',phoneCallActive:false,status:'failed',processingError:reason,endedAt:new Date(),
  }});
}

async function pollOne(session, provider) {
  if (Date.now() - session.startedAt.getTime() > MAX_WAIT) {
    return fail(session,'Call or recording could not be confirmed within 90 minutes. Check provider records.');
  }
  if (!session.phoneCallSid) return;
  const call = await provider.details(session.phoneCallSid);
  const outcome = callOutcome(call);
  if (outcome === 'failed') return fail(session,'Phone call did not connect or was unsuccessful (' + call.Status + ').');
  if (outcome !== 'ready') {
    await CounsellingSession.updateOne({_id:session._id},{$set:{phoneCallState:outcome}});
    return;
  }
  await CounsellingSession.updateOne({_id:session._id},{$set:{phoneCallState:'awaiting-recording'}});
  // The unique AudioFile.session index makes recording import idempotent.
  let audio = await AudioFile.findOne({session:session._id});
  if (!audio) {
    const recording = await provider.recording(call.RecordingUrl);
    await fs.mkdir(env.uploadDir,{recursive:true});
    const filename = 'phone-' + randomUUID() + '.' + recording.extension;
    const storagePath = path.join(env.uploadDir,filename);
    await fs.writeFile(storagePath,recording.bytes,{flag:'wx',mode:0o600});
    try {
      audio = await AudioFile.create({session:session._id,uploadedBy:session.phoneCallUser,originalName:filename,
        mimeType:recording.mimeType,sizeBytes:recording.bytes.length,storagePath,
        durationSeconds:Math.max(0,Number(call.Duration)||0)});
    } catch (error) {
      await fs.unlink(storagePath).catch(()=>{});
      if (error.code !== 11000) throw error;
      audio = await AudioFile.findOne({session:session._id});
      if (!audio) throw error;
    }
  }
  const result = await CounsellingSession.updateOne({_id:session._id,phoneCallActive:true},{$set:{
    phoneCallState:'imported',phoneCallActive:false,inputSource:'audio',status:'processing',
    durationSeconds:audio.durationSeconds,endedAt:new Date(),processingStartedAt:new Date(),processingError:'',
  }});
  if (result.modifiedCount) enqueueSessionProcessing(session._id);
}

export async function pollPhoneCalls(provider = createExotel(env.exotel)) {
  const due = await CounsellingSession.find({phoneCallActive:true,phoneCallNextCheck:{$lte:new Date()}}).select('_id').limit(10);
  for (const item of due) {
    const now = new Date();
    const session = await CounsellingSession.findOneAndUpdate({
      _id:item._id,phoneCallActive:true,phoneCallNextCheck:{$lte:now},
      $or:[{phoneCallLeaseUntil:{$exists:false}},{phoneCallLeaseUntil:{$lte:now}}],
    },{$set:{phoneCallLeaseUntil:new Date(Date.now()+LEASE),phoneCallNextCheck:nextCheck()}},{new:true});
    if (!session) continue;
    try { await pollOne(session,provider); }
    catch { /* Provider/recording may be temporarily unavailable; retry without redialing. */ }
    finally { await CounsellingSession.updateOne({_id:session._id,phoneCallLeaseUntil:session.phoneCallLeaseUntil},{$unset:{phoneCallLeaseUntil:1}}); }
  }
}

export function startPhoneCallWorker() {
  if (!exotelConfigured(env.exotel)) return () => {};
  let running = false;
  // The existing AI queue is in-process. Resume phone imports after a restart
  // on the single persistent backend instance (see PHONE_COUNSELLING.md).
  void CounsellingSession.find({phoneCallState:'imported',status:'processing'}).select('_id').then(sessions=>{
    for (const session of sessions) enqueueSessionProcessing(session._id);
  }).catch(()=>console.warn('Phone analysis recovery could not be scheduled'));
  const tick = async () => {
    if (running) return;
    running = true;
    try { await pollPhoneCalls(); }
    catch { console.warn('Phone call polling temporarily unavailable'); }
    finally { running = false; }
  };
  const timer = setInterval(tick,CHECK_INTERVAL);
  void tick();
  return () => clearInterval(timer);
}
