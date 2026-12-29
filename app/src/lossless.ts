// Keep original number tokens in extension fields, including integers outside JS precision.
export function lossless(raw:string) {
  const native = JSON as JSON & { rawJSON(value:string):unknown }
  return JSON.parse(raw, (_key, value, context?: {source:string}) =>
    typeof value === 'number' && context ? native.rawJSON(context.source) : value)
}
