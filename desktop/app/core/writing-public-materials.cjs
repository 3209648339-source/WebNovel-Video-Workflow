'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const withdrawn = new Set(require('./withdrawn-writing-document-digests.json'));
const PUBLIC_WRITING_SKILLS_ROOT = path.join(__dirname, 'public-writing-skills');
const publicGuides = new Set([
  'short-fiction',
  'long-fiction',
  'id-short-fiction',
  'id-long-fiction',
  'article'
]);

const digest = (content) => createHash('sha256').update(content).digest('hex');

function isWithdrawnWritingMaterial(content) {
  return typeof content === 'string' && withdrawn.has(digest(content));
}

function loadPublicWritingGuide(name) {
  if (!publicGuides.has(name))
    throw Object.assign(new Error('未找到当前类型的通用写作说明。'), {
      code: 'WRITING_PUBLIC_GUIDE'
    });
  const content = fs.readFileSync(
    path.join(__dirname, 'public-writing-guides', name + '.md'),
    'utf8'
  );
  if (!content.trim() || isWithdrawnWritingMaterial(content))
    throw Object.assign(new Error('通用写作说明未通过校验。'), { code: 'WRITING_PUBLIC_GUIDE' });
  return { name, content, sha256: digest(content) };
}

function guideForModel(guide) {
  return isWithdrawnWritingMaterial(guide?.content) ? loadPublicWritingGuide(guide.name) : guide;
}

module.exports = {
  PUBLIC_WRITING_SKILLS_ROOT,
  isWithdrawnWritingMaterial,
  loadPublicWritingGuide,
  guideForModel
};
