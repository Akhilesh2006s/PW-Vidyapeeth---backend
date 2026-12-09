const fields = { studentName:80, parentName:80, grade:40, relation:20, targetProgram:120, preferredLanguage:10, phone:25 };

export function normalizePhone(value) {
  const raw = String(value || '').trim();
  if (!/^[+\d\s()-]+$/.test(raw)) return '';
  const digits = raw.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : digits;
  return /^[6-9]\d{9}$/.test(local) ? '+91' + local : '';
}

export function extractRegistration(raw, transcript) {
  const result = {};
  if (typeof transcript !== 'string') return result;
  const normalized = text => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
  for (const [key, max] of Object.entries(fields)) {
    const field = raw?.[key];
    const value = typeof field?.value === 'string' ? field.value.trim() : '';
    const evidence = typeof field?.evidence === 'string' ? field.evidence.trim() : '';
    if (!value || value.length > max || !evidence || !transcript.includes(evidence)) continue;
    if (['studentName','parentName','targetProgram'].includes(key) && !normalized(evidence).includes(normalized(value))) continue;
    if (key === 'relation' && !['mother','father','guardian','other'].includes(value)) continue;
    if (key === 'preferredLanguage' && !['en','te','mixed'].includes(value)) continue;
    if (key === 'phone' && (!normalizePhone(value) || !evidence.replace(/\D/g,'').includes(normalizePhone(value).slice(3)))) continue;
    result[key] = { value, evidence };
  }
  return result;
}

// Only complete, evidence-backed profiles qualify for unattended registration.
export function automaticRegistrationBody(extracted, verifiedParentPhone = '') {
  const value = key => extracted?.[key]?.value || '';
  const body = {studentName:value('studentName'),parentName:value('parentName'),grade:value('grade'),relation:value('relation'),phone:normalizePhone(value('phone')),targetProgram:value('targetProgram'),preferredLanguage:value('preferredLanguage') || 'mixed'};
  const metadataPhone = normalizePhone(verifiedParentPhone);
  if (metadataPhone && body.phone && body.phone !== metadataPhone) return null;
  if (metadataPhone && !body.phone) body.phone = metadataPhone;
  if (body.studentName.length < 2 || body.parentName.length < 2 || !body.grade || !body.phone || !['father','mother','guardian','other'].includes(body.relation)) return null;
  return body;
}

