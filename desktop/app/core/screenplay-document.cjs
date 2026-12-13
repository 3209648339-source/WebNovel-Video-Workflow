'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { crc32 } = require('node:zlib');
const sax = require('sax');
const unzipper = require('unzipper');
const MAX_FILE = 8 * 1024 * 1024;
const MAX_XML = 16 * 1024 * 1024;
const MAX_TEXT = 2000000;
const WORD_NAMESPACES = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main'
]);
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function decode(bytes) {
  try {
    const encoding =
      bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff
          ? 'utf-16be'
          : 'utf-8';
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    fail('screenplay_document_encoding', '文档正文编码无效，请重新另存为 DOCX 或 UTF-8 文本。');
  }
}
function wordText(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml))
    fail('screenplay_document_xml', '不支持含外部实体或文档类型声明的文档。');
  const parser = sax.parser(true, { xmlns: true });
  const stack = [];
  const chunks = [];
  let count = 0,
    body = 0,
    texts = 0,
    deleted = 0;
  const append = (text) => {
    if ((count += text.length) > MAX_TEXT)
      fail('screenplay_document_limit', '文档正文超过 200 万字符，请分成多个文件导入。');
    chunks.push(text);
  };
  parser.onopentag = (tag) => {
    const name = WORD_NAMESPACES.has(tag.uri) ? tag.local : '';
    stack.push(name);
    if (name === 'body') body++;
    if (name === 'del' || name === 'moveFrom') deleted++;
    if (!body || deleted) return;
    if (name === 't') texts++;
    if (name === 'tab') append('\t');
    if (name === 'br' || name === 'cr') append('\n');
  };
  parser.ontext = (text) => {
    if (body && texts && !deleted) append(text);
  };
  parser.oncdata = parser.ontext;
  parser.onclosetag = () => {
    const name = stack.pop();
    if (body && !deleted) {
      if (name === 't') texts--;
      if (name === 'p') append('\n');
      if (name === 'tc') append('\t');
      if (name === 'tr') append('\n');
    }
    if (name === 'del' || name === 'moveFrom') deleted--;
    if (name === 'body') body--;
  };
  parser.onerror = () => fail('screenplay_document_xml', 'DOCX 正文 XML 损坏或不完整。');
  parser.write(xml).close();
  return chunks
    .join('')
    .replace(/\n\t/g, '\t')
    .replace(/\t\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
async function readScriptDocument(args = {}) {
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    Object.keys(args).some((key) => !['name', 'dataBase64'].includes(key))
  )
    fail('screenplay_document_input', '文档解析只接受文件名和本次选择的文件内容。');
  const { name, dataBase64 } = args;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 300 ||
    /[\x00-\x1f]/.test(name) ||
    !/\.(docx|txt|md)$/i.test(name)
  )
    fail(
      'screenplay_document_type',
      '请选择 DOCX、TXT 或 Markdown 文件；旧版 DOC 请先另存为 DOCX。'
    );
  if (
    typeof dataBase64 !== 'string' ||
    dataBase64.length > Math.ceil(MAX_FILE / 3) * 4 ||
    dataBase64.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(dataBase64)
  )
    fail('screenplay_document_limit', '单个文档不能超过 8 MiB，且文件内容必须完整。');
  const bytes = Buffer.from(dataBase64, 'base64');
  if (!bytes.length || bytes.length > MAX_FILE)
    fail('screenplay_document_limit', '文件为空或超过 8 MiB。');
  const format = path.extname(name).slice(1).toLowerCase();
  let content;
  const warnings = [];
  if (format !== 'docx') content = decode(bytes).replace(/^\uFEFF/, '');
  else {
    let archive;
    try {
      archive = await unzipper.Open.buffer(bytes);
    } catch {
      fail('screenplay_document_zip', 'DOCX 压缩包无效、已加密或损坏，请用 Word 重新另存。');
    }
    if (archive.files.length > 2000) fail('screenplay_document_limit', 'DOCX 文件条目过多。');
    const names = new Set();
    let expanded = 0;
    for (const entry of archive.files) {
      const key = entry.path;
      if (
        typeof key !== 'string' ||
        key.includes('\\') ||
        key.startsWith('/') ||
        key.includes('\0') ||
        key.split('/').some((s) => s === '..' || s === '.') ||
        /^[a-z]:/i.test(key)
      )
        fail('screenplay_document_zip', 'DOCX 包含不安全的内部路径。');
      if (names.has(key.toLowerCase())) fail('screenplay_document_zip', 'DOCX 包含重复内部文件。');
      names.add(key.toLowerCase());
      if (
        entry.flags & 1 ||
        ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
        /vbaProject\.bin$/i.test(key)
      )
        fail('screenplay_document_zip', '不支持加密、宏或符号链接文档。');
      expanded += entry.uncompressedSize;
      if (
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0 ||
        expanded > 128 * 1024 * 1024
      )
        fail('screenplay_document_limit', 'DOCX 解压内容超过上限。');
    }
    const document = archive.files.find((entry) => entry.path === 'word/document.xml');
    if (
      !document ||
      !names.has('[content_types].xml') ||
      ![0, 8].includes(document.compressionMethod)
    )
      fail('screenplay_document_zip', '文件缺少有效的 Word 正文。');
    if (document.uncompressedSize > MAX_XML)
      fail('screenplay_document_limit', 'DOCX 正文解压后超过 16 MiB。');
    const chunks = [];
    let size = 0;
    const stream = document.stream();
    try {
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > MAX_XML) {
          stream.destroy();
          fail('screenplay_document_limit', 'DOCX 正文解压后超过 16 MiB。');
        }
        chunks.push(chunk);
      }
    } catch (error) {
      if (error.code === 'screenplay_document_limit') throw error;
      fail('screenplay_document_zip', 'DOCX 正文压缩数据损坏。');
    }
    const xml = Buffer.concat(chunks);
    if (
      size !== document.uncompressedSize ||
      (typeof crc32 === 'function' && crc32(xml) >>> 0 !== document.crc32 >>> 0)
    )
      fail('screenplay_document_zip', 'DOCX 正文校验失败。');
    content = wordText(decode(xml));
    warnings.push(
      '读取正文段落和表格文字；图片、批注、页眉页脚、脚注及排版不导入，修订内容按当前插入和删除状态读取。'
    );
  }
  if (!content.trim() || content.includes('\0'))
    fail('screenplay_document_empty', '没有读到有效文字正文。');
  if (content.length > MAX_TEXT)
    fail('screenplay_document_limit', '文档正文超过 200 万字符，请分文件导入。');
  return {
    title: path.basename(name).replace(/\.(docx|txt|md)$/i, ''),
    content,
    format,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    warnings
  };
}
module.exports = { readScriptDocument, wordText };
