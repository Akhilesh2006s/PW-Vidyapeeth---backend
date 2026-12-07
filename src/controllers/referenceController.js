import { z } from 'zod';
import { ReferenceScript, User } from '../models/index.js';
import { requireAdmin } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export const REFERENCE_SCRIPT_MAX = 100000;

const saveSchema = z.object({
  body: z.object({
    title: z.string().trim().max(200).default(''),
    content: z.string().max(REFERENCE_SCRIPT_MAX),
  }),
  params: z.object({}).passthrough(),
  query: z.object({}).passthrough(),
});

function shape(doc) {
  return {
    title: doc?.title || '',
    content: doc?.content || '',
    updatedByName: doc?.updatedByName || '',
    updatedAt: doc?.updatedAt || null,
  };
}

export async function loadReferenceScript() {
  const doc = await ReferenceScript.findOne({ key: 'default' }).lean();
  const content = String(doc?.content || '').trim();
  return content ? { title: doc.title || '', content } : null;
}

export const getReference = asyncHandler(async (_req, res) => {
  const doc = await ReferenceScript.findOne({ key: 'default' });
  res.json({ data: shape(doc) });
});

export const saveReference = [
  requireAdmin,
  validate(saveSchema),
  asyncHandler(async (req, res) => {
    const { title, content } = req.validated.body;
    const user = await User.findById(req.user.id).select('name').lean();
    const doc = await ReferenceScript.findOneAndUpdate(
      { key: 'default' },
      { key: 'default', title, content: content.replace(/\r\n/g, '\n').trim(), updatedByName: user?.name || '' },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
    res.json({ data: shape(doc) });
  }),
];
