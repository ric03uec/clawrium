// Operator-entered names may hold Unicode format characters, including the bidi
// controls that reorder what is read around them. They are shown as escapes,
// the form the server's messages use. Only what is painted changes: addresses
// and requests keep the name as it is.
export const printable = (value: string) =>
  value.replace(/\p{Cf}/gu, (mark) => "\\u" + mark.codePointAt(0)!.toString(16).padStart(4, "0"));
