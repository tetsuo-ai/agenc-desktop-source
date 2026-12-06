/** Presentation only. Never dispatch or reconstruct a tool from assistant text. */
export interface ToolCallEchoText {
  readonly text: string;
  readonly hidden: boolean;
}

function afterWhitespace(text: string, start: number): number {
  let index = start;
  while (index < text.length && /\s/.test(text[index]!)) index += 1;
  return index;
}

function inlineCodeDelimiter(line: string, current: number): number {
  for (let index = 0; index < line.length; index += 1) {
    if (current === 0 && line[index] === "\\") {
      index += 1;
      continue;
    }
    if (line[index] !== "`") continue;
    let end = index + 1;
    while (line[end] === "`") end += 1;
    const length = end - index;
    if (current === 0) current = length;
    else if (current === length) current = 0;
    index = end - 1;
  }
  return current;
}

/**
 * Some compatible providers send function/parameter markup in content alongside
 * their native tool calls. Keep the canonical transcript intact; remove those
 * echoes only from the visible assistant projection. Code and quoted examples
 * are deliberately not interpreted as protocol.
 */
export function visibleToolCallEchoText(text: string, live = false): ToolCallEchoText {
  const parts: string[] = [];
  let index = 0;
  let hidden = false;
  let fence: { marker: string; length: number } | undefined;
  let inlineCode = 0;
  while (index < text.length) {
    const newline = text.indexOf("\n", index);
    const lineEnd = newline < 0 ? text.length : newline + 1;
    const line = text.slice(index, lineEnd);
    const delimiter = line.match(/^ {0,3}(`{3,}|~{3,})([^\r\n]*)/);
    if (fence !== undefined) {
      if (delimiter?.[1]?.[0] === fence.marker &&
          delimiter[1].length >= fence.length && delimiter[2]?.trim() === "") {
        fence = undefined;
      }
      parts.push(line);
      index = lineEnd;
      continue;
    }
    if (inlineCode === 0 && delimiter?.[1] !== undefined) {
      fence = { marker: delimiter[1][0]!, length: delimiter[1].length };
      parts.push(line);
      index = lineEnd;
      continue;
    }
    if (inlineCode !== 0) {
      inlineCode = inlineCodeDelimiter(line, inlineCode);
      parts.push(line);
      index = lineEnd;
      continue;
    }

    // Only standalone, unquoted protocol starts. Inline, indented, escaped and
    // blockquoted examples stay verbatim, as do unrelated XML/HTML elements.
    const leading = line.match(/^ {0,3}(?=<)/)?.[0];
    if (leading !== undefined) {
      let start = index + leading.length;
      const wrapped = text.startsWith("<tool_call>", start);
      if (wrapped) start = afterWhitespace(text, start + "<tool_call>".length);
      const functionLineEnd = wrapped ? text.indexOf("\n", start) : newline;
      const functionLine = text.slice(start, functionLineEnd < 0 ? text.length : functionLineEnd);
      const headerLength = functionLine.indexOf(">") + 1;
      const headerEnd = start + headerLength - 1;
      const header = functionLine.slice(0, headerLength);
      const isFunction = /^<function=[\w.:-]+>$/.test(header);
      if (isFunction) {
        const parameterStart = afterWhitespace(text, headerEnd + 1);
        const parameterTail = text.slice(parameterStart, parameterStart + 11);
        const hasParameter = parameterTail.startsWith("<parameter=");
        const pendingParameter = live && !hasParameter && text.length - parameterStart <= 11 &&
          "<parameter=".startsWith(text.slice(parameterStart));
        if (hasParameter || pendingParameter) {
          // A literal '</function>' in an argument is not the end of the
          // protocol block. Require the closing parameter boundary as well.
          const closer = /<\/parameter>\s*<\/function>/g;
          closer.lastIndex = parameterStart;
          const close = closer.exec(text);
          hidden = true;
          if (close === null) break;
          index = close.index + close[0].length;
          const trailing = afterWhitespace(text, index);
          if (text.startsWith("</tool_call>", trailing)) {
            index = trailing + "</tool_call>".length;
          } else if (live && text.length - trailing <= 12 && "</tool_call>".startsWith(text.slice(trailing))) {
            break;
          }
          continue;
        }
      }
      // Hold a split opener until its next chunk disambiguates it. Do not
      // flash '<funct' into a live message, but restore non-protocol text.
      const tail = live && text.length - start <= 256 ? text.slice(start).trimEnd() : null;
      if (tail !== null && (
        (wrapped && tail === "") ||
        ["<tool_call>", "<function="].some((tag) => tag.startsWith(tail)) ||
        /^<function=[\w.:-]*>?$/.test(tail)
      )) {
        hidden = true;
        break;
      }
    }
    inlineCode = inlineCodeDelimiter(line, inlineCode);
    parts.push(line);
    index = lineEnd;
  }
  return { text: hidden ? parts.join("").trimEnd() : text, hidden };
}
