/**
 * @fileoverview Message and recovery hint for the `unsearchable_value` error, thrown by each
 * tool that matches a caller's text the way ORCID's search does.
 * @module mcp-server/tools/unsearchable-value
 */

/**
 * The `ctx.fail('unsearchable_value', message, data)` arguments for a value
 * `isSearchableValue` turns down.
 *
 * @param field - The input field's name.
 * @param example - A valid value as the hint shows it, quotes included where they help.
 * @param omitted - What the call does without the field, completing "or omit it to …"; left out
 *   when the call needs the field.
 */
export function unsearchableValue(field: string, example: string, omitted?: string) {
  return {
    message: `${field} holds only punctuation or symbols, which ORCID's search ignores.`,
    data: {
      field,
      recovery: {
        hint: `Set ${field} to a value with at least one letter or digit, such as ${example}${omitted ? `, or omit it to ${omitted}` : ''}.`,
      },
    },
  };
}
