// A short bash tokenizer for CodeBlock: comments, strings, variables and
// keywords. The text of the returned lines is the input, unchanged.

export type BashTokenKind = "comment" | "string" | "variable" | "keyword";
export type BashToken = { text: string; kind?: BashTokenKind };

// One capturing group per kind, in this order.
const kinds: BashTokenKind[] = ["comment", "string", "variable", "keyword"];
const pattern =
  /((?<=^|\s)#.*$)|('[^']*'|"(?:\\.|[^"\\])*")|(\$(?:\{[^}]*\}|[A-Za-z_]\w*|[#@?*!$0-9]))|((?<![\w./$-])(?:if|then|elif|else|fi|for|while|do|done|case|esac|in|return|exit|set|trap|local|export|exec)(?![\w./-]))/gm;

export function bashLines(code: string): BashToken[][] {
  const lines: BashToken[][] = [[]];
  // A token such as a quoted script can span lines.
  const push = (text: string, kind?: BashTokenKind) =>
    text.split("\n").forEach((part, index) => {
      if (index) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, kind });
    });
  let end = 0;
  for (const match of code.matchAll(pattern)) {
    push(code.slice(end, match.index));
    push(
      match[0],
      kinds[match.slice(1).findIndex((group) => group !== undefined)],
    );
    end = match.index + match[0].length;
  }
  push(code.slice(end));
  return lines;
}
