import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const UI_BRAND_FILES = Object.freeze([
  "ui/src/pages/BoardChat.tsx",
  "ui/public/bostan-thinking.svg",
  "ui/public/paperclip-thinking.svg",
  "ui/README.md",
  "ui/index.html",
  "ui/public/site.webmanifest",
]);

/** Refuse network-capable content in the canonical status artwork before first-run consent.
 * This is a source admission check, not a browser network-isolation proof. */
export function auditBostanStatusSvgSource(svg) {
  if (typeof svg !== "string") return ["Missing status SVG source"];
  const decoded = svg.replace(/&#(x[0-9a-f]+|[0-9]+);?/gi, (original, entity) => {
    const codepoint = entity[0].toLowerCase() === "x"
      ? parseInt(entity.slice(1), 16) : parseInt(entity, 10);
    return Number.isInteger(codepoint) && codepoint > 0 && codepoint <= 0x10ffff
      ? String.fromCodePoint(codepoint) : original;
  }).replace(/&colon;/gi, ":").replace(/&sol;/gi, "/").replace(/&amp;/gi, "&");
  const issues = [];
  // This status mark is intentionally tiny. Reject new SVG element types until
  // individually reviewed, rather than chasing every network-capable SVG feature
  // (animation href, filters, fonts, nested documents, etc.) with a URL regex.
  // The allowlist matches the shipped Bostan status artwork.
  const elementTags = [...decoded.matchAll(/<\s*(\/?)\s*([a-z][\w:-]*)\b[^>]*>/gi)];
  const allowedElements = new Set(["svg", "title", "style", "path"]);
  if (!elementTags.length || elementTags.some(([, , name]) => !allowedElements.has(name.toLowerCase())) ||
      /<!\s*(?:doctype|entity)\b/i.test(decoded) || /<\?(?!xml\s)/i.test(decoded)) {
    issues.push("Status SVG contains unreviewed elements or XML declarations");
  }
  // Even allowlisted SVG elements can execute handlers or navigate via attributes.
  // The canonical status mark requires neither event handlers nor linked resources.
  // Reject all href/src and XML base declarations, not just known remote schemes.
  if (/(?:^|[\s/])(?:on[a-z][\w:-]*|(?:xlink:)?href|src|xml:base)\s*=/i.test(decoded)) {
    issues.push("Status SVG contains executable, linked or base URI attributes");
  }
  // CSS escapes can spell @import or url without matching literal URL patterns.
  // Neither escapes nor URL/image-set references are required by the canonical animation.
  if (/\\/.test(decoded) || /(?:url|-webkit-image-set|image-set)\s*\(/i.test(decoded)) {
    issues.push("Status SVG contains unreviewed CSS escapes or URL references");
  }
  if (/<\s*(?:script|foreignObject|iframe|image|use|feImage)\b/i.test(decoded)) {
    issues.push("Status SVG must not contain active embedded or linked elements");
  }
  if (/@import\b/i.test(decoded) ||
      /\b(?:href|xlink:href|src)\s*=\s*["']?\s*(?:https?:|\/\/|data:|javascript:)/i.test(decoded) ||
      /url\(\s*["']?\s*(?:https?:|\/\/|data:|javascript:)/i.test(decoded)) {
    issues.push("Status SVG must not reference remote or executable resources");
  }
  return issues;
}

/** Parse HTML opening tags and attributes in one pass so comments inside quotes or quotes inside unquoted attributes cannot spoof comment boundaries. */
function parseHtmlOpeningTags(html) {
  const tags = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("<!--", lt)) {
      if (html.startsWith("<!-->", lt)) {
        i = lt + 5;
        continue;
      }
      if (html.startsWith("<!--->", lt)) {
        i = lt + 6;
        continue;
      }
      const endStd = html.indexOf("-->", lt + 4);
      const endBang = html.indexOf("--!>", lt + 3);
      if (endStd < 0 && endBang < 0) break;
      if (endBang >= 0 && (endStd < 0 || endBang < endStd)) {
        i = endBang + 4;
      } else {
        i = endStd + 3;
      }
      continue;
    }
    const nameMatch = /^<([a-z][a-z0-9:_-]*)(?=[\s/>])/i.exec(html.slice(lt));
    if (!nameMatch) {
      i = lt + 1;
      continue;
    }
    const name = nameMatch[1].toLowerCase();
    let pos = lt + nameMatch[0].length;
    const attrs = [];
    while (pos < html.length) {
      while (pos < html.length && /[\s/]/.test(html[pos])) pos++;
      if (pos >= html.length || html[pos] === ">") {
        pos++;
        break;
      }
      const attrMatch = /^([^\s=/>]+)[\s]*(?:=[\s]*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/.exec(html.slice(pos));
      if (!attrMatch || attrMatch[0].length === 0) {
        pos++;
        continue;
      }
      attrs.push({ name: attrMatch[1].toLowerCase(), value: attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "" });
      pos += attrMatch[0].length;
    }
    tags.push({ name, attrs });
    if (name === "script") {
      const closeScript = /<\/script(?:[\s/][^>]*)?>/i.exec(html.slice(pos));
      if (closeScript) {
        i = pos + closeScript.index + closeScript[0].length;
        continue;
      }
    }
    i = pos;
  }
  return tags;
}

const RESOURCE_FETCHING_TAGS = new Set([
  "script", "link", "img", "iframe", "audio", "video", "source",
  "track", "embed", "input", "object", "form", "image", "use", "feimage",
  "body", "table", "td", "th", "button",
]);

const RESOURCE_URL_ATTRIBUTES = new Set([
  "src", "href", "xlink:href", "poster", "formaction", "action", "data", "background",
]);

/** Pure, read-only brand admission for private Bostan UI source snapshots. */
export function auditBostanUiBrandSnapshot(files) {
  const issues = [];
  for (const pathname of UI_BRAND_FILES) {
    if (typeof files?.[pathname] !== "string" || !files[pathname].trim()) {
      issues.push("Missing Bostan UI brand file: " + pathname);
    }
  }
  const board = files?.["ui/src/pages/BoardChat.tsx"];
  if (typeof board === "string" && (!board.includes('src="/bostan-thinking.svg"') ||
      board.includes('src="/paperclip-thinking.svg"'))) {
    issues.push("Board chat must load the canonical Bostan status asset");
  }
  const asset = files?.["ui/public/bostan-thinking.svg"];
  const legacy = files?.["ui/public/paperclip-thinking.svg"];
  if (typeof asset === "string" &&
      (!/<svg\b/.test(asset) || !/<path\b/.test(asset) ||
       !/aria-label="Bostan"/.test(asset) || !/prefers-reduced-motion/.test(asset) ||
       /paperclip/i.test(asset))) {
    issues.push("Canonical Bostan status asset must use Bostan identity and respect reduced motion");
  }
  if (typeof asset === "string") issues.push(...auditBostanStatusSvgSource(asset));
  if (typeof asset === "string" && typeof legacy === "string" && legacy !== asset) {
    issues.push("Legacy thinking asset must serve the same Bostan artwork");
  }
  const readme = files?.["ui/README.md"];
  if (typeof readme === "string" &&
      (!readme.includes("# @bostan/ui") || !/not release-qualified/i.test(readme) ||
        /\bPaperclip\b/.test(readme))) {
    issues.push("UI README must identify the private, unqualified Bostan package");
  }
  const index = files?.["ui/index.html"];
  if (typeof index === "string" &&
      (!/<title>Bostan<\/title>/.test(index) ||
       !/name="apple-mobile-web-app-title" content="Bostan"/.test(index))) {
    issues.push("HTML document metadata must identify Bostan");
  }
  // HTML character references are resolved by browsers before resource loading.
  // This source admission does not replace browser network qualification.
  if (typeof index === "string") {
    const decodeReferences = value => value
      .replace(/&#(?:x([0-9a-f]+)|([0-9]+));?/gi, (match, hex, dec) => {
        const point = Number.parseInt(hex ?? dec, hex ? 16 : 10);
        return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
      })
      .replace(/&(?:sol|colon|tab|newline);/gi, match => ({
        "&sol;": "/", "&colon;": ":", "&tab;": "\t", "&newline;": "\n",
      })[match.toLowerCase()] ?? match);
    // Inline CSS can fetch fonts, backgrounds and imports without script/link tags.
    // This minimal shell needs no inline stylesheet; refuse both forms rather
    // than attempting to parse CSS escapes or nested url() expressions.
    const openingTags = parseHtmlOpeningTags(index);
    if (openingTags.some(tag => tag.name === "style" || tag.attrs.some(attr => attr.name === "style"))) {
      issues.push("HTML shell must not contain inline CSS with unreviewed network access");
    }
    // srcdoc creates a nested browsing context whose markup can fetch assets.
    if (openingTags.some(tag => tag.name === "iframe" && tag.attrs.some(attr => attr.name === "srcdoc"))) {
      issues.push("HTML shell must not embed unreviewed iframe srcdoc");
    }
    // A base URL silently redirects otherwise-local relative assets to a remote origin.
    // Reject all base href declarations in the offline shell; a local base can also
    // change relative URL resolution and is unnecessary for this entry point.
    if (openingTags.some(tag => tag.name === "base" && tag.attrs.some(attr => attr.name === "href"))) {
      issues.push("HTML shell must not override its asset base URL");
    }
    // Meta refresh can navigate the shell to a remote origin without a script/link URL.
    // The installed offline entry point has no legitimate refresh-navigation requirement.
    if (openingTags.some(tag => tag.name === "meta" && tag.attrs.some(
      attr => attr.name === "http-equiv" && decodeReferences(attr.value).trim().toLowerCase() === "refresh"))) {
      issues.push("HTML shell must not use meta refresh navigation");
    }
    for (const tag of openingTags) {
      if (!RESOURCE_FETCHING_TAGS.has(tag.name)) continue;
      // Responsive image candidates can fetch remote URLs independently of src/href.
      // Reject all srcset/imagesrcset declarations: this minimal offline shell does not need them.
      if (tag.attrs.some(attr => attr.name === "srcset" || attr.name === "imagesrcset")) {
        issues.push("HTML shell must not load remote script or link assets by default");
        break;
      }
      const hasExternalUrl = tag.attrs.some(attr => {
        if (!RESOURCE_URL_ATTRIBUTES.has(attr.name)) return false;
        // WHATWG URL parsers strip leading/trailing C0 controls + ASCII spaces and embedded tab/CR/LF.
        const url = decodeReferences(attr.value)
          .replace(/[\t\n\r]/g, "")
          .replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "");
        // Reject URL schemes and browser-normalized backslash variants, not only HTTP(S).
        // The offline entry point only needs local absolute or relative paths.
        return /^(?:[a-z][a-z0-9+.-]*:|\/\/|\\\\)/i.test(url) || url.includes("\\");
      });
      if (hasExternalUrl) {
        issues.push("HTML shell must not load remote script or link assets by default");
        break;
      }
    }
  }
  const manifest = files?.["ui/public/site.webmanifest"];
  if (typeof manifest === "string") {
    try {
      const parsed = JSON.parse(manifest);
      if (parsed?.name !== "Bostan" || parsed?.short_name !== "Bostan") {
        issues.push("Web app manifest must identify Bostan");
      }
    } catch {
      issues.push("Web app manifest is not valid JSON");
    }
  }
  return issues;
}

export function auditBostanUiBrandCheckout(root) {
  const files = {};
  for (const pathname of UI_BRAND_FILES) {
    try { files[pathname] = readFileSync(path.join(root, pathname), "utf8"); }
    catch { files[pathname] = null; }
  }
  return auditBostanUiBrandSnapshot(files);
}

if (process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1])) {
  const issues = auditBostanUiBrandCheckout(fileURLToPath(new URL("..", import.meta.url)));
  if (issues.length) {
    for (const issue of issues) process.stderr.write("BOSTAN_UI_BRAND_REFUSED: " + issue + "\n");
    process.exitCode = 1;
  } else {
    process.stdout.write("BOSTAN_UI_BRAND_GATE=PASS\n");
  }
}
