// SPDX-License-Identifier: Apache-2.0

// Both handoffs send user-authored text to the same external reader.
// Preserve line breaks and tabs while excluding paths, links, unsafe
// controls and malformed Unicode. The upstream limit counts scalar values.
export function safeStorytellingText(text: string): boolean {
  return (
    text.length <= 16384 &&
    [...text].length <= 8192 &&
    !/[\uD800-\uDFFF]|\\|\/\S|\b(?:file|https?|data|mailto):/iu.test(text) &&
    !/\p{Cc}/u.test(text.replace(/[\r\n\t]/gu, ""))
  );
}
