// The browser and server must agree on link numbers, including during streaming.
// Skip code examples. Angle brackets also allow spaces and parentheses in paths.
function bridgeLinks(markdown, replace) {
  let index = 0;
  return String(markdown).replace(/\0/g, "\ufffd").replace(
    /```[^\n]*\n[\s\S]*?```|`[^`\n]+`|\[([^\]\n]+)\]\(\s*(?:<([^<>\n]+)>|((?:[^()<>\n]|\([^()\n]*\))+))\s*\)/g,
    (whole, label, bracketed, bare) => {
      if (!label) return whole;
      const target = (bracketed || bare).trim();
      if (!target || /[\x00-\x1f]/.test(target)) return whole;
      const external = /^https?:\/\//i.test(target);
      if (!external && (/^\/\//.test(target) || (/^[a-z][\w+.-]*:/i.test(target) && !/^file:\/\/\//i.test(target)))) return whole;
      return replace({label, target, external, index: index++}) ?? whole;
    });
}
if (typeof module !== 'undefined') module.exports = bridgeLinks;
