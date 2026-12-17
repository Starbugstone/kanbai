/** Whether `value` is an object and not an array, such as parsed JSON: each property reads as `unknown`. */
export function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
