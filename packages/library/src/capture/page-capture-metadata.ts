import { cleanAddress } from "@ao/core";

function cleanAbsolute(address: string): string {
  const cleaned = cleanAddress(address);
  // With a missing slash before a path parameter, even the parsed host
  // can include ";jsessionid=...". Keep only the host up to that point.
  return /^https?:\/\/[^/]*;/i.test(cleaned) ? cleanAddress(cleaned.slice(0, cleaned.indexOf(";"))) : cleaned;
}

/** Fetched pages can echo addresses in otherwise ordinary text. Titles and creators
 * reach readable folder names even in encrypted projects (R32). Use the same R391
 * rules on each address before shortening a field or making its evidence. */
export function cleanPageMetadata(text: string): string {
  return text.replace(/\S+/gu, word => {
    // A "//" in the value of a parameter belongs to that parameter.
    const start = word.search(/[;?#]/);
    const before = start < 0 ? word : word.slice(0, start);
    const absolute = before.search(/https?:[/\\]{2}/i);
    if (absolute >= 0) return word.slice(0, absolute) + cleanAbsolute(word.slice(absolute));

    // Supply only the missing scheme for a network path, or scheme and
    // slashes for a bare user:password@host. Never keep the supplied prefix.
    const network = before.search(/[/\\]{2}/);
    if (network >= 0 && word.includes("@")) {
      return word.slice(0, network) + cleanAbsolute("https:" + word.slice(network)).slice("https:".length);
    }
    if (/^[^:/?#@]*:[^/?#]*@/.test(word)) return cleanAbsolute("https://" + word).slice("https://".length);

    // A path, a bare host or a relative query. Keep punctuation in prose
    // ("Why?", "C#", "#3") and the spelling of the text before the parameters.
    if (start < 0 || start === word.length - 1) return word;
    const suffix = word.slice(start);
    if (!/[./]/.test(before) && !suffix.includes("=")) return word;
    const base = "https://example.invalid/";
    return before + cleanAddress(base + suffix).slice(base.length);
  }).trim();
}
