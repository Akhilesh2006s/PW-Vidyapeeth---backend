import mongoose from 'mongoose';
import { CounsellingSession, Parent, Student, FollowUp, Admission } from '../models/index.js';
import { AppError } from '../utils/AppError.js';
import { normalizePhone } from './ai/registration.js';
import { escapeRegex } from '../utils/helpers.js';

export async function confirmVoiceRegistration(req, id, body, { automatic = false } = {}) {
  if (req.user.role !== 'counsellor' || !req.counsellor) throw new AppError('Counsellor access required',403);
  const phone = normalizePhone(body.phone);
  if (!phone) throw new AppError('Enter a valid verified Indian mobile number', 400);
  const exact = value => new RegExp('^' + escapeRegex(value.trim()) + '$', 'i');
  const phonePattern = new RegExp('^(?:\\+?91[\\s()-]*)?' + phone.slice(3).split('').join('[\\s()-]*') + '$');
  return mongoose.connection.transaction(async tx => {
    const session = await CounsellingSession.findOne({ _id:id, counsellor:req.counsellor?._id }).session(tx);
    if (!req.counsellor || !session || !session.voiceRegistration) throw new AppError('Voice registration session not found', 404);
    if (session.registrationStatus === 'confirmed') return session;
    if ((!automatic && session.status !== 'completed' || automatic && session.status !== 'processing') || !session.recordingConsentAt || !['review','unavailable'].includes(session.registrationStatus)) throw new AppError('Complete the counselling analysis first', 409);
    // Serialize confirmation of the same number across voice sessions.
    await mongoose.connection.collection('voice_registration_locks').updateOne({_id:phone},{$inc:{revision:1}},{upsert:true,session:tx});
    const candidates = await Parent.find({ phone: phonePattern }).session(tx);
    if (candidates.length > 1) throw new AppError('Multiple parents match this number. Resolve duplicates using existing registration tools.', 409);
    let parent = candidates[0];
    if (parent && (!exact(body.parentName).test(parent.fullName) || parent.relation !== body.relation ||
      !(String(parent.createdBy) === String(session.counsellor) || parent.counsellors.some(x=>String(x)===String(session.counsellor))))) {
      throw new AppError('Existing parent details or ownership do not match. Verify through existing registration tools.', 409);
    }
    if (!parent) {
      [parent] = await Parent.create([{ fullName:body.parentName, phone, relation:body.relation, preferredLanguage:body.preferredLanguage, createdBy:session.counsellor, counsellors:[session.counsellor] }], {session:tx});
    }
    // Only reuse a student already linked to this verified parent and owned by this counsellor.
    const matches = await Student.find({ counsellor:session.counsellor, parents:parent._id, fullName:exact(body.studentName), grade:exact(body.grade), status:'active' }).session(tx);
    if (matches.length > 1) throw new AppError('Multiple students match. Resolve duplicates before registering.', 409);
    let student = matches[0];
    if (!student) {
      const possible = await Student.findOne({ counsellor:session.counsellor, fullName:exact(body.studentName), status:'active' }).session(tx);
      if (possible) throw new AppError('A student with this name already exists. Verify and link using existing registration tools.',409);
      [student] = await Student.create([{ fullName:body.studentName, grade:body.grade, targetProgram:body.targetProgram, preferredLanguage:body.preferredLanguage, counsellor:session.counsellor, parents:[parent._id] }], {session:tx});
    }
    await Parent.updateOne({_id:parent._id},{$addToSet:{students:student._id,counsellors:session.counsellor}},{session:tx});
    // Only link an unambiguous existing application; never change its stage.
    const admissions = await Admission.find({ counsellor:session.counsellor, $or:[
      {student:student._id},
      {student:null, studentName:exact(student.fullName), parentName:exact(parent.fullName)}
    ] }).limit(2).session(tx);
    if (admissions.length > 1) throw new AppError('Multiple applications match. Verify the application manually.',409);
    session.admission = admissions[0]?._id || null;
    session.student = student._id;
    session.studentName = student.fullName;
    session.parentName = parent.fullName;
    session.parents = [parent._id];
    session.title = 'Counselling · ' + student.fullName;
    session.registrationStatus = 'confirmed';
    if (automatic) { session.status = 'completed'; session.processingError = ''; session.endedAt = session.endedAt || new Date(); }
    await session.save({session:tx});
    await FollowUp.updateMany({session:session._id},{$set:{student:student._id,studentName:student.fullName}},{session:tx});
    return session;
  });
}
