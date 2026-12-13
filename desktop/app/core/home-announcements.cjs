'use strict';

function unavailableHomeAnnouncements() {
  return { status: 'unavailable', items: [] };
}

function normalizeHomeAnnouncements(data) {
  if (!Array.isArray(data.items) || data.items.length > 100)
    throw new Error('Invalid announcement feed');
  const ids = new Set();
  return data.items.map(({ id, publishedAt, title, body }) => {
    if (
      typeof id !== 'string' ||
      !/^server-[0-9]{1,20}$/.test(id) ||
      ids.has(id) ||
      typeof publishedAt !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) ||
      new Date(publishedAt).toISOString().slice(0, 10) !== publishedAt ||
      typeof title !== 'string' ||
      !title.trim() ||
      [...title].length > 50 ||
      typeof body !== 'string' ||
      !body.trim() ||
      [...body].length > 4000
    )
      throw new Error('Invalid public announcement');
    ids.add(id);
    return { id, publishedAt, title, body };
  });
}

module.exports = { normalizeHomeAnnouncements, unavailableHomeAnnouncements };
