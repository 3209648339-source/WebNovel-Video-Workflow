'use strict';

// Restricted JSON Schema vocabulary advertised by the read-only MCP provider.
// An unfamiliar constraint fails closed instead of being silently ignored.
const vocabulary = new Set([
  '$schema',
  'title',
  'description',
  'default',
  'examples',
  'type',
  'properties',
  'required',
  'additionalProperties',
  'items',
  'anyOf',
  'enum',
  'const',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'pattern'
]);
function validateArguments(value, schema, label = '参数', depth = 0) {
  const reject = (message) => {
    throw Object.assign(new Error(`${label}：${message}`), { code: 'NOVELCATCH_ARGUMENT' });
  };
  if (depth > 12 || !schema || typeof schema !== 'object' || Array.isArray(schema))
    reject('接口参数规范不可用，请重新检查连接。');
  if (Object.keys(schema).some((key) => !vocabulary.has(key)))
    reject('接口新增了尚未支持的参数约束，请更新软件。');
  if (schema.anyOf) {
    if (!Array.isArray(schema.anyOf) || schema.anyOf.length > 20) reject('参数规范无效。');
    const matched = schema.anyOf.some((branch) => {
      try {
        validateArguments(value, branch, label, depth + 1);
        return true;
      } catch {
        return false;
      }
    });
    if (!matched) reject('值不符合接口允许的类型或范围。');
  }
  const types = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const matches = (type) =>
    type === 'null'
      ? value === null
      : type === 'array'
        ? Array.isArray(value)
        : type === 'object'
          ? value !== null && typeof value === 'object' && !Array.isArray(value)
          : type === 'integer'
            ? Number.isSafeInteger(value)
            : type === 'number'
              ? typeof value === 'number' && Number.isFinite(value)
              : typeof value === type;
  if (types.length && !types.some(matches)) reject('类型不正确。');
  if (schema.enum && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value)))
    reject('请选择接口支持的值。');
  if (Object.hasOwn(schema, 'const') && JSON.stringify(value) !== JSON.stringify(schema.const))
    reject('值不符合固定要求。');
  if (typeof value === 'string') {
    const length = [...value].length;
    if (length < (schema.minLength ?? 0) || length > (schema.maxLength ?? 10000))
      reject('文字长度超出范围。');
    if (
      schema.pattern &&
      (schema.pattern.length > 250 || !new RegExp(schema.pattern, 'u').test(value))
    )
      reject('格式不正确。');
  }
  if (typeof value === 'number') {
    if (
      !Number.isFinite(value) ||
      value < (schema.minimum ?? -Infinity) ||
      value > (schema.maximum ?? Infinity) ||
      value <= (schema.exclusiveMinimum ?? -Infinity) ||
      value >= (schema.exclusiveMaximum ?? Infinity)
    )
      reject('数值超出范围。');
    if (
      schema.multipleOf &&
      Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-8
    )
      reject('数值步长不正确。');
  }
  if (Array.isArray(value)) {
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? 100))
      reject('项目数量超出范围。');
    if (schema.items)
      value.forEach((item, index) =>
        validateArguments(item, schema.items, `${label}[${index}]`, depth + 1)
      );
  } else if (value && typeof value === 'object') {
    for (const key of schema.required || [])
      if (!Object.hasOwn(value, key)) reject(`缺少 ${key}。`);
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) reject('字段不可用。');
      if (schema.properties && Object.hasOwn(schema.properties, key))
        validateArguments(item, schema.properties[key], `${label}.${key}`, depth + 1);
      else if (schema.additionalProperties === false) reject(`不接受字段 ${key}。`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object')
        validateArguments(item, schema.additionalProperties, `${label}.${key}`, depth + 1);
    }
  }
  return value;
}
module.exports = { validateArguments };
