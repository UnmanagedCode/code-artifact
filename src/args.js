/** Argument checks shared by the tools: each throws an INVALID_ARGUMENT refusal. */
import { Refusal } from './refusal.js';

export const bad = (msg) => new Refusal('INVALID_ARGUMENT', msg);

/** Throws unless `args` is a plain object whose keys are all in `allowed`. */
export function checkKeys(args, allowed) {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw bad('arguments must be an object');
  for (const k of Object.keys(args)) if (!allowed.includes(k)) throw bad(`unknown argument ${k}`);
}

export function str(args, key, { max, pattern, required = false } = {}) {
  const v = args[key];
  if (v === undefined) {
    if (required) throw bad(`${key} is required`);
    return undefined;
  }
  if (typeof v !== 'string' || v.length < 1 || v.length > max) {
    throw bad(max === undefined ? `${key} must be a non-empty string` : `${key} must be a string of 1-${max} characters`);
  }
  if (pattern && !pattern.test(v)) throw bad(`${key} has an invalid format`);
  return v;
}

export function int(args, key, { min = 1, max, required = false } = {}) {
  const v = args[key];
  if (v === undefined) {
    if (required) throw bad(`${key} is required`);
    return undefined;
  }
  if (!Number.isInteger(v) || v < min || v > max) {
    throw bad(max === undefined ? `${key} must be an integer >= ${min}` : `${key} must be an integer from ${min} to ${max}`);
  }
  return v;
}
