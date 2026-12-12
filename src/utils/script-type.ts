/** HTML JavaScript script types, including legacy MIME aliases and modules. */
const JAVASCRIPT_TYPE =
  /^(?:module|(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i;

export function isJavaScriptType(type: string): boolean {
  const value = type.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  return value === '' || JAVASCRIPT_TYPE.test(value);
}
